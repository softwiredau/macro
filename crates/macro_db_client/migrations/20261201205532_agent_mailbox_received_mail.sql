-- Mail received in agent teammates' mailboxes, one row per message: the
-- dedupe of the provider's webhook deliveries (which may repeat for a day)
-- and the outbox of the `mail.received` event and computer wake. Rows go
-- with their mailbox and are pruned after a week.
CREATE TABLE agent_mailbox_received_mail (
    provider_mailbox_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES agent_mailboxes(user_id) ON DELETE CASCADE,
    event_id UUID NOT NULL,
    received_at TIMESTAMPTZ NOT NULL,
    injection_risk TEXT NOT NULL,
    -- 'wake', 'automated' or 'high_risk'; only 'wake' is relayed.
    disposition TEXT NOT NULL,
    traceparent TEXT,
    -- When mail.received went out; a failed wake then retries only the wake.
    published_at TIMESTAMPTZ,
    relayed_at TIMESTAMPTZ,
    attempts INTEGER NOT NULL DEFAULT 0,
    retry_after TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (provider_mailbox_id, message_id)
);

-- The relay's work: wakes not yet relayed, by when they are due.
CREATE INDEX agent_mailbox_received_mail_due_idx
    ON agent_mailbox_received_mail (retry_after)
    WHERE relayed_at IS NULL AND disposition = 'wake';

-- An agent catching up on its wakes, by event id (time-ordered UUIDv7), and
-- the cascade from agent_mailboxes.
CREATE INDEX agent_mailbox_received_mail_user_event_idx
    ON agent_mailbox_received_mail (user_id, event_id);

-- Pruning by age.
CREATE INDEX agent_mailbox_received_mail_created_idx
    ON agent_mailbox_received_mail (created_at);

-- A delivery names the provider's mailbox. agent_mailboxes has one row per
-- agent teammate, so a plain build is brief.
CREATE UNIQUE INDEX agent_mailboxes_provider_mailbox_idx
    ON agent_mailboxes (provider_mailbox_id)
    WHERE provider_mailbox_id IS NOT NULL;
