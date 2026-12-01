//! The usage ledger in Postgres: `usage_sku`, `usage_price`, `usage_event`
//! and `usage_rollup_hour`.
//!
//! A record is one transaction: the price in effect, the event, and its
//! hour's rollup. Two records of one key at once insert one event; the other
//! finds it and answers it as a replay.

#[cfg(test)]
mod test;

use chrono::{DateTime, Utc};
use sqlx::{PgPool, Postgres, Transaction};
use tracing::{Level, field::Empty};
use uuid::Uuid;

use crate::domain::{
    models::{NewUsage, Pool, RecordError, RecordedUsage, Sku, UsageScope, UsageTotal},
    ports::{UsageLedger, UsageTotals},
};

fn storage(error: sqlx::Error) -> RecordError {
    RecordError::Storage(rootcause::Report::new(error).into_dynamic())
}

fn pool_of(name: &str) -> Result<Pool, RecordError> {
    Pool::parse(name).ok_or_else(|| {
        RecordError::Storage(rootcause::report!("a stored SKU has an unknown pool").into_dynamic())
    })
}

/// Postgres implementation of [`UsageLedger`] and [`UsageTotals`].
#[derive(Clone)]
pub struct PgUsageLedger {
    pool: PgPool,
}

impl PgUsageLedger {
    /// The ledger on `pool`.
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    /// The event a key already recorded, if it did. A different use under
    /// the same key is a [`RecordError::Conflict`].
    async fn recorded(
        tx: &mut Transaction<'_, Postgres>,
        id: Uuid,
        usage: &NewUsage,
    ) -> Result<Option<RecordedUsage>, RecordError> {
        let Some(row) = sqlx::query!(
            r#"
            SELECT event.sku, event.quantity::text AS "quantity!", event.occurred_at,
                   event.user_id, event.cost_micros, event.price_micros, event.billable,
                   sku.pool
            FROM usage_event event
            JOIN usage_sku sku ON sku.sku = event.sku
            WHERE event.id = $1
            "#,
            id,
        )
        .fetch_optional(&mut **tx)
        .await
        .map_err(storage)?
        else {
            return Ok(None);
        };
        if row.sku != usage.sku.as_str()
            || row.quantity != usage.quantity.to_string()
            || row.occurred_at != usage.occurred_at
            || row.user_id != usage.user_id.as_ref()
        {
            return Err(RecordError::Conflict);
        }
        Ok(Some(RecordedUsage {
            id,
            cost_micros: row.cost_micros,
            price_micros: row.price_micros,
            billable: row.billable,
            pool: pool_of(&row.pool)?,
            replayed: true,
        }))
    }
}

impl UsageLedger for PgUsageLedger {
    #[tracing::instrument(
        name = "usage_ledger.record",
        skip_all,
        fields(
            usage.sku = %usage.sku,
            usage.kind = usage.sku.kind(),
            usage.pool = Empty,
            usage.billable = Empty,
            usage.event_id = Empty,
            outcome = Empty,
        ),
        err(level = Level::WARN)
    )]
    async fn record(&self, usage: NewUsage) -> Result<RecordedUsage, RecordError> {
        let span = tracing::Span::current();
        let id = usage.key.event_id();
        span.record("usage.event_id", tracing::field::display(id));
        let quantity = usage.quantity.to_string();
        let mut tx = self.pool.begin().await.map_err(storage)?;

        if let Some(recorded) = Self::recorded(&mut tx, id, &usage).await? {
            span.record("outcome", "replayed");
            return Ok(recorded);
        }

        // The team's own price beats the list price.
        let Some(price) = sqlx::query!(
            r#"
            SELECT sku.pool, sku.resellable, price.id AS "price_row?",
                   ROUND($3::text::numeric * price.cost_micros_per_unit)::bigint AS cost_micros,
                   ROUND($3::text::numeric * price.price_micros_per_unit)::bigint AS price_micros
            FROM usage_sku sku
            LEFT JOIN usage_price price
                ON price.sku = sku.sku
               AND (price.team_id = $2 OR price.team_id IS NULL)
               AND price.effective_from <= $4
               AND (price.effective_until IS NULL OR price.effective_until > $4)
            WHERE sku.sku = $1
            ORDER BY (price.team_id IS NULL)
            LIMIT 1
            "#,
            usage.sku.as_str(),
            usage.team_id,
            quantity,
            usage.occurred_at,
        )
        .fetch_optional(&mut *tx)
        .await
        .map_err(storage)?
        else {
            span.record("outcome", "unknown_sku");
            return Err(RecordError::UnknownSku(usage.sku.to_string()));
        };
        let (Some(price_row), Some(cost_micros)) = (price.price_row, price.cost_micros) else {
            span.record("outcome", "unpriced");
            return Err(RecordError::Unpriced {
                sku: usage.sku.to_string(),
                at: usage.occurred_at,
            });
        };
        let pool = pool_of(&price.pool)?;
        let billable = price.resellable && price.price_micros.is_some();
        let price_micros = price.price_micros.unwrap_or(0);
        span.record("usage.pool", tracing::field::debug(pool));
        span.record("usage.billable", billable);

        let inserted = sqlx::query_scalar!(
            r#"
            INSERT INTO usage_event (
                id, occurred_at, sku, quantity, cost_micros, price_micros, billable,
                price_row, team_id, user_id, agent_user_id, entity_type, entity_id,
                wake_id, trace_id
            )
            VALUES ($1, $2, $3, $4::text::numeric, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
            ON CONFLICT (id) DO NOTHING
            RETURNING id
            "#,
            id,
            usage.occurred_at,
            usage.sku.as_str(),
            quantity,
            cost_micros,
            price_micros,
            billable,
            price_row,
            usage.team_id,
            usage.user_id.as_ref(),
            usage.agent_user_id.as_ref().map(|agent| agent.as_ref()),
            usage
                .entity
                .as_ref()
                .map(|entity| entity.entity_type.as_str()),
            usage
                .entity
                .as_ref()
                .map(|entity| entity.entity_id.as_str()),
            usage.wake_id,
            usage.trace_id,
        )
        .fetch_optional(&mut *tx)
        .await
        .map_err(storage)?;
        if inserted.is_none() {
            // Recorded by a concurrent call with the same key, which waited
            // for it: answer that one.
            tx.rollback().await.map_err(storage)?;
            let mut tx = self.pool.begin().await.map_err(storage)?;
            let recorded = Self::recorded(&mut tx, id, &usage).await?.ok_or_else(|| {
                RecordError::Storage(
                    rootcause::report!("a conflicting usage event is gone").into_dynamic(),
                )
            })?;
            span.record("outcome", "replayed");
            return Ok(recorded);
        }

        sqlx::query!(
            r#"
            INSERT INTO usage_rollup_hour (
                team_id, user_id, agent_user_id, sku, hour, events, quantity,
                cost_micros, price_micros, billable_price_micros
            )
            VALUES ($1, $2, $3, $4, date_trunc('hour', $5::timestamptz), 1, $6::text::numeric, $7, $8, $9)
            ON CONFLICT ON CONSTRAINT usage_rollup_hour_once DO UPDATE
            SET events = usage_rollup_hour.events + 1,
                quantity = usage_rollup_hour.quantity + EXCLUDED.quantity,
                cost_micros = usage_rollup_hour.cost_micros + EXCLUDED.cost_micros,
                price_micros = usage_rollup_hour.price_micros + EXCLUDED.price_micros,
                billable_price_micros = usage_rollup_hour.billable_price_micros + EXCLUDED.billable_price_micros
            "#,
            usage.team_id,
            usage.user_id.as_ref(),
            usage.agent_user_id.as_ref().map(|agent| agent.as_ref()),
            usage.sku.as_str(),
            usage.occurred_at,
            quantity,
            cost_micros,
            price_micros,
            if billable { price_micros } else { 0 },
        )
        .execute(&mut *tx)
        .await
        .map_err(storage)?;
        tx.commit().await.map_err(storage)?;
        span.record("outcome", "recorded");
        Ok(RecordedUsage {
            id,
            cost_micros,
            price_micros,
            billable,
            pool,
            replayed: false,
        })
    }
}

impl UsageTotals for PgUsageLedger {
    #[tracing::instrument(name = "usage_ledger.totals", skip_all, err(level = Level::WARN))]
    async fn totals(
        &self,
        scope: &UsageScope,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
    ) -> Result<Vec<UsageTotal>, RecordError> {
        let (team, agent, user) = match scope {
            UsageScope::Team(team) => (Some(*team), None, None),
            UsageScope::Agent(agent) => (None, Some(agent.as_ref().to_string()), None),
            UsageScope::User(user) => (None, None, Some(user.as_ref().to_string())),
        };
        let rows = sqlx::query!(
            r#"
            SELECT rollup.sku, sku.pool,
                   SUM(rollup.events)::bigint AS "events!",
                   SUM(rollup.quantity)::text AS "quantity!",
                   SUM(rollup.cost_micros)::bigint AS "cost_micros!",
                   SUM(rollup.price_micros)::bigint AS "price_micros!",
                   SUM(rollup.billable_price_micros)::bigint AS "billable_price_micros!"
            FROM usage_rollup_hour rollup
            JOIN usage_sku sku ON sku.sku = rollup.sku
            WHERE ($1::uuid IS NULL OR rollup.team_id = $1)
              AND ($2::text IS NULL OR rollup.agent_user_id = $2)
              AND ($3::text IS NULL OR rollup.user_id = $3)
              AND rollup.hour >= date_trunc('hour', $4::timestamptz)
              AND rollup.hour < $5
            GROUP BY rollup.sku, sku.pool
            ORDER BY rollup.sku
            "#,
            team,
            agent,
            user,
            from,
            to,
        )
        .fetch_all(&self.pool)
        .await
        .map_err(storage)?;
        rows.into_iter()
            .map(|row| {
                Ok(UsageTotal {
                    sku: Sku::new(&row.sku)?,
                    pool: pool_of(&row.pool)?,
                    events: row.events,
                    quantity: row.quantity,
                    cost_micros: row.cost_micros,
                    price_micros: row.price_micros,
                    billable_price_micros: row.billable_price_micros,
                })
            })
            .collect()
    }
}
