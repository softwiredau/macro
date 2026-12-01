//! Registering the account-wide `message.received` webhook: operator tooling
//! (`register_deadsimple_webhook`), not a mailbox port. The provider shows a
//! webhook's signing secret only in the answer that creates it.

use reqwest::Method;
use serde::{Deserialize, Serialize};

use super::{DeadSimple, Operation, data};
use crate::domain::ports::ProviderError;

/// The one event the webhook subscribes to.
pub const MESSAGE_RECEIVED: &str = "message.received";

/// A registered webhook, as the provider lists it.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct Webhook {
    /// The provider's id.
    pub webhook_id: String,
    /// Where it delivers.
    pub url: String,
    /// What it delivers.
    #[serde(default)]
    pub events: Vec<String>,
    /// The inboxes it is limited to; empty is every inbox.
    #[serde(default)]
    pub inbox_ids: Vec<String>,
}

/// A webhook just created, with its signing secret.
#[derive(Deserialize)]
pub struct CreatedWebhook {
    /// The provider's id.
    pub webhook_id: String,
    /// The signing secret, shown this once.
    pub secret: String,
}

impl std::fmt::Debug for CreatedWebhook {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("CreatedWebhook")
            .field("webhook_id", &self.webhook_id)
            .finish_non_exhaustive()
    }
}

#[derive(Deserialize)]
struct WebhookList {
    webhooks: Vec<Webhook>,
}

#[derive(Serialize)]
struct CreateWebhookBody<'a> {
    url: &'a str,
    events: [&'static str; 1],
    description: &'static str,
}

impl DeadSimple {
    /// Every webhook on the account.
    pub async fn webhooks(&self) -> Result<Vec<Webhook>, ProviderError> {
        let list: WebhookList =
            data(self.request(Method::GET, "/v1/webhooks"), Operation::Other).await?;
        Ok(list.webhooks)
    }

    /// Register an account-wide `message.received` webhook to `url`: no
    /// inbox list, so it covers every agent mailbox, now and later.
    pub async fn create_mail_received_webhook(
        &self,
        url: &str,
    ) -> Result<CreatedWebhook, ProviderError> {
        data(
            self.request(Method::POST, "/v1/webhooks")
                .json(&CreateWebhookBody {
                    url,
                    events: [MESSAGE_RECEIVED],
                    description: "Macro agent mailboxes: wake the agent on new mail",
                }),
            Operation::Other,
        )
        .await
    }
}
