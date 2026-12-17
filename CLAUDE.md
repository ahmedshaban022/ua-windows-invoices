# ua-invoices

Offline Windows desktop invoicing app: Arabic, right-to-left, used by a real client.
Tauri 2 + Rust + SQLite backend, React 19 + TypeScript frontend.

## Commands

| What | Command |
| --- | --- |
| Types, formatting, unit tests | `npm run typecheck`, `npm run lint`, `npm run test:unit` |
| End-to-end (browser mock) | `npm run build`, then `npm run test:e2e` |
| Rust | `cmd /c "call scripts\msvc-env.bat && cargo test --manifest-path src-tauri\Cargo.toml"` |
| Rust lint | the same wrapper with `cargo clippy --all-targets -- -D warnings`; `cargo fmt --all` |

- `cargo` needs `scripts/msvc-env.bat` first, otherwise linking fails.
- `test:e2e` serves `dist/`. Without a fresh `npm run build` it tests the old code.
- `npm run tauri:dev` opens the **real user database** in `%APPDATA%\com.ua.invoice` and
  migrates it. Ask before running it.

Run all of the checks above before calling a change done.

## Where things live

- `src-tauri/src/domain`: money, quantities, totals, the printed document. No database.
- `src-tauri/src/services`: SQL and transactions. `commands`: thin Tauri wrappers.
- `src/lib/api.ts`: the only place the frontend calls a command.
- `src/pages/InvoiceEditorPage.tsx`: one editor for new invoices, drafts and issued invoices.

A new command touches `services` → `commands` → the list in `lib.rs` → `api.ts` → `types.ts` →
`mock.ts`.

## Rules

- **Money is integer minor units, quantities are integer thousandths.** No floats. Rust computes
  every stored total; the frontend sends what the user typed, as text.
- **`src/lib/mock.ts` must behave like Rust.** The end-to-end suite only sees the mock, so a
  difference there hides real bugs. Cover the Rust side with its own test.
- **Migrations are append-only.** Add the next numbered file and register it in `db/migrate.rs`.
  Never edit one that shipped.
- **One document, four outputs.** Preview, PDF, print and images all render
  `InvoiceDocument.tsx`. Never build a separate layout for one of them.
- Interface text is Arabic. Use logical CSS properties (`inline-start`), and the app's own
  `Select`, never a native `<select>`.

## Invoice lifecycle

- A draft has no permanent number. Issuing allocates one inside the transaction; numbers are
  never reused, not even after a permanent delete.
- Issuing freezes the seller snapshot (company, logo, colour). Settings changes never reach an
  issued invoice.
- Editing an issued invoice overwrites it in place: the number, the snapshot and `created_at`
  stay, `edited_at` is set. Earlier versions are not kept.
- `invoices` with status `draft` are invoices the user saved. The `drafts` table is something
  else: the autosaved working copy for crash recovery, keyed `new-invoice` or
  `edit-invoice-<id>`.

## Releasing

Follow `docs/UPDATER.md`. The default branch is `feat/invoice-desktop-app`; there is no `main`.
The version lives in `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `Cargo.lock` and
`src-tauri/tauri.conf.json`, and must match the `v*` tag. Pushing the tag builds a **draft**
release; clients are notified only once it is published. Release only when asked.

Keep `docs/USER-GUIDE.md` (Arabic, for the client) and `docs/VERIFICATION.md` in step with
behaviour changes.
