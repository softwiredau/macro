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
