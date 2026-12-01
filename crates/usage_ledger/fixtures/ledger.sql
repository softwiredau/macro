INSERT INTO macro_user (id, username, email, stripe_customer_id)
VALUES
    ('c1111111-1111-1111-1111-111111111111', 'agent', 'agent@example.com', 'cus_ul_agent'),
    ('c2222222-2222-2222-2222-222222222222', 'owner', 'owner@example.com', 'cus_ul_owner');

INSERT INTO "User" (id, email, macro_user_id, "isAgent")
VALUES
    ('macro|agent@example.com', 'agent@example.com', 'c1111111-1111-1111-1111-111111111111', true),
    ('macro|owner@example.com', 'owner@example.com', 'c2222222-2222-2222-2222-222222222222', false);

INSERT INTO team (id, name, owner_id)
VALUES ('00000000-0000-0000-0000-0000000007ea', 'Team', 'macro|owner@example.com');

-- A SKU for the tests: list price 0.5 micro-dollars cost and 2 charged per
-- unit until noon on Dec 2, then 1 and 3; the team pays 1 from Dec 1.
INSERT INTO usage_sku (sku, kind, unit, pool, resellable)
VALUES
    ('test.thing.unit', 'test', 'call', 'teammate_bill', true),
    ('test.thing.unsold', 'test', 'call', 'absorbed', false),
    ('test.thing.free', 'test', 'call', 'absorbed', true),
    ('test.thing.unpriced', 'test', 'call', 'absorbed', true);

INSERT INTO usage_price (id, sku, team_id, effective_from, effective_until, cost_micros_per_unit, price_micros_per_unit)
VALUES
    ('00000000-0000-0000-0000-0000000000a1', 'test.thing.unit', NULL, '2026-12-01T00:00:00Z', '2026-12-02T12:00:00Z', 0.5, 2),
    ('00000000-0000-0000-0000-0000000000a2', 'test.thing.unit', NULL, '2026-12-02T12:00:00Z', NULL, 1, 3),
    ('00000000-0000-0000-0000-0000000000a3', 'test.thing.unit', '00000000-0000-0000-0000-0000000007ea', '2026-12-01T00:00:00Z', NULL, 0.5, 1),
    ('00000000-0000-0000-0000-0000000000a4', 'test.thing.unsold', NULL, '2026-12-01T00:00:00Z', NULL, 10, 20),
    ('00000000-0000-0000-0000-0000000000a5', 'test.thing.free', NULL, '2026-12-01T00:00:00Z', NULL, 7, NULL);
