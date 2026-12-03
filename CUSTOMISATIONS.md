# Softwired customisations of Macro

## Purpose
This fork (`softwiredau/macro`) holds Softwired's own customisations of [Macro](https://macro.com), the open-source workspace app from `macro-inc/macro`. All of our changes live on the `dev` branch. `main` is left as a clean mirror of upstream and is never pushed to from here.

## Licence and public-fork caveats
- Macro is licensed under the AGPL (see `LICENSE.txt`). If we run a modified version as a network service for other people, we must offer those users the corresponding source of our changes.
- A public fork means everything committed here is public. Never commit secrets, customer data, client names, emails, phone numbers or internal URLs. The repo's pre-commit hook scans for some of these, but it is a backstop only.
- Keep Softwired-specific private material in a separate private repo, not here.
- Do not open PRs to upstream, push tags or deploy anything without James's approval.

## Running the app (macOS)
Macro's full backend is Linux-only. On macOS we run the web front end against Macro's hosted `*-dev` services (see `docs/development/running-locally.md`).

1. Install Nix (with flakes enabled), once.
2. From the repo root:
   ```bash
   nix develop
   bun install
   cd apps/web
   bun run dev
   ```
3. Vite prints the URL (`https://<hostname>:3000/app/`). Use `MACRO_DEV_HTTPS=false bun run dev` for plain HTTP, and `PORT=...` to change the port. To avoid certificate warnings, trust `infra/local/certs/ca.pem` once.
4. Sign in with an email code on that hostname.

An official desktop app is also available at https://macro.com/download.

## Syncing from upstream
```bash
git checkout dev
git fetch upstream
git merge upstream/main
# resolve conflicts, check the app still runs
git push origin dev
```

## Changelog
| Date | Change | Files | Notes |
|------|--------|-------|-------|
| 2026-12-03 | Added this document | `CUSTOMISATIONS.md` | Initial setup of the customisation fork |
