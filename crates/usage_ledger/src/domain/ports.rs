//! Ports of the usage ledger.

use chrono::{DateTime, Utc};

use super::models::{NewUsage, RecordError, RecordedUsage, UsageScope, UsageTotal};

/// Where metered use is recorded.
pub trait UsageLedger: Send + Sync + 'static {
    /// Price the use with the price in effect at its `occurred_at` and append
    /// it, with its hour's rollup, in one transaction. Idempotent on its key:
    /// a repeat records nothing and answers the first record (`replayed`).
    /// Awaited, and an error is returned, never swallowed; on
    /// [`RecordError::Storage`] the producer retries with the same key.
    fn record(
        &self,
        usage: NewUsage,
    ) -> impl Future<Output = Result<RecordedUsage, RecordError>> + Send;
}

/// Sums of recorded use.
pub trait UsageTotals: Send + Sync + 'static {
    /// The scope's use per SKU over the hours from `from`'s up to `to`
    /// (hours starting before `to`): month to date, the Costs tab, spending
    /// limits. Reads the hourly rollups.
    fn totals(
        &self,
        scope: &UsageScope,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
    ) -> impl Future<Output = Result<Vec<UsageTotal>, RecordError>> + Send;
}
