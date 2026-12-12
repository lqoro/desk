# Cloudflare Pages deploy (free plan)

Project `ladder-desk` (direct upload, no git integration). Custom domain `desk.lqoro.com` is a CNAME to `ladder-desk.pages.dev` at the DNS host.

1. Copy `docs/` to a new empty folder, replace `settings.js` with the deployed one (public OAuth client ID, `writerUrl` empty).
2. `python3 scripts/stamp.py <folder>` (cache-busting version on every file URL).
3. Copy `deploy/cloudflare/_headers` into the folder. It sets the real response headers: CSP, COOP same-origin-allow-popups, CORP, X-Frame-Options, nosniff, no-referrer, permissions policy, HSTS, noindex, no ACAO.
4. `CLOUDFLARE_ACCOUNT_ID=<id> npx wrangler pages deploy <folder> --project-name ladder-desk --branch main` (run from an empty directory, not from inside the repo).

Rollback: point the `desk` CNAME back to `base44.onrender.com` (the Base44 copy is kept as a backup).
