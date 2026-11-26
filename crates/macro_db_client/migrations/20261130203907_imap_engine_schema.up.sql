-- Tables the IMAP engine owns. Each belongs to one IMAP email link, and
-- disconnecting the link cascades its retained mail and secrets. All are new,
-- so only the foreign keys to email_links take a lock on an existing table.
SET LOCAL lock_timeout = '5s';

CREATE TABLE imap_accounts (
    link_id UUID PRIMARY KEY REFERENCES email_links(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    sync_generation BIGINT NOT NULL,
    grant_generation BIGINT NOT NULL,
    credential_ciphertext BYTEA NOT NULL,
    state JSONB NOT NULL DEFAULT '{}'::jsonb,
    revision BIGINT NOT NULL DEFAULT 0,
    folder_preferences_revision BIGINT NOT NULL DEFAULT 0,
    folder_role_overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
    excluded_folder_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    watched_folder_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    lease_id UUID,
    lease_until TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX imap_accounts_scheduler ON imap_accounts (updated_at, link_id);

-- Connection ownership is separate from short command leases. Owners close
-- sockets within 240 seconds; takeover waits 360, leaving a fenced handover gap.
CREATE TABLE imap_account_owners (
    link_id UUID PRIMARY KEY REFERENCES imap_accounts(link_id) ON DELETE CASCADE,
    owner_id UUID NOT NULL,
    sync_generation BIGINT NOT NULL,
    grant_generation BIGINT NOT NULL,
    lease_until TIMESTAMPTZ NOT NULL
);

CREATE TABLE imap_state_entries (
    link_id UUID NOT NULL REFERENCES imap_accounts(link_id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    folder_id TEXT,
    message_id TEXT,
    sequence BIGINT,
    received_at TIMESTAMPTZ,
    fingerprint BYTEA CHECK (fingerprint IS NULL OR octet_length(fingerprint) = 32),
    document JSONB NOT NULL,
    body BYTEA,
    CHECK (kind <> 'location' OR fingerprint IS NOT NULL),
    PRIMARY KEY (link_id, kind, key)
);
CREATE INDEX imap_state_folder_members ON imap_state_entries (link_id, folder_id, message_id)
    WHERE kind = 'location';
-- Draft hydration and cleanup also find children by message id.
CREATE INDEX imap_state_message_locations ON imap_state_entries (link_id, kind, message_id)
    WHERE kind IN ('location', 'attachment', 'upload');
CREATE INDEX imap_state_folder_changes ON imap_state_entries (link_id, folder_id, sequence)
    WHERE kind = 'change';
CREATE INDEX imap_state_recent_messages ON imap_state_entries (link_id, received_at DESC, key)
    WHERE kind = 'message';
CREATE INDEX imap_state_location_fingerprints ON imap_state_entries (link_id, fingerprint)
    WHERE kind = 'location';

-- Shared protocol timing only; the key is a digest so hostnames are not retained.
CREATE TABLE imap_idle_hosts (
    host_hash TEXT PRIMARY KEY,
    state JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX imap_idle_hosts_expiry ON imap_idle_hosts (updated_at);

CREATE TABLE imap_verifications (
    id UUID PRIMARY KEY,
    user_id TEXT NOT NULL,
    credential_ciphertext BYTEA NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_by UUID REFERENCES email_links(id) ON DELETE CASCADE
);
CREATE INDEX imap_verifications_expiry ON imap_verifications (expires_at);
-- Consumed receipts are retained; expiry cleanup skips that growing history.
CREATE INDEX imap_verifications_unconsumed_expiry ON imap_verifications (expires_at, id)
    WHERE consumed_by IS NULL;

-- Public-host hashes and keyed owner/login pseudonyms with attempt counts; no raw credentials.
CREATE TABLE imap_verification_limits (
    scope_hash TEXT NOT NULL,
    window_start TIMESTAMPTZ NOT NULL,
    attempts INTEGER NOT NULL CHECK (attempts > 0),
    PRIMARY KEY (scope_hash, window_start)
);
CREATE INDEX imap_verification_limits_expiry ON imap_verification_limits (window_start);

-- Settings can inspect an active link that needs reauthentication. Commands,
-- watches and state writes add the credential-health fence.
CREATE VIEW imap_current_links AS
    SELECT id, macro_id, sync_generation, grant_generation, needs_reauth
    FROM email_links
    WHERE provider = 'IMAP' AND is_sync_active
        AND disconnect_requested_at IS NULL AND deleting_at IS NULL;
