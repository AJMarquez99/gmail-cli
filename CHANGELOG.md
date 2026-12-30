# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/), and this project adheres to
[Semantic Versioning](https://semver.org/).

## [1.1.1] - 2026-12-29

### Fixed
- **`delete --permanent` now really deletes.** From any mailbox except Trash it could report `deleted`
  while Gmail only archived the message, leaving it in All Mail. It now moves the message to Trash,
  expunges it there and checks that it is gone. Messages "deleted" by earlier versions may still be in
  All Mail.
- `draft delete` could report success while the draft stayed in Drafts. It uses the same verified delete.
- Deleting a uid that isn't in the mailbox is now an error (exit 2) instead of a success. A message that
  reaches Trash but can't be removed or confirmed gone is exit 1, and the error gives its uid there.
- `draft send` no longer hides, or fails on, a draft it can't delete after sending. The send still
  succeeds and is logged, a warning says not to send it again, and the result reports `draftDeleted`.

## [1.1.0] - 2026-12-29

### Added
- **Multiple signatures per profile.** Add named ones as `signatures.<name>.text`, `.html` and
  `.images.<image>`, and pick one with `--signature <name>` on `send`, `draft create`, `reply` and
  `forward`, or the `signature` argument of the `gmail_send` MCP tool. `defaultSignature` sets which is
  used otherwise, and `gmail signature list` shows them. The plain `signature` works as before.
- **Signature images.** `signature.images.<name>` embeds a local PNG, JPEG or GIF (up to 1 MB) inline
  wherever `signature.html` uses `cid:<name>`: `send`, `draft create`, `reply`, `forward` and the
  `gmail_send` MCP tool. `--dry-run` lists them as `signatureImages`. Remote-URL signatures are unchanged.

### Security
- Signature images are read from the configured path and are not confined to `attachRoot`. They must be
  real images by file contents, and locked mode refuses changes to `signature.images` and `signatures.<name>.images`.

## [1.0.3] - 2026-12-29

Bug fix and security patch release.

### Fixed
- A stalled IMAP connection could crash the process instead of retrying. Closing the abandoned client
  makes imapflow emit an `error` event (e.g. `NoConnection`), and no listener was attached. The retry
  now runs, and a second stall reports the normal timeout error (exit 1).

### Security
- `mailparser` 3.12.4 → 3.15.17 (high; direct dependency, floor raised to `^3.15.17`): no longer depends
  on the vulnerable `domutils` (excessive CPU use and stack overflow on deeply nested HTML,
  GHSA-42h4-gpjh-8xhf and related). This applies to reading untrusted HTML mail.
- `cross-spawn` 7.0.6 → 7.1.2 (critical, Windows only; GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh,
  GHSA-w3gc-668g-rf8f, via the SDK): command and argument injection when spawning processes.
- `hono` 4.13.13 → 4.13.28 and `@hono/node-server` 2.1.5 → 2.2.0 (moderate, via the SDK): HTTP routing
  and server fixes. gmail-mcp runs over stdio only and serves no HTTP.
- `vite` 8.3.5 → 8.4.6 (critical, dev-only; GHSA-p4f5-76q4-ffq7): dev-server remote code execution.

## [1.0.2] - 2026-10-28

Security patch release. No behavior changes.

### Security
- `body-parser` 2.3.0 → 2.4.0 (high, GHSA-27r3-jxmh-p828, via the SDK's express): denial of service
  via trailing bytes after a compressed request body. gmail-mcp runs over stdio only, so express's
  HTTP body parsing is never reached.
- `zod` 4.4.3 → 4.6.7 (high, GHSA-mrhx-c7xc-m3w5; direct dependency, floor raised to `^4.6.7`):
  memory exhaustion while validating oversized constrained collections. Affects gmail-mcp tool-input
  validation; a local stdio client could only exhaust its own server process.
- `nodemailer` 10.0.11 → 10.2.1 (moderate; direct dependency, floor raised to `^10.2.1`):
  addressparser fixes (GHSA-8c8m-p3m8-cjg8, GHSA-m943-m63m-w62w, GHSA-85x2-q946-cp5h,
  GHSA-g73g-hqqh-jr95) and SMTP AUTH regex backtracking DoS (GHSA-4ffr-jq9g-5ffx). The recipient
  allowlist matches whole addresses exactly before anything reaches nodemailer, so mis-parsing could
  not route mail to an unlisted recipient; patched regardless.
- `mailparser` 3.9.29 → 3.12.4 (moderate; direct dependency, floor raised to `^3.12.4`): pulls in the
  patched nodemailer address parser used when reading headers.
- `@hono/node-server` 2.1.1 → 2.1.5 (moderate, GHSA-rmxm-3fg6-px4f, via the SDK): `serveStatic`
  double-decodes the request path. gmail-mcp does not serve static files.
- `fast-uri` 3.1.8 → 3.1.9 (moderate, via the SDK's ajv): scheme spoofing, host confusion and path
  normalization fixes (GHSA-w74x-v6f9-j3xg, GHSA-wjr9-j795-jxcr, GHSA-xhq7-xmqj-769h,
  GHSA-333x-w4r6-6crp).
- `ip-address` 10.7.2 → 10.7.5 (moderate, GHSA-rxp7-6hxx-x8q5, via imapflow's socks and the SDK):
  quadratic-time IPv6 zone-identifier matching.
- `qs` 6.16.0 → 6.17.0 (moderate, GHSA-6pq8-jhm2-2vcw, via the SDK's express): `stringify` with
  `arrayFormat: 'comma'` can throw (DoS). Not reached over stdio.
- `vitest` / `@vitest/mocker` 4.1.11 → 4.1.12 (moderate, dev-only; GHSA-qxg6-89mg-rqv8,
  GHSA-xp26-3454-mjgp): mock-registration code injection and a Windows redirect-allowlist bypass.

## [1.0.1] - 2026-10-21

Security patch release. No behavior changes.

### Security
- Upgraded `@modelcontextprotocol/sdk` 1.30.1 → 1.32.1 (GHSA: OAuth client could send credentials
  to an authorization server chosen by the MCP server). gmail-mcp uses only the stdio server, so it
  was not exposed through that path, but the dependency is now patched.
- `proxy-addr` 2.0.7 → 2.0.8 (critical, via the SDK's express): IP spoofing via IPv4-mapped IPv6
  trust subnets.
- `source-map-js` 1.2.1 → 1.2.2 (dev-only): event-loop denial of service.
- `hono` → 4.13.13 (moderate, via the SDK): `serveStatic` double-decodes the request path. gmail-mcp
  does not serve static files.
- `vite` → 8.3.4 (dev-only, via vitest): `launch-editor` command-execution fixes.

## [1.0.0] - 2026-09-27

The capability + organize-and-draft release. gmail-cli graduates to 1.0.0: per-profile
least-privilege scoping, a full compose/organize command surface, a local rules engine, and a
hardening pass across attachments, boundary locking, recipient fan-out, and file permissions — all
still App-Password-only (no OAuth), JSON-by-default, and fail-closed.

### Added
- **Per-profile capability scoping.** Five grantable buckets — `read`, `organize`, `draft`, `send`,
  `delete` — configured per profile as an allowlist (`capabilities`) or denylist (`deny`). Absent
  both = unrestricted (full back-compat). A central gate denies out-of-scope commands with new exit
  code **`4`**. Manage with `gmail profile caps <name> --allow ...|--deny ...`; inspect with
  `gmail whoami` and `gmail doctor`.
- **Draft family:** `gmail draft create` (IMAP APPEND to Drafts — no allowlist, nothing is sent),
  `gmail draft send <uid>` (enforces the allowlist, transmits, then deletes the draft),
  `gmail draft delete <uid>`.
- **Reply & forward:** `gmail reply <uid>` (threaded; `--all`, `--no-quote`, `--draft`) and
  `gmail forward <uid>` (quoted original + re-attached attachments).
- **Organize:** `gmail archive`, `gmail move <uid> <dest>`, `gmail trash <uid>`,
  `gmail delete <uid> --permanent`; `gmail mark` extended with `--star/--unstar` and
  `--important/--unimportant`; `gmail label create/delete/rename`.
- **Read additions:** `gmail read count`, `gmail read download <target> [--dir]`.
- **Local rules engine:** per-profile `rules-{name}.json`; `gmail rules add/list/remove/apply`
  (apply is gated `organize` + per-action capability checks, supports `--dry-run`/`--rule`/`--limit`,
  idempotent) and `gmail rules export-xml` (importable Gmail filter XML). Rules cannot permanently
  delete.
- New environment variable `GMAIL_RULES` for the rules-file path.

### Changed
- Previously-ungated commands now carry capability tags (e.g. `mark` → `organize`). Unrestricted and
  legacy single-account profiles hold all buckets, so behavior is unchanged with **zero migration**.

### Changed (breaking)
- **Attachments are now confined to `attachRoot`** (default: the current working directory). A path
  that resolves outside it — lexically, via a symlink, or via an `attachRoot` that itself resolves to
  the filesystem root — is refused (exit `2`). If a workflow attaches files from outside the CLI's
  working directory, point it at the right root: `gmail config set attachRoot <dir>`.
- **`maxRecipients` is now enforced**, default `10`, and must be an integer ≥ 1. A `send`/`reply`/
  `forward`/`draft send` whose combined `to`+`cc`+`bcc` exceeds it is refused outright (exit `2`).
  Raise it with `gmail config set maxRecipients <n>` if a workflow routinely addresses more.
- **`--dry-run` is no longer unconditionally exit `0`.** It now fails exactly like a real send on the
  recipient cap (exit `2`) and on a locked-boundary bypass attempt (exit `3`); it still never sends or
  logs anything.
- **Fully-qualified `profiles.<name>.<key>` config keys now require that profile to exist** — a typo
  or unknown profile fails with exit `2` instead of silently double-nesting a broken shape under the
  active profile. `locked` and `defaultProfile` are always global (top-level) keys; a fully-qualified
  `profiles.<name>.locked` / `profiles.<name>.defaultProfile` is rejected.
- **New exit-code meaning:** exit `3` now covers both an allowlist-blocked recipient *and* a
  locked/sealed boundary refusal (previously allowlist-only); exit `4` (capability denied) is a
  deliberate extension past the shared `0`–`3` family. See the README's exit-code table.

### Fixed
- **`gmail archive` (and any rule with `--archive`) was a silent no-op.** Gmail hides the
  currently-selected mailbox's own label, so removing `\Inbox` while INBOX was selected always
  succeeded and archived nothing. Now archives via `MOVE` to `[Gmail]/All Mail` — the documented Gmail
  archive idiom — and verifies the server actually moved the requested UID(s), throwing instead of
  reporting success on a partial or empty move.
- **`gmail move`/`gmail trash` (and the rule `move:`/`trash` actions) reported success without
  checking the server.** They now verify the `MOVE` result the same way `archive` does. A rule with
  both `archive` and `trash` previously reported the message "trashed" while it actually sat in All
  Mail (archive had already moved it out of INBOX, so the trash matched nothing); that trash action
  now lands in the rule's errors instead.
- **Removing a label from inside that label's own mailbox was a silent no-op** (same Gmail trap as
  archive): `gmail mark --unstar` in `[Gmail]/Starred`, `--unimportant` in `[Gmail]/Important`,
  `gmail label remove <uid> <L> --mailbox <L>` (matched case-insensitively, and `\Inbox` from INBOX),
  and a rule `unlabel:<L>` whose mailbox is `<L>` all
  reported success and changed nothing. These now `MOVE` the message to `[Gmail]/All Mail` (dropping
  exactly that label, keeping the others) with the same verification as `archive`.
- **IMAP connections could hang indefinitely.** `doctor`, `draft send`, and every `read`/`label`/
  `mark`/`organize` command now route through one connect helper that races each attempt against a
  connect/greeting/socket deadline and retries once on a stalled connection before failing, instead of
  awaiting forever.
- **`draft create --to/--cc/--bcc <alias>` silently dropped the recipient.** Aliases are now expanded
  the same way `send`/`reply`/`forward` expand them (without enforcing the allowlist — drafts never
  transmit); a token that is neither a known alias nor an email address now fails with exit `2` naming
  it, instead of saving a recipient-less draft.
- **`gmail config set/get/unset` double-prefixed profile-qualified keys.** `profiles.<name>.<key>` is
  now honored as an absolute path instead of silently nesting under the active profile and never
  taking effect.
- **Per-profile `imap.*` overrides (host/port/timeouts) were silently dropped.** `resolveProfile()`
  now returns `imap`, so the documented per-profile overrides actually reach `createImapClient`.

### Security
- **Attachment confinement.** Attachments are resolved against a configurable `attachRoot` (default:
  cwd); a path that escapes it — lexically, via a symlink (including a symlink *inside* the root whose
  real target points outside), or via an `attachRoot` that resolves to the filesystem root — is
  refused (exit `2`). Attachment bytes are read in-process rather than handed to nodemailer by path.
- **No implicit file/URL access in the mail composer.** `disableFileAccess`/`disableUrlAccess` are
  forced on both the SMTP transport and the standalone MIME composer used for `draft create`/`reply
  --draft`, closing off `{ path: ... }`/`{ href: ... }` attachment content that could otherwise read
  arbitrary local files or fetch arbitrary URLs at send time.
- **Sealed/locked boundary mode.** `GMAIL_CLI_LOCKED=1` (or `gmail config set locked true`) refuses
  every CLI-reachable action that could widen or disable the boundary itself — allowlist edits,
  boundary config keys, `gmail login`, profile add/remove/caps changes, and any send that tries to
  bypass enforcement — with exit `3`. Fixed a gap where `config set locked true` under an active
  profile wrote `profiles.<name>.locked`, which the lock check never read. See SECURITY.md's "Locked
  boundary mode" section for the explicit limit: it governs only changes made through the CLI itself.
- **Per-profile capability gate applies identically on the CLI and the MCP server.** MCP tool calls
  previously invoked command functions directly, skipping the capability check entirely; both surfaces
  now share one `enforceCapability` choke point.
- **Recipient fan-out cap.** `maxRecipients` (default `10`) caps combined `to`+`cc`+`bcc` for a single
  transmission across `send`/`reply`/`forward`/`draft send`. Validated as an integer ≥ 1 — a
  non-numeric or out-of-range value (including a hand-edited config file) fails closed with a loud
  error instead of silently coercing to "no cap".
- **Header injection guard.** `--from-name` and `--reply-to` reject an embedded CR/LF.
- **File permissions.** `credentials.json`, `config.json`, `allowlist*.json`, `rules-*.json`, and the
  send log are written `chmod 600` (owner read/write only) and **re-tightened to 0600 on every
  write**, including a file that predates this hardening and was left at a looser mode by an older
  version of the tool.
- **Dependency upgrades**, clearing all `npm audit` findings at every severity: `nodemailer` 8→10.0.11,
  `imapflow` 1.x→2.1.0, `mailparser`→3.9.29, `@modelcontextprotocol/sdk`→1.30.1. No CLI-facing API
  changes apply to this codebase's usage of either major (see git history for the compatibility
  review); Node ≥20 remains required.
- **CI audit gates.** `npm audit --audit-level=high` now fails the lint/PR build; the tag-triggered
  publish workflow runs a stricter gate on production dependencies
  (`npm audit --omit=dev --audit-level=moderate`) immediately before `npm publish`, so a vulnerable dependency can no longer ship silently through either path.

[1.0.2]: https://github.com/AJMarquez99/gmail-cli/releases/tag/v1.0.2
[1.0.1]: https://github.com/AJMarquez99/gmail-cli/releases/tag/v1.0.1
[1.0.0]: https://github.com/AJMarquez99/gmail-cli/releases/tag/v1.0.0
