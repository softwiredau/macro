//! `POST /brain/proxy/usage`: the bytes an agent teammate's browser moved
//! through the residential proxy pool, recorded under the agent.
//!
//! The agent's computer runs the forwarder (gost) and reports its running
//! total of bytes (both directions) per forwarder run. The gateway keeps the
//! largest total it has seen per `(agent, sessionId)` in [`ProxyLedger`] and
//! records only the whole mebibytes not yet recorded, as provider credits
//! handed to a [`ProxySink`]. This is not AI usage and is never written to
//! `ai_usage`: the sink is the port the non-AI usage framework adopts, and
//! until it does, [`JournalSink`] only logs. A final report (`final: true`)
//! rounds the remainder up, so a session's last bytes are not lost. No price
//! exists until a provider is chosen; the sink's owner prices a mebibyte.

use std::sync::Arc;
use std::time::Duration;

use axum::{
    Json, Router,
    body::Bytes,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
};
use macro_user_id::user_id::MacroUserIdStr;
use serde::{Deserialize, Serialize};
use tracing::{Instrument, field::Empty};
use uuid::Uuid;

use crate::anthropic_gateway::brain::{BrainAccess, BrainRefusal};

pub(crate) mod pg;
#[cfg(test)]
mod test;

/// The usage kind a mebibyte through the pool is recorded as.
pub(crate) const USAGE_KIND: &str = "residential-proxy-bandwidth";
const MEBIBYTE: u64 = 1024 * 1024;
/// A report is a UUID and a number.
const MAX_REQUEST_BYTES: usize = 1024;

/// What the ledger knew of a session after a report.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Advanced {
    /// Whole mebibytes newly owed for the session, to record now.
    pub(crate) new_mebibytes: u64,
    /// The largest running total reported so far.
    pub(crate) reported_bytes: u64,
}

/// Where each session's reported total and recorded mebibytes are kept, shared
/// by every replica.
#[async_trait::async_trait]
pub(crate) trait ProxyLedger: Send + Sync + 'static {
    /// Take `total_bytes` for `(agent, session)`; answer the mebibytes not yet
    /// recorded (rounded up when `last`) and mark them recorded.
    async fn advance(
        &self,
        agent: &MacroUserIdStr<'static>,
        session: Uuid,
        total_bytes: u64,
        last: bool,
    ) -> anyhow::Result<Advanced>;
}

/// Where recorded proxy usage goes. The non-AI usage framework implements
/// this; nothing here prices or charges.
pub(crate) trait ProxySink: Send + Sync + 'static {
    /// `mebibytes` more went through the pool for `agent`.
    fn record(&self, agent: &MacroUserIdStr<'static>, mebibytes: u64);
}

/// The sink until a usage framework takes over: a structured log line.
pub(crate) struct JournalSink;

impl ProxySink for JournalSink {
    fn record(&self, agent: &MacroUserIdStr<'static>, mebibytes: u64) {
        tracing::info!(
            usage.kind = USAGE_KIND,
            usage.mebibytes = mebibytes,
            agent.user.id = agent_credentials::telemetry_id(agent.as_ref()),
            "residential proxy usage"
        );
    }
}

/// The proxy usage route's state.
pub(crate) struct ProxyGateway {
    access: BrainAccess,
    ledger: Arc<dyn ProxyLedger>,
    sink: Arc<dyn ProxySink>,
}

impl ProxyGateway {
    pub(crate) fn new(
        access: BrainAccess,
        ledger: Arc<dyn ProxyLedger>,
        sink: Arc<dyn ProxySink>,
    ) -> Self {
        Self {
            access,
            ledger,
            sink,
        }
    }
}

pub(crate) fn router(gateway: ProxyGateway) -> Router {
    Router::new()
        .route("/brain/proxy/usage", post(usage))
        .with_state(Arc::new(gateway))
        .layer(
            macro_tower_layers::MacroRequestIdAndTracingLayer::new(Duration::from_millis(200))
                .into_inner(),
        )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UsageReport {
    /// One forwarder run's id, minted when it starts.
    session_id: Uuid,
    /// Bytes moved since that run started, both directions.
    total_bytes: u64,
    /// The run is ending; round the remainder up.
    #[serde(default, rename = "final")]
    last: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Recorded {
    recorded_mebibytes: u64,
}

async fn usage(
    State(gateway): State<Arc<ProxyGateway>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let span = tracing::info_span!(
        "proxy_gateway.usage",
        proxy.reported_bytes = Empty,
        proxy.recorded_mebibytes = Empty,
        proxy.session_id = Empty,
        agent.user.id = Empty,
        agent.team.id = Empty,
        http.response.status_code = Empty,
        otel.status_code = Empty,
    );
    async {
        let brain = match gateway.access.authorize(&headers).await {
            Ok(brain) => brain,
            Err(refused) => return refused_brain(refused),
        };
        let span = tracing::Span::current();
        span.record(
            "agent.user.id",
            agent_credentials::telemetry_id(brain.user_id.as_ref()),
        );
        span.record("agent.team.id", tracing::field::display(brain.team_id));

        if body.len() > MAX_REQUEST_BYTES {
            return error(StatusCode::PAYLOAD_TOO_LARGE, "the request is too large");
        }
        let Ok(report) = serde_json::from_slice::<UsageReport>(&body) else {
            return error(
                StatusCode::BAD_REQUEST,
                "send {sessionId, totalBytes, final?}",
            );
        };
        span.record("proxy.session_id", tracing::field::display(report.session_id));

        let advanced = match gateway
            .ledger
            .advance(&brain.user_id, report.session_id, report.total_bytes, report.last)
            .await
        {
            Ok(advanced) => advanced,
            Err(failure) => {
                tracing::error!(error = ?failure, "could not take the proxy usage report");
                span.record("otel.status_code", "ERROR");
                return error(StatusCode::SERVICE_UNAVAILABLE, "try again shortly");
            }
        };
        span.record("proxy.reported_bytes", advanced.reported_bytes);
        span.record("proxy.recorded_mebibytes", advanced.new_mebibytes);
        if advanced.new_mebibytes > 0 {
            gateway.sink.record(&brain.user_id, advanced.new_mebibytes);
        }
        Json(Recorded {
            recorded_mebibytes: advanced.new_mebibytes,
        })
        .into_response()
    }
    .instrument(span)
    .await
}

fn refused_brain(refused: BrainRefusal) -> Response {
    let message = match refused {
        BrainRefusal::Held { .. } => {
            "a person is driving the agent's computer; retry after they hand it back"
        }
        _ => "the agent may not report proxy usage",
    };
    refused.with_retry_after(error(refused.status(), message))
}

fn error(status: StatusCode, message: &str) -> Response {
    (status, Json(serde_json::json!({ "error": message }))).into_response()
}

/// Whole mebibytes in `bytes`, rounded up when `last`.
pub(crate) fn mebibytes(bytes: u64, last: bool) -> u64 {
    if last {
        bytes.div_ceil(MEBIBYTE)
    } else {
        bytes / MEBIBYTE
    }
}
