-- One ledger for everything metered that is not a model call: computer
-- time, mail, proxy bytes, CAPTCHA solves. Each event is priced once, when it
-- is recorded, in integer micro-dollars, from the price in effect then, and
-- is never changed afterwards. See crates/usage_ledger and the usage metering
-- spec (mac-goz5.53).
SET LOCAL lock_timeout = '3s';

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- What can be metered, in which unit, and which bill pays for it.
CREATE TABLE usage_sku (
    -- 'computer.time.standard', 'mail.message.sent', 'proxy.residential.byte'.
    sku TEXT PRIMARY KEY,
    -- ai, computer, mail, proxy, captcha, web_search.
    kind TEXT NOT NULL,
    -- minute, call, message, byte, task.
    unit TEXT NOT NULL,
    -- ai_allowance: AI's allowance, credits and overage; teammate_bill: the
    -- teammate's bill; absorbed: cost only, never billed.
    pool TEXT NOT NULL,
    -- False: never billable, whatever its price (a vendor that forbids resale).
    resellable BOOLEAN NOT NULL,
    CONSTRAINT usage_sku_name CHECK (sku ~ '^[a-z0-9_]+(\.[a-z0-9_-]+)+$'),
    CONSTRAINT usage_sku_kind CHECK (sku LIKE kind || '.%'),
    CONSTRAINT usage_sku_pool CHECK (pool IN ('ai_allowance', 'teammate_bill', 'absorbed'))
);

-- What a unit costs us and what we charge for it, from a moment on: the list
-- price (team_id NULL) or a team's own. One price per SKU and team at any
-- moment. A wrong price is fixed by a new row going forward, never by
-- changing events.
CREATE TABLE usage_price (
    id UUID PRIMARY KEY,
    sku TEXT NOT NULL REFERENCES usage_sku (sku),
    team_id UUID REFERENCES team (id) ON DELETE CASCADE,
    effective_from TIMESTAMPTZ NOT NULL,
    effective_until TIMESTAMPTZ,
    -- What the provider charges us per unit, in micro-dollars.
    cost_micros_per_unit NUMERIC NOT NULL,
    -- What we charge per unit; NULL: not billable.
    price_micros_per_unit NUMERIC,
    currency TEXT NOT NULL DEFAULT 'USD',
    CONSTRAINT usage_price_cost CHECK (cost_micros_per_unit >= 0),
    CONSTRAINT usage_price_price CHECK (price_micros_per_unit IS NULL OR price_micros_per_unit >= 0),
    CONSTRAINT usage_price_usd CHECK (currency = 'USD'),
    CONSTRAINT usage_price_ordered CHECK (effective_until IS NULL OR effective_until > effective_from),
    CONSTRAINT usage_price_once EXCLUDE USING gist (
        sku WITH =,
        (COALESCE(team_id, '00000000-0000-0000-0000-000000000000'::uuid)) WITH =,
        tstzrange(effective_from, effective_until) WITH &&
    )
);

-- Each metered use, priced once. Append-only: a correction is a new row that
-- names the one it adjusts.
CREATE TABLE usage_event (
    -- UUIDv5 of the producer's idempotency key.
    id UUID PRIMARY KEY,
    occurred_at TIMESTAMPTZ NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    sku TEXT NOT NULL REFERENCES usage_sku (sku),
    quantity NUMERIC NOT NULL,
    cost_micros BIGINT NOT NULL,
    -- What it is priced at; billed only when billable (priced, and its SKU
    -- resellable).
    price_micros BIGINT NOT NULL,
    billable BOOLEAN NOT NULL,
    -- The usage_price row it was priced with.
    price_row UUID NOT NULL REFERENCES usage_price (id),
    team_id UUID,
    user_id TEXT NOT NULL,
    agent_user_id TEXT,
    -- What it was for: a task, a computer, a mailbox, a session.
    entity_type TEXT,
    entity_id TEXT,
    wake_id UUID,
    trace_id TEXT,
    adjusts UUID REFERENCES usage_event (id),
    CONSTRAINT usage_event_entity CHECK ((entity_type IS NULL) = (entity_id IS NULL)),
    -- Only an adjustment takes something back.
    CONSTRAINT usage_event_nonnegative CHECK (
        adjusts IS NOT NULL OR (quantity >= 0 AND cost_micros >= 0 AND price_micros >= 0)
    )
);

CREATE FUNCTION usage_event_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'usage events are append-only; record an adjustment instead';
END;
$$;

CREATE TRIGGER usage_event_immutable
    BEFORE UPDATE OR DELETE ON usage_event
    FOR EACH ROW EXECUTE FUNCTION usage_event_immutable();

CREATE INDEX usage_event_agent ON usage_event (agent_user_id, occurred_at) WHERE agent_user_id IS NOT NULL;
CREATE INDEX usage_event_team ON usage_event (team_id, occurred_at) WHERE team_id IS NOT NULL;

-- Each hour's events summed, kept in the same transaction as each event: what
-- month to date, the Costs tab and the spending limits read.
CREATE TABLE usage_rollup_hour (
    team_id UUID,
    user_id TEXT NOT NULL,
    agent_user_id TEXT,
    sku TEXT NOT NULL REFERENCES usage_sku (sku),
    hour TIMESTAMPTZ NOT NULL,
    events BIGINT NOT NULL,
    quantity NUMERIC NOT NULL,
    cost_micros BIGINT NOT NULL,
    price_micros BIGINT NOT NULL,
    billable_price_micros BIGINT NOT NULL,
    CONSTRAINT usage_rollup_hour_on_the_hour CHECK (hour = date_trunc('hour', hour)),
    CONSTRAINT usage_rollup_hour_once UNIQUE NULLS NOT DISTINCT (team_id, user_id, agent_user_id, sku, hour)
);

CREATE INDEX usage_rollup_hour_agent ON usage_rollup_hour (agent_user_id, hour) WHERE agent_user_id IS NOT NULL;
CREATE INDEX usage_rollup_hour_team ON usage_rollup_hour (team_id, hour) WHERE team_id IS NOT NULL;
CREATE INDEX usage_rollup_hour_user ON usage_rollup_hour (user_id, hour);

-- The SKUs of the first producers. Their prices come with each producer; the
-- proxy's cost is not known yet, so it is recorded at no cost until a dated
-- cost row follows.
INSERT INTO usage_sku (sku, kind, unit, pool, resellable)
VALUES
    ('computer.time.standard', 'computer', 'minute', 'teammate_bill', true),
    ('mail.inbox.created', 'mail', 'call', 'teammate_bill', true),
    ('mail.message.sent', 'mail', 'call', 'teammate_bill', true),
    ('mail.message.read', 'mail', 'call', 'teammate_bill', true),
    ('proxy.residential.byte', 'proxy', 'byte', 'absorbed', true),
    ('captcha.recaptcha-v2', 'captcha', 'task', 'absorbed', false),
    ('captcha.recaptcha-v2-enterprise', 'captcha', 'task', 'absorbed', false),
    ('captcha.recaptcha-v3', 'captcha', 'task', 'absorbed', false),
    ('captcha.recaptcha-v3-enterprise', 'captcha', 'task', 'absorbed', false),
    ('captcha.turnstile', 'captcha', 'task', 'absorbed', false);

INSERT INTO usage_price (id, sku, team_id, effective_from, cost_micros_per_unit, price_micros_per_unit)
VALUES ('0193a1b2-0000-7000-8000-0000000000b1', 'proxy.residential.byte', NULL, '2026-12-01T00:00:00Z', 0, NULL);
