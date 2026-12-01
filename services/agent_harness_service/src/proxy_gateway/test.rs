use super::mebibytes;

#[test]
fn whole_mebibytes_round_down_until_the_last_report() {
    let mebibyte = 1024 * 1024;
    assert_eq!(mebibytes(0, false), 0);
    assert_eq!(mebibytes(mebibyte - 1, false), 0);
    assert_eq!(mebibytes(mebibyte * 3 + 5, false), 3);
    assert_eq!(mebibytes(mebibyte * 3 + 5, true), 4);
    assert_eq!(mebibytes(mebibyte * 3, true), 3);
    assert_eq!(mebibytes(0, true), 0);
}
