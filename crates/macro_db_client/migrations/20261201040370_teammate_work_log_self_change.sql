-- A teammate's change to its own layer (its principles, persona or standing
-- instructions), and a request from its team to revert one, in its work log.
-- See crates/teammate_work_log.
SET LOCAL lock_timeout = '3s';

ALTER TYPE teammate_work_log_kind ADD VALUE 'self_change';
ALTER TYPE teammate_work_log_kind ADD VALUE 'revert_requested';
