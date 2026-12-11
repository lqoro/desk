# Ladder Leads Call Desk

Static GitHub Pages frontend for the two callers. Google Sheets is the system of record and the only network destination for lead data. The Mac mini can be offline. The public repository and website contain no leads, credentials, user emails, or spreadsheet IDs.

## How it works

- The existing Call Desk layout reads Master and Tito’s list after Google sign-in. Both sheets must already grant the caller access. The private `Desk access` tab identifies the exact two verified Google accounts.
- Rust compiled to WebAssembly combines records using the normalized business name and phone, validates lead IDs, sorts follow-ups into Central-time buckets, and applies the call log. Ambiguous data blocks the affected refresh. Do-not-contact numbers and recorded opt-outs stay out of the queue and cannot be cleared by later call outcomes.
- New call outcomes, notes, and follow-up dates go into an append-only `Call Desk Log` tab in the Master spreadsheet. This tab is shared through the existing Master spreadsheet permissions. Source rows in both sheets are read-only in the desk. Concurrent outcomes stay in the history. An overlapping outcome needs review, while independent edits still apply. Notes are never evaluated as spreadsheet formulas.
- The access token lives in browser memory and is cleared on sign-out or refresh. Neither Google passwords nor access tokens belong in the repository. GitHub Pages serves only `docs/`.

## Google setup and cutover

1. In an owner-controlled Google Cloud project, enable the Google Sheets API and set up a Web OAuth client in External / Testing mode. Add exactly the two existing sheet users and the exact HTTPS origin. A browser token flow uses only the public OAuth client ID.
2. Leave `sheetsWritesEnabled` off for the public site while testing. On the two private workbook copies, set up the tabs below and test authentication, loading, a call save, a reload, and a permanent opt-out. Confirm both original workbooks stayed unchanged.
3. After reporting the copy test, prepare the matching tabs in the production Master workbook and add the current opt-out numbers through the approved private workflow. Opt-outs received outside the desk must reach the shared do-not-contact tab before callers rely on the queue. Verify the existing Editor permission on both existing files, then test live read-only access.
4. Enable writes only after review. Both callers go to the same site, paste the private Master workbook link, and sign in with their existing Google account. The site gets Tito’s sheet from the private config tab.

The Master business tab is `Master`. Tito’s business tab is `Sheet1`.

| Private tab in Master | Header row and settings |
| --- | --- |
| Desk access | `Setting`, `Value`, then one row each for `owner_email`, `tito_email`, `tito_sheet` |
| Do not contact | `Phone` in A1, one phone per row |
| Call Desk Log | `Save ID`, `Business ID`, `Logged at`, `Caller`, `Previous outcome`, `Call outcome`, `Note`, `Previous follow-up`, `Next follow-up date` |

## Build

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --locked --version 0.2.130
cargo test --locked
./scripts/build-web.sh
```

The generated JavaScript and WebAssembly files are checked in so GitHub Pages can publish `main:/docs` without running a build server.
