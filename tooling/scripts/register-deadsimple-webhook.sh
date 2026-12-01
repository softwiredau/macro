#!/usr/bin/env bash
# Register the account-wide deadsimple.email webhook that wakes agent teammates
# when mail arrives, for one environment, then print its signing secret once.
# Put the secret in Doppler email-service <env> as DEADSIMPLE_WEBHOOK_SECRET.
# Safe to run again: an existing webhook to the same URL is left alone.
#
#   tooling/scripts/register-deadsimple-webhook.sh dev
#   tooling/scripts/register-deadsimple-webhook.sh prod
set -euo pipefail

case "${1:-}" in
  dev) doppler_config=dev ;;
  prod) doppler_config=prd ;;
  *)
    echo "usage: $0 <dev|prod>" >&2
    exit 2
    ;;
esac

cd "$(git rev-parse --show-toplevel)"
doppler run --project email-service --config "$doppler_config" -- \
  cargo run --quiet -p agent_mailbox --features register-webhook \
  --bin register_deadsimple_webhook -- --environment "$1"
