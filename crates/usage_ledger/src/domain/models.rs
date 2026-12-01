//! What is metered, and what recording it gives back.

#[cfg(test)]
mod test;

use chrono::{DateTime, Utc};
use macro_user_id::user_id::MacroUserIdStr;
use serde::Serialize;
use uuid::Uuid;

/// The namespace event ids are derived in from producers' keys.
const NAMESPACE: Uuid = Uuid::from_u128(0x0e5a_9e1e_d9e4_4c7a_8f31_5b2d_7c60_a1f3);

/// What is metered: `<kind>.<what>[.<variant>]`, lowercase, such as
/// `computer.time.standard` or `proxy.residential.byte`.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize)]
#[serde(transparent)]
pub struct Sku(String);

impl Sku {
    /// A SKU, when the name is one.
    pub fn new(name: &str) -> Result<Self, RecordError> {
        let mut parts = name.split('.');
        let kind = parts.next().unwrap_or_default();
        let rest: Vec<&str> = parts.collect();
        let kind_ok = !kind.is_empty()
            && kind
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_');
        let rest_ok = !rest.is_empty()
            && rest.iter().all(|part| {
                !part.is_empty()
                    && part.chars().all(|c| {
                        c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-'
                    })
            });
        if kind_ok && rest_ok {
            Ok(Self(name.to_string()))
        } else {
            Err(RecordError::InvalidInput(format!("{name:?} is not a SKU")))
        }
    }

    /// The name.
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Its kind: the part before the first dot.
    pub fn kind(&self) -> &str {
        self.0.split('.').next().unwrap_or_default()
    }
}

impl std::fmt::Display for Sku {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

/// Which bill pays for a SKU.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Pool {
    /// AI's allowance, then credits, then overage (`ai_billing`).
    AiAllowance,
    /// The teammate's bill.
    TeammateBill,
    /// Cost only: never billed.
    Absorbed,
}

impl Pool {
    /// The pool a stored name is, if any.
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "ai_allowance" => Some(Self::AiAllowance),
            "teammate_bill" => Some(Self::TeammateBill),
            "absorbed" => Some(Self::Absorbed),
            _ => None,
        }
    }
}

/// A producer's idempotency key: the same key is the same event.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IdempotencyKey(String);

impl IdempotencyKey {
    /// A key, when it is 1 to 512 characters with no control characters.
    pub fn new(key: &str) -> Result<Self, RecordError> {
        if key.is_empty() || key.chars().count() > 512 || key.chars().any(char::is_control) {
            return Err(RecordError::InvalidInput(
                "a key is 1 to 512 characters, none of them control characters".to_string(),
            ));
        }
        Ok(Self(key.to_string()))
    }

    /// The event id the key names.
    pub fn event_id(&self) -> Uuid {
        Uuid::new_v5(&NAMESPACE, self.0.as_bytes())
    }
}

/// What a use was for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EntityRef {
    /// `task`, `computer`, `mailbox`, `session`.
    pub entity_type: String,
    /// Its id.
    pub entity_id: String,
}

/// One metered use, as its producer records it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewUsage {
    /// The producer's key: repeating it records nothing new.
    pub key: IdempotencyKey,
    /// What was used.
    pub sku: Sku,
    /// How many units.
    pub quantity: u64,
    /// When; it picks the price.
    pub occurred_at: DateTime<Utc>,
    /// The team, when there is one; it picks a team's own price.
    pub team_id: Option<Uuid>,
    /// The person the use is for (an agent's owner, or the agent).
    pub user_id: MacroUserIdStr<'static>,
    /// The agent teammate that used it, if any.
    pub agent_user_id: Option<MacroUserIdStr<'static>>,
    /// What it was for.
    pub entity: Option<EntityRef>,
    /// The agent's wake, if any.
    pub wake_id: Option<Uuid>,
    /// The trace it was recorded in.
    pub trace_id: Option<String>,
}

/// A recorded use, as priced.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecordedUsage {
    /// The event.
    pub id: Uuid,
    /// What it cost us, in micro-dollars.
    pub cost_micros: i64,
    /// What we charge for it, in micro-dollars; zero when not billable.
    pub price_micros: i64,
    /// Whether it is billed.
    pub billable: bool,
    /// The bill that pays for it.
    pub pool: Pool,
    /// Whether the key was recorded before: nothing new was recorded, and
    /// this is the first record.
    pub replayed: bool,
}

/// The use of one SKU over a period, summed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageTotal {
    /// What was used.
    pub sku: Sku,
    /// The bill that pays for it.
    pub pool: Pool,
    /// Events.
    pub events: i64,
    /// Units, as a decimal string (bytes can be many).
    pub quantity: String,
    /// What it cost us, in micro-dollars.
    pub cost_micros: i64,
    /// What it is priced at, in micro-dollars.
    pub price_micros: i64,
    /// What of that is billed, in micro-dollars.
    pub billable_price_micros: i64,
}

/// Whose use a read sums.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UsageScope {
    /// A team's.
    Team(Uuid),
    /// An agent teammate's.
    Agent(MacroUserIdStr<'static>),
    /// A person's (or an agent's, as the payer side).
    User(MacroUserIdStr<'static>),
}

/// Why a use was not recorded.
#[derive(Debug, thiserror::Error)]
pub enum RecordError {
    /// The request breaks a rule.
    #[error("{0}")]
    InvalidInput(String),
    /// No such SKU.
    #[error("no SKU {0}")]
    UnknownSku(String),
    /// The SKU has no price in effect then.
    #[error("{sku} has no price at {at}")]
    Unpriced {
        /// The SKU.
        sku: String,
        /// When.
        at: DateTime<Utc>,
    },
    /// The key was recorded before for a different use.
    #[error("the key was recorded for a different use")]
    Conflict,
    /// Storage failed; retry with the same key.
    #[error("usage ledger storage failed")]
    Storage(rootcause::Report),
}
