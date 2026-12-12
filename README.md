# Ladder Leads Call Desk

Static front end for the two callers. Google Sheets is the system of record. The page is hosted as plain static files (currently Cloudflare Pages at desk.lqoro.com). The public repository and website contain no leads, credentials, user emails, or spreadsheet IDs.

## How it works

- **Reading.** After Google sign-in the browser reads the Master and Tito sheets with a read-only token (`spreadsheets.readonly`). The private `Desk access` tab names the two verified Google accounts and Tito's sheet.
- **Engine.** Rust compiled to WebAssembly merges the sheets by normalized business name and phone, sorts follow-ups into Central-time buckets (Overdue, Today, Upcoming; each lead is in exactly one) and applies the saved call log. Opt-outs are keyed by normalized phone number, so they survive a lead ID change and cannot be cleared by a later outcome.
- **Restrictions.** Leads marked "Do not return", screened out, on HOLD, or "do not text / call first" never enter the queue. They show a banner and a badge instead. Only real, confirmed opt-outs go in `Do not contact`.
- **Saving (off until cutover).** The browser never writes to Google. It sends its read-only token to a small local program, `desk-writer`, which re-checks the token (right app, exactly the read-only scopes), the account (owner or Tito only), re-reads both sheets, re-runs the checks, and appends one row to a separate journal workbook that holds only `Call Desk Log` and `Do not contact`. The writer uses its own `drive.file` token, which can open only that workbook and gets 403/404 on the Master and Tito sheets. Notes are stored as plain text, never as formulas.
- **Sign-in expiry.** In Google Testing mode consent lapses after 7 days and tokens after about an hour. The desk keeps any unsaved draft in the tab and asks for sign-in again.
- **Theme.** Follows the device light/dark setting. The header button cycles System, Light, and Dark and remembers the choice on this device.
- **Call and Copy for Cue.** Each action rechecks the signed-in account, the business, and the current suppression lists before giving the number to the dialer or copying a Cue v2 card. A failed check pauses both. Cue cards use typed limits, distinguish calls from sent texts, and bound free text. Confirmed opt-outs, holds, wrong numbers, and screening skips cannot be copied or dialed. The clipboard holds the phone and notes in plain text. Keep Windows clipboard history and cross-device sync off for these cards.
- The access token lives in browser memory and is cleared on sign-out or refresh.

## Settings

`docs/settings.js` is deliberately blank in this repo. The deployed copy sets the public OAuth client ID and keeps `writerUrl` empty while saves are off. Put the writer's HTTPS address in `writerUrl` and add it to `connect-src` in `index.html` only after review.

## Writer (`desk-writer`)

```sh
cargo build --release --features writer-server --bin desk-writer
CALL_DESK_WRITER_CONFIG=~/.config/ladder-desk/writer.json ./target/release/desk-writer serve
```

Subcommands: `authorize` (one-time local sign-in for the `drive.file` token), `init-journal`, `token read|write`, `serve`. The config and tokens live in a private folder outside the repo. See `tests/writer.rs` for the checks.

## Build

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --locked --version 0.2.130
cargo test --locked --features writer-server
node --test tests/cue.test.mjs
./scripts/build-web.sh
```

The generated JavaScript and WebAssembly files are checked in. Before deploying, copy `docs/` to the host folder, keep that folder's own `settings.js`, and run `python3 scripts/stamp.py <folder>`: static hosts cache scripts for an hour, and the stamp adds a version to every file URL so old and new files never mix.

## Calling mode and the Cue link

"Start calling" walks one business at a time: big Call button, then one-tap outcome buttons, then Next. Code: `docs/calling.js` (queue, follow-up dates, outcome codes), `docs/calling-ui.js` (screen), `docs/handoff.js` (Cue link). Contract with the Windows app: `../cue-desk-handoff-v1.md` (extends `../cue-call-card-v2.md`).

- **Hand-off.** The desk sends the Cue v2 card to Cue's loopback listener `http://127.0.0.1:47615` (Chrome/Edge only; one "local network access" prompt). No lead data goes in a URL. `cue://wake` carries no data and only starts Cue. If Cue does not answer, the desk offers Open Cue / Copy card and call anyway / Call without Cue.
- **Outcome.** Cue may suggest an outcome (codes only). The desk preselects it, except Do not contact, Not interested and Wrong number, which always need a tap. Saves are off, so outcomes stay as drafts in the tab (never stored); "Copy my outcomes" copies them as plain text.
- **Phone.** On a phone the Call button just dials (`tel:`). On Windows, `tel:` should open Phone Link; if nothing seems to open, the desk shows a hint.
- **Expected counts.** `node tools/count-expected.mjs master.csv [caller.csv] [dnc.csv]` runs the real engine over saved CSV copies and prints what the desk will show. Keep the CSVs outside the repo.
- **Roster.** The desk lists Master rows only. A caller-sheet row that matches no Master row is not listed and its result is ignored, but a "Do not contact" on it still blocks any Master row with the same phone. Caller-only rows cannot be opened or saved against.
- **Tests.** `node --test tests/*.mjs`. Browser fixture with fictional businesses: `scripts/make-fixture.sh /tmp/desk-fx`, serve it on `localhost:8741`, and run `CUE_ORIGINS=http://localhost:8741 node tools/fake-cue-bridge.mjs` (a test double of Cue's bridge). `?demo=desk|coach|calling|after|test` walks to a screen for screenshots; `?phone=1` forces phone mode.
- **Deploy.** The CSP `connect-src` must include `http://127.0.0.1:47615` (done in `docs/index.html` and `deploy/cloudflare/_headers`). `scripts/stamp.py` handles the new modules.
