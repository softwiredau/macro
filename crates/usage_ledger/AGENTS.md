# usage_ledger

## What it is

One ledger for metered use that is not a model call: computer time, mail,
proxy bytes, CAPTCHA solves (the usage metering spec, mac-goz5.53). Each use
is priced once, when recorded, in integer micro-dollars, and never changed.
Each SKU names the bill that pays for it: `ai_allowance`, `teammate_bill` or
`absorbed`. Model calls stay in `crates/ai_usage` for now.

## Start here

- `src/domain/models.rs`: `Sku`, `Pool`, `IdempotencyKey`, `NewUsage`,
  `RecordedUsage`, `UsageTotal`.
- `src/domain/ports.rs`: `UsageLedger::record` (producers) and
  `UsageTotals::totals` (readers).
- `src/outbound/pg.rs`: the record transaction (price, event, hourly
  rollup) and the totals read.

## Scope

- Owns: `usage_sku`, `usage_price`, `usage_event`, `usage_rollup_hour`.
- Not here: AI usage and its allowance → `crates/ai_usage`,
  `crates/ai_billing`; the producers (computer minutes, mail, proxy, CAPTCHA)
  record from their own crates.

## Checks

- `cargo test -p usage_ledger --all-features` (`SQLX_OFFLINE` unset, migrated
  DB).

## Gotchas

- The event id is UUIDv5 of the producer's key: a repeat answers the first
  record (`replayed`); the same key for a different use is `Conflict`.
- The price is the one in effect at `occurred_at`, the team's own before the
  list price. A use with none is `Unpriced`, never recorded free: seed a
  price row (cost 0 when unknown) before a producer records.
- `billable` is a set customer price on a resellable SKU. A non-resellable
  SKU keeps its price for margin, never billed.
- `usage_event` is append-only (a trigger refuses UPDATE and DELETE); a
  correction is a new row naming the one it `adjusts`.
- High-volume producers sum before they record (proxy bytes: one event per
  agent, session and minute).
- `totals` reads whole hours: from `from`'s hour up to `to`.

## Related

- Rules: `.agents/rules/rust/architecture.md`, `.agents/rules/observability.md`
