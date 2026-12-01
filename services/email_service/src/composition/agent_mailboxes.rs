//! Agent mailboxes: the service and its adapters.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use agent_mailbox::domain::models::MailCall;
use agent_mailbox::domain::ports::MailUsage;
use agent_mailbox::domain::service::AgentMailboxService;
use agent_mailbox::outbound::deadsimple::{ApiKey, DeadSimple};
use agent_mailbox::outbound::pg::{PgAgentDirectory, PgAgentMailboxRepository};
use anyhow::Context;
use macro_service_urls::DeadSimpleApiUrl;
use macro_user_id::cowlike::CowLike;
use macro_user_id::user_id::MacroUserIdStr;
use usage_ledger::domain::models::{EntityRef, IdempotencyKey, NewUsage, Sku};
use usage_ledger::domain::ports::UsageLedger;
use usage_ledger::outbound::pg::PgUsageLedger;

use crate::config::Config;

pub(crate) type AgentMailboxSvc =
    AgentMailboxService<PgAgentMailboxRepository, DeadSimple, PgAgentDirectory>;

/// An agent's mailbox calls, recorded in the usage ledger as its creator's
/// usage on the teammate bill (the agent's creator, or its team's owner when
/// that account is gone), kept per agent.
struct LedgerMailUsage {
    ledger: PgUsageLedger,
    pool: sqlx::PgPool,
}

impl MailUsage for LedgerMailUsage {
    fn record<'a>(
        &'a self,
        agent: &'a MacroUserIdStr<'_>,
        call: MailCall,
        key: String,
    ) -> Pin<Box<dyn Future<Output = Result<(), rootcause::Report>> + Send + 'a>> {
        Box::pin(async move {
            // A deleted creator clears `created_by`; the team's owner pays.
            let Some(team) = sqlx::query!(
                r#"
                SELECT ta.team_id, COALESCE(ta.created_by, t.owner_id) AS "payer!"
                FROM team_agents ta
                JOIN team t ON t.id = ta.team_id
                WHERE ta.user_id = $1
                "#,
                agent.as_ref(),
            )
            .fetch_optional(&self.pool)
            .await
            .map_err(|error| rootcause::Report::new(error).into_dynamic())?
            else {
                return Err(rootcause::report!(
                    "a billed mail call of an account that is no agent teammate"
                ));
            };
            let payer = MacroUserIdStr::try_from(team.payer)
                .map_err(|error| rootcause::report!("an agent's payer id: {error}"))?;
            let usage = NewUsage {
                key: IdempotencyKey::new(&key).map_err(|error| rootcause::report!("{error}"))?,
                sku: Sku::new(call.sku()).map_err(|error| rootcause::report!("{error}"))?,
                quantity: 1,
                occurred_at: chrono::Utc::now(),
                team_id: Some(team.team_id),
                user_id: payer,
                agent_user_id: Some(agent.clone().into_owned()),
                entity: Some(EntityRef {
                    entity_type: "mailbox".to_owned(),
                    entity_id: agent.as_ref().to_owned(),
                }),
                wake_id: None,
                trace_id: None,
            };
            self.ledger
                .record(usage)
                .await
                .map(|_| ())
                .map_err(|error| rootcause::report!("{error}"))
        })
    }
}

/// The agent mailbox service over the configured provider key.
pub(crate) fn agent_mailboxes(
    config: &Config,
    db: sqlx::PgPool,
) -> anyhow::Result<AgentMailboxSvc> {
    let api_key = ApiKey::new(config.deadsimple_api_key.as_ref().to_owned());

    let base_url = DeadSimpleApiUrl::new()?;
    let vendor_mode = DeadSimple::vendor_mode(base_url.as_str());
    tracing::info!(
        agent_mailbox.vendor_mode = ?vendor_mode,
        "agent mailboxes composed"
    );
    let provider = DeadSimple::new(base_url.as_str(), api_key)
        .context("could not build the deadsimple.email client")?;

    Ok(AgentMailboxService::new(
        PgAgentMailboxRepository::new(db.clone()),
        provider,
        PgAgentDirectory::new(db.clone()),
        vendor_mode,
    )
    .with_usage(Arc::new(LedgerMailUsage {
        ledger: PgUsageLedger::new(db.clone()),
        pool: db,
    })))
}
