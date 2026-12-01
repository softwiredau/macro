use chrono::{TimeZone, Utc};

use super::minute_of;

#[test]
fn a_report_belongs_to_the_minute_it_arrived_in() {
    let at = Utc.with_ymd_and_hms(2026, 12, 1, 21, 30, 45).unwrap();
    assert_eq!(
        minute_of(at),
        Utc.with_ymd_and_hms(2026, 12, 1, 21, 30, 0).unwrap()
    );
}

mod ledger {
    use macro_db_migrator::MACRO_DB_MIGRATIONS;
    use macro_user_id::{cowlike::CowLike, user_id::MacroUserIdStr};
    use sqlx::PgPool;
    use uuid::Uuid;

    use super::super::{Advanced, ProxyLedger, pg::PgProxyLedger};
    use crate::solver_runs::test::{AGENT, OTHER_AGENT, insert_agent};

    fn agent(id: &str) -> MacroUserIdStr<'static> {
        MacroUserIdStr::parse_from_str(id)
            .expect("a test agent id")
            .into_owned()
    }

    async fn new_bytes(
        ledger: &PgProxyLedger,
        agent: &MacroUserIdStr<'static>,
        session: Uuid,
        total: u64,
    ) -> u64 {
        let Advanced { new_bytes, .. } = ledger.advance(agent, session, total).await.unwrap();
        new_bytes
    }

    #[sqlx::test(migrator = "MACRO_DB_MIGRATIONS")]
    async fn each_report_yields_only_the_bytes_beyond_the_largest_total_before_it(
        pool: PgPool,
    ) -> anyhow::Result<()> {
        insert_agent(&pool, AGENT).await?;
        insert_agent(&pool, OTHER_AGENT).await?;
        let ledger = PgProxyLedger::new(pool);
        let (sam, kai) = (agent(AGENT), agent(OTHER_AGENT));
        let (first, second) = (Uuid::new_v4(), Uuid::new_v4());

        assert_eq!(new_bytes(&ledger, &sam, first, 3_000).await, 3_000);
        // The same report again, and an older, smaller one, add nothing.
        assert_eq!(new_bytes(&ledger, &sam, first, 3_000).await, 0);
        assert_eq!(new_bytes(&ledger, &sam, first, 1_000).await, 0);
        assert_eq!(new_bytes(&ledger, &sam, first, 5_000).await, 2_000);
        // Another forwarder run, and another agent, count from zero.
        assert_eq!(new_bytes(&ledger, &sam, second, 700).await, 700);
        assert_eq!(new_bytes(&ledger, &kai, first, 400).await, 400);
        assert_eq!(new_bytes(&ledger, &sam, first, 5_001).await, 1);
        Ok(())
    }
}
