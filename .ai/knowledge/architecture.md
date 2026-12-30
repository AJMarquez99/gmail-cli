# Architecture

How `gmail-cli` is put together and why. Durable truth — see [[conventions]] for the rules that
fall out of it.

## One sentence

A Commander-based CLI that **sends** over Gmail SMTP (Nodemailer) and **reads** over Gmail IMAP
(`imapflow` + `mailparser`), using a single Gmail **App Password** for both, with every side effect
injected through one dependency object so the whole surface is testable without a live network.

## The dependency-injection spine

Everything that touches the outside world — filesystem, env, SMTP, IMAP, stdin/stdout prompts,
clock — is funneled through a single object, `defaultDeps`, defined in `src/deps.js`. Command
handlers never import `fs`/`nodemailer`/`imapflow` directly; they receive `deps` and call
`deps.readFile(...)`, `deps.createTransport(creds)`, `deps.now()`, etc.

- **Production:** `buildProgram(deps = defaultDeps)` in `src/cli.js` wires the real implementations.
- **Tests:** pass a hand-built fake `deps` with `vi.fn()` stubs — no real SMTP/IMAP/FS in CI. This
  is why there are 781 tests across 50 files (`npm run test:run`) and zero network calls.

If you add a new kind of side effect, add it to `defaultDeps` rather than importing it inline.

## Command flow

```
bin/gmail.js → src/cli.js buildProgram() → Commander parses argv
   → handle(fn, {table, args, preprocess}, deps) wrapper
      → runXxx(opts, deps)  ← the actual command, in src/commands/
```

`handle()` (in `src/cli.js`) is the single choke point wrapping every command. It:

1. Maps Commander's positional args onto `opts` using the `args` name list (so handlers only read
   `opts`, never positional argument order).
2. Propagates the global `--profile` and `--format` options down from the root command into `opts`.
3. Runs an optional `preprocess(opts)` hook (e.g. reading piped stdin for `send --body`).
4. Calls `fn(opts, deps)`, then renders the result: `--format table` → the command's `table(result)`
   renderer (from `src/lib/format.js`); otherwise `printJson(result)`. **JSON is the default output.**
5. Catches errors: prints `err.message` to stderr and sets `process.exitCode` from the error's
   `exitCode` (see the error model below).

Because rendering and error handling live in `handle()`, command functions just return plain data
objects — they don't print or set exit codes themselves.

## Module map (`src/`)

| File | Responsibility |
|---|---|
| `cli.js` | Commander program, the `handle()` wrapper, global flags |
| `deps.js` | `defaultDeps` — the DI object; the only place real IO is constructed |
| `profile.js` | `resolveProfile()` — the multi-account resolution ladder |
| `auth/credentials.js` | Resolve the App Password (env → file, per profile) |
| `allowlist.js` | Load allowlist + `makeAllowChecker()` (fail-closed recipient gate) |
| `config.js` | Load/merge non-secret `config.json` |
| `transport.js` | `createGmailTransport()` — Nodemailer Gmail SMTP |
| `imap.js` | `createImapClient()` (connection factory) + `openImapClient()` (the single connect choke point, see below) |
| `reader.js` | IMAP **read-only** ops over an already-connected client (`listMessages`/`searchMessages`/`showMessage`/`getThread`/`listLabels`/`countMessages`) |
| `writer.js` | All IMAP **write** ops (`addLabel`/`removeLabel`/`archiveMessage`/`markMessage`/`starMessage`/`importantMessage`/`moveMessage`/`trashMessage`/`deleteMessage`, draft append/fetch) |
| `compose.js` | `buildAttachments`/message assembly — attachment path confinement (see below) |
| `transmit.js` | `resolveRecipients()` — alias expansion + allowlist enforcement + `maxRecipients` cap, shared by send/reply/forward |
| `lock.js` | `isBoundaryLocked()` — the locked-boundary switch (see below) |
| `capabilities.js` | `COMMAND_CAPABILITY` map + `enforceCapability()` — per-profile capability gate (see below) |
| `rules/engine.js` | `applyRules()` — runs parsed rules over a connected client |
| `rules/actions.js` | Parse/execute one rule action (`label`/`unlabel`/`archive`/`mark-read`/`star`/`important`/`move`/`trash`) against `writer.js` |
| `rules/storage.js` | Load/save `rules.json` |
| `rules/xml.js` | Export rules as Gmail filter XML |
| `lib/jsonfile.js` | `readJson` — the single JSON-parse choke point (throws `MalformedConfigError`) + write/path helpers |
| `lib/permissions.js` | `tightenMode()` — re-chmod a config/allowlist/rules/send-log file to `0600` after every write (self-heals files left at looser modes by older versions) |
| `lib/sendlog.js` | Append/read the metadata-only send log (JSONL) |
| `lib/normalize.js` | Normalize a parsed message into the CLI's shape |
| `lib/signatures.js` | `selectSignature()` — pick the signature: `--signature` → `defaultSignature` → plain `signature`; unknown names throw |
| `lib/signature-images.js` | `loadSignatureImages()` — load the images an HTML signature uses as inline CID parts (see below) |
| `lib/markdown.js` | Markdown → inline-styled HTML (for `send --markdown`) |
| `lib/templates.js` | HTML email styling helpers |
| `lib/errors.js` | Error classes + exit-code map |
| `lib/format.js` | All `format*` table renderers |
| `commands/*` | One file per command group (send/doctor/log/init/login/allow/config/profile/read/label/mark/draft/reply/organize/rules/signature/whoami) |
| `version.js` | `VERSION` — single source, read from `package.json` (used by CLI `--version` and the MCP server) |
| `mcp/tools.js` | SDK-agnostic `TOOLS` table (name/description/inputSchema/command/mapArgs) |
| `mcp/server.js` | MCP SDK binding: `buildMcpServer`/`makeToolHandler`/`startMcpServer` |

## MCP layer

A second front-end (`bin/gmail-mcp.js`) over the **same** `run*(opts, deps)` command modules,
exposed as a stdio Model Context Protocol server, mirroring discord-cli's pattern:

```
bin/gmail-mcp.js → mcp/server.js (SDK binding) → mcp/tools.js (SDK-agnostic TOOLS) → commands/* (same as CLI)
```

- `mcp/tools.js` — a plain `TOOLS` array; each entry has `name`, `description`, `inputSchema` (zod raw
  shape), `command` (a `run*` fn), and `mapArgs` (snake_case MCP args → camelCase `opts`).
- `mcp/server.js` — `buildMcpServer(deps)` registers every tool; `makeToolHandler` calls
  `tool.command(tool.mapArgs(args), deps)` and wraps the result as MCP content, catching any
  `GmailError` into `{ isError: true }` (the server never crashes on a blocked/failed call).
- **Safety inheritance is the whole point:** tools delegate to the gated command fns with
  `defaultDeps`, so the fail-closed allowlist, dry-run, and send log all apply. The surface is the
  **operational verbs only** (send/read/label/mark/allow-list/log/doctor) — it deliberately omits
  every boundary-mutating or secret-writing command (no `login`/`init`/`allow add|remove`/`config *`),
  and `gmail_send` exposes no `no_allowlist`/`no_log` arg. See the umbrella `safety-spec.md` §5.8 and
  [[conventions]].

## SMTP send path

`transport.js` uses Nodemailer's `service: 'gmail'` (resolves `smtp.gmail.com:465`, TLS) and
authenticates with `{ user, pass: appPassword }`. The 16-char App Password is the SMTP password —
there is no OAuth. `send` assembles the message (subject/body/html/attachments/threading headers),
runs it through the allowlist checker, then sends — unless `--dry-run`, which assembles and previews
without sending or logging.

`transmit.js#resolveRecipients` also enforces **`maxRecipients`** (`profile.maxRecipients`, default
`10`): the combined `to`+`cc`+`bcc` count is checked up front, before allowlist resolution, and a
send exceeding it throws `TooManyRecipientsError` (exit `2`) rather than fanning out.

## Capabilities (per-profile scoping) & the MCP gate

`capabilities.js#COMMAND_CAPABILITY` maps each Commander command path (e.g. `'read list'`,
`'draft create'`) to a required capability bucket — `read`, `organize`, `draft`, `send`, `delete`
(`CAPS`/`BUCKETS`) — or a function of `opts` for flag-dependent commands (`reply` needs `draft` with
`--draft`, else `send`). A profile scopes itself with either `capabilities: [...]` (allowlist) or
`deny: [...]` (denylist) in its config — not both; absent either key, the profile is unrestricted.
**A command path with no entry in `COMMAND_CAPABILITY` is always-allowed** — the coverage-guard test
(`test/capability-gate.test.js`) fails if a registered CLI command is missing from the map, so this
never silently happens by omission, but it does mean a new command must be added deliberately (see
[[adding-a-command]]).

`enforceCapability(commandPath, opts, deps)` is the single choke point: it resolves the required
bucket and throws `CapabilityDeniedError` (exit `4`) if the active profile lacks it. It's called from
both `src/cli.js`'s `handle()` wrapper (via each command's `capabilityPath`) and
`mcp/server.js#makeToolHandler` (via each MCP tool's `capabilityPath` in `mcp/tools.js`) — so a
profile scoped down to `read` cannot `send` through either front end. Exit `4` is a deliberate
extension past the shared `0`–`3` exit family (see the error/exit-code table below).

## IMAP read path & connection lifecycle

Reads use `imapflow`; raw messages are parsed by `mailparser` (`deps.parseMessage`) and shaped by
`lib/normalize.js`. The connection lifecycle is centralized in **`withClient(opts, deps, fn)`** in
`src/commands/read.js`:

```
resolve profile → resolve creds → createImapClient → connect()
   → try { fn(client) } finally { client.logout() }   ← always logs out, even on throw
```

`withClient` is exported and **reused by `draft`, `label`, `mark`, `organize`, `reply`, and
`rules`** (in addition to `read` itself), so every IMAP operation shares the same connect/teardown
discipline. Read content is **never** written to the send log; HTML bodies are held in memory only.

**`openImapClient(deps, creds, imapOpts)` (`src/imap.js`) is the single connect choke point** — every
call site that opens an IMAP session (`withClient`, `doctor`, `draft send`) goes through it, not
`createImapClient(...).connect()` directly. It races each `connect()` attempt against a 30s hard
deadline (`deps.imapConnectTimeoutMs`, default 30000). Separately, imapflow's own client options come
from `IMAP_DEFAULTS` (15s connect / 10s greeting / 120s socket, overridable per profile via
`profile.imap`); an imapflow `CONNECT_TIMEOUT`/`GREETING_TIMEOUT` rejection is treated as a timeout too.
On a timeout it retries once on a fresh client after closing the stalled one, and throws `ImapTimeoutError` on final
failure. A stalled TLS handshake or greeting must never hang a command forever — if you add a new
IMAP-opening command, route it through `openImapClient`, not a bare `client.connect()`.

## Organize invariants

`archiveMessage` (`src/writer.js`) archives by **`MOVE` to `[Gmail]/All Mail`**, never by removing the
`\Inbox` label via `messageFlagsRemove`. Gmail omits the currently-selected mailbox's own label from
`X-GM-LABELS`, so removing `\Inbox` while INBOX is selected is a silent, successful no-op — the bug
this shipped with before the v1.0.0 hardening pass. The MOVE-based writers — `archiveMessage`,
`moveMessage`, and `trashMessage` — **verify the server's response** through one shared helper
(`moveVerified`): `false` → `GmailError` (exit 1); no/empty `uidMap` (nothing moved) →
`InvalidInputError` (exit 2) naming the verb, uid and mailbox; a `uidMap` smaller than the
de-duplicated requested UIDs → `GmailError` (partial move). So a rule with `archive` then `trash`
records the trash as an error instead of reporting it applied. The same trap covers **every label
removal from that label's own mailbox**: `removeLabel` with `label === mailbox`, and
`starMessage`/`importantMessage` with `on: false` while `[Gmail]/Starred` / `[Gmail]/Important` is
selected, all go through `dropLabel`, which does a `moveVerified` MOVE to All Mail (dropping exactly
that label) instead of a `-X-GM-LABELS` STORE. The system-label→mailbox map (`SYSTEM_LABEL_MAILBOX`:
`\Inbox`→`INBOX`, `\Starred`, `\Important`) sits beside `ALL_MAIL`/`TRASH`; any other label's mailbox
is its own name, and the match is case-insensitive (`work` vs `Work`, `inbox` vs `INBOX`). So
`label remove <uid> '\Inbox'` from INBOX is equivalent to `archive`. Because the message leaves the
rule's mailbox, later actions in the same rule no longer see it (a later `archive`/`move`/`trash` lands in the rule's errors; a later `label`/`star`/`important`/`mark:read` STORE is unverified and reports applied),
exactly as after `archive`/`move`/`trash`. Never STORE `-<label>`
while `<label>`'s mailbox is selected (a regression test in `test/writer.test.js` guards this). Adding
a label, and `\Seen` (a real IMAP flag), are unaffected. The flag/label writers (`addLabel`,
`removeLabel`, `markMessage`, `starMessage`, `importantMessage`) do **not** yet verify a server
result — imapflow's STORE gives no per-UID confirmation to check — so treat their success as
"command accepted", not "state confirmed". A new MOVE-style writer must go through `moveVerified`.

**Permanent delete goes through Trash.** By default, Gmail treats an expunge outside Trash as "drop this
mailbox's label": from INBOX it archives (the message stays in All Mail), and it has been seen to answer
OK while leaving a draft in place. `deleteMessage` therefore does a `moveVerified` MOVE to Trash, expunges
only the resulting uid there, and searches for that uid to confirm it is gone. `messageDelete` returning
`true` is not proof. `draft send` catches a failed cleanup (`draftDeleted: false` plus a warning), because
an error after the mail has gone out would invite a duplicate send.

## Attachment confinement

`buildAttachments` (`src/compose.js`) resolves every `--attach` path against a configured `attachRoot`
(default: cwd) and refuses anything that resolves outside it — lexically or after resolving symlinks
(`deps.realpath`) — including a symlink *inside* the root whose real target escapes it. An `attachRoot`
that itself resolves to the filesystem root (lexically or via a symlink) is refused outright, since
that would make the containment check vacuous. Attachment bytes are read in-process and handed to
`nodemailer`/the standalone `MailComposer` as buffers — `disableFileAccess`/`disableUrlAccess` are
forced on both, so a crafted message object can never make the composer itself read a file or fetch a
URL by path/href.

## Signature images

`buildMessage` embeds the images that `signature.html` refers to as `cid:<name>`, looked up in
`signature.images` (`lib/signature-images.js`). Every compose path shares `buildMessage`, so send, draft,
reply and forward need no code of their own, and `draft send` transmits the stored raw message as is.
Images are a name→path map rather than a list so that `config set` can write them. They bypass
`attachRoot`, which is why they are type-checked by contents and `signature.images` is a boundary key
(`isBoundaryKey` in `commands/config.js`). So is every other key under `signature` and `signatures`
except the `text` and `html` leaves. With no images
configured the signature HTML is never inspected, so older `cid:` or remote-URL signatures are untouched.

## Locked boundary mode

`isBoundaryLocked` (`src/lock.js`) is a single global (top-level `config.locked`, never
`profiles.<name>.locked`) switch checked before any CLI-reachable action that could widen the
boundary: allowlist edits, boundary-related config keys (`BOUNDARY_KEYS` in `src/commands/config.js`:
`allowlist.*`, `allowlistPath`, `credentialsPath`, `attachRoot`, `maxRecipients`, `capabilities`, `deny`,
`profiles`, `locked` itself, plus `signature.images` — matched on the bare subkey so a fully-qualified
`profiles.<name>.<key>` can't sneak past it), `login`, profile add/remove/caps changes, and any send
that tries to disable enforcement. It governs only changes made **through the CLI** — see SECURITY.md
for the explicit limit (an agent that controls the process's environment variables or the config
directory can defeat it). `defaultProfile` is deliberately **not** a boundary key: it stays a global
(top-level-only) key, but switching among existing profiles is allowed while locked, same as
`profile use` / `--profile`.

## Multi-account profiles

`profile.js#resolveProfile` selects an account by a fixed ladder (flag → env → `config.defaultProfile`
→ sole profile → legacy single-account → error if ambiguous). Each profile owns suffixed files
(`credentials-<name>.json`, `allowlist-<name>.json`, `sent-<name>.jsonl`) and its own identity block.
**Legacy single-account behavior (no `profiles` key) is byte-identical to the pre-profiles CLI**,
including the `GMAIL_*` env vars — this backward-compat guarantee is load-bearing; don't break it.

## Error & exit-code model

`lib/errors.js` defines `GmailError` (base, carries `exitCode`) and subclasses, mapped to exit codes:

| Code | Meaning | Class |
|---|---|---|
| `0` | success | — |
| `1` | generic / SMTP / network failure | `GmailError` (default), `ImapTimeoutError` |
| `2` | user-fixable config / bad input | `InvalidInputError`, `MissingCredentialsError`, `MalformedConfigError`, `TooManyRecipientsError` |
| `3` | blocked by the boundary — recipient not on the allowlist, or a sealed/locked boundary refusing a bypass/edit | `RecipientNotAllowedError`, `BoundaryLockedError` |
| `4` | capability denied — command's bucket not granted to the profile (a deliberate, documented extension past the shared `0-3` family) | `CapabilityDeniedError` |

`handle()` maps any non-`GmailError` throw to exit `1`. Throw the specific subclass so the exit code
is correct — see [[conventions]]. **Unparseable config files** (`config.json`, `allowlist.json`,
`credentials.json`) throw `MalformedConfigError` (exit 2) via the single `lib/jsonfile.js#readJson`
parse choke point — never a raw `SyntaxError` at exit 1. `InvalidInputError` is reserved for bad
flags/args; `MalformedConfigError` for a bad *file*.

## Tests & CI

`vitest`; run with `npm run test:run` (NOT the watch-mode `npm test`). Message normalization is
tested against `test/fixtures/sample.eml`. CI (`.github/workflows/ci.yml`) runs `npm ci` +
`npm run test:run` on every push and PR. See [[releasing]] for the publish workflow.
