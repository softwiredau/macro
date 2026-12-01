//! [`ProxyLedger`] in Postgres.

use macro_user_id::user_id::MacroUserIdStr;
use sqlx::PgPool;
use uuid::Uuid;

use super::{Advanced, ProxyLedger, mebibytes};

pub(crate) struct PgProxyLedger {
    pool: PgPool,
}

impl PgProxyLedger {
    pub(crate) fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

#[async_trait::async_trait]
impl ProxyLedger for PgProxyLedger {
    async fn advance(
        &self,
        agent: &MacroUserIdStr<'static>,
        session: Uuid,
        total_bytes: u64,
        last: bool,
    ) -> anyhow::Result<Advanced> {
        let total = i64::try_from(total_bytes)?;
        let mut tx = self.pool.begin().await?;
        sqlx::query!(
            "INSERT INTO agent_proxy_usage (user_id, session_id, reported_bytes)
             VALUES ($1, $2, 0) ON CONFLICT (user_id, session_id) DO NOTHING",
            agent.as_ref(),
            session
        )
        .execute(&mut *tx)
        .await?;
        let row = sqlx::query!(
            "SELECT reported_bytes, billed_mebibytes FROM agent_proxy_usage
             WHERE user_id = $1 AND session_id = $2 FOR UPDATE",
            agent.as_ref(),
            session
        )
        .fetch_one(&mut *tx)
        .await?;
        // A late or repeated report never lowers the total.
        let reported = row.reported_bytes.max(total);
        let owed = i64::try_from(mebibytes(u64::try_from(reported)?, last))?;
        let billed = row.billed_mebibytes.max(owed);
        sqlx::query!(
            "UPDATE agent_proxy_usage
             SET reported_bytes = $3, billed_mebibytes = $4, updated_at = now()
             WHERE user_id = $1 AND session_id = $2",
            agent.as_ref(),
            session,
            reported,
            billed
        )
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(Advanced {
            new_mebibytes: u64::try_from(billed - row.billed_mebibytes)?,
            reported_bytes: u64::try_from(reported)?,
        })
    }
}
