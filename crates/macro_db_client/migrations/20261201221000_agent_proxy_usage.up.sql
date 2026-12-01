-- Bytes an agent teammate's browser moved through the residential proxy pool,
-- one row per forwarder run (`session_id`), reported by the agent's computer as
-- running totals. The row is the idempotency record: a repeated or reordered
-- report never bills a byte twice, whichever replica takes it.
-- Backward compatible: a new table, nothing existing is touched.
SET LOCAL lock_timeout = '5s';
CREATE TABLE agent_proxy_usage (
    user_id TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE ON UPDATE CASCADE,
    session_id UUID NOT NULL,
    -- The largest running total reported so far, in bytes (both directions).
    reported_bytes BIGINT NOT NULL CHECK (reported_bytes >= 0),
    -- Whole mebibytes already recorded for this session.
    billed_mebibytes BIGINT NOT NULL DEFAULT 0 CHECK (billed_mebibytes >= 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, session_id)
);
