# usage_ledger

## What it is

One ledger for metered use that is not a model call (the usage metering
spec, mac-goz5.53), starting with a teammate's computer minutes and its
Deadsimple mail calls. Each use is priced once, when recorded, in integer
micro-dollars, and never changed. Each SKU names the bill that pays for it
(`Pool`). Model calls stay in `crates/ai_usage` for now.

## Start here

- `src/domain/models.rs`: `Sku` (every SKU a producer records), `UsageKind`,
  `Pool`, `EntityType`, `IdempotencyKey`, `NewUsage`, `RecordedUsage`.
- `src/domain/ports.rs`: `UsageLedger::record`, for producers;
  `UsagePrices::list_price`, the rate a screen shows.
- `src/outbound/pg.rs`: the record transaction (price, event, hourly
  rollup) and the list price read.

## Scope

- Owns: `usage_sku`, `usage_price`, `usage_event`, `usage_rollup_hour`.
- Not here: AI usage and its allowance → `crates/ai_usage`,
  `crates/ai_billing`; the producers record from their own crates through
  a port of their own.

## Checks

- `cargo test -p usage_ledger --all-features` (`SQLX_OFFLINE` unset, migrated
  DB).

## Gotchas

- A new SKU is a `Sku` variant plus its `usage_sku` row, and a
  `usage_price` row, in the producer's migration. A SKU with no price in
  effect is `Unpriced`, never recorded free.
- The event id is UUIDv5 of the producer's key: a repeat answers the first
  record (`replayed`); the same key for a different use is `Conflict`.
- The price is the one in effect at `occurred_at`, the team's own before the
  list price.
- `billable` is a set customer price on a resellable SKU. A NULL customer
  price, or a non-resellable SKU, is recorded at its cost and never billed.
- `usage_event` is append-only (a trigger refuses UPDATE and DELETE); a
  correction is a new row naming the one it `adjusts`.
- High-volume producers sum before they record (one event per computer
  per minute, never per sample).
- The hourly rollups are kept from the first event. Their readers (month
  to date, the Costs tab, spending limits) come with those features.

## Related

- Rules: `.agents/rules/rust/architecture.md`, `.agents/rules/observability.md`
