use super::*;

#[test]
fn a_sku_is_a_lowercase_dotted_name_with_a_kind() {
    let sku = Sku::new("computer.time.standard").unwrap();
    assert_eq!(sku.kind(), "computer");
    assert!(Sku::new("captcha.recaptcha-v2").is_ok());
    for bad in [
        "computer",
        "Computer.time",
        "computer..time",
        ".time",
        "proxy.byte ",
        "",
    ] {
        assert!(Sku::new(bad).is_err(), "{bad:?}");
    }
}

#[test]
fn a_key_names_one_event() {
    let key =
        IdempotencyKey::new("proxy:agent:proxy.residential.byte:s1:2026-12-01T10:00:00Z").unwrap();
    assert_eq!(key.event_id(), key.clone().event_id());
    assert_ne!(
        key.event_id(),
        IdempotencyKey::new("proxy:agent:other").unwrap().event_id()
    );
    assert!(IdempotencyKey::new("").is_err());
    assert!(IdempotencyKey::new("a\nb").is_err());
    assert!(IdempotencyKey::new(&"k".repeat(513)).is_err());
}

#[test]
fn pools_parse_from_their_names() {
    assert_eq!(Pool::parse("teammate_bill"), Some(Pool::TeammateBill));
    assert_eq!(Pool::parse("ai_allowance"), Some(Pool::AiAllowance));
    assert_eq!(Pool::parse("absorbed"), Some(Pool::Absorbed));
    assert_eq!(Pool::parse("free"), None);
}
