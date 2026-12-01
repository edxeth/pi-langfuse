# pi-langfuse

[Langfuse](https://langfuse.com) tracing for [Pi Coding Agent](https://github.com/mariozechner/pi-coding-agent). Every prompt, turn, model response, and tool call becomes a trace with token usage and cost. The extension redacts secrets and common personal data before anything leaves your machine.

![Traces in Langfuse UI](./docs/screenshot-trace.png)
![Export pipeline output](./docs/screenshot-export.png)

## What you get

- **Traces.** One trace per prompt, with a span per turn, the model response, and each tool call nested under it.
- **Usage and cost.** Model, provider, and token counts on every response. Cost appears when pricing is configured for the model.
- **Sessions.** Prompts from one Pi session are grouped into one Langfuse session.
- **One-command setup.** `/langfuse-init` creates a local Langfuse with Docker Compose, or points Pi at Langfuse Cloud.
- **Redaction.** On by default for everything the extension sends or writes.
- **Raw traces and exports.** Optional redacted JSONL files for audits and training data.

## Install

```bash
pi install git:github.com/edxeth/pi-langfuse
```

Requires Pi 0.87.1 or newer and Node.js 22 or newer. No build step is needed. Upgrading from 1.x? Read [Migration to 2.0](./docs/migration.md) first.

## Quick start

### Local Langfuse (recommended)

You need Docker. Inside Pi, run:

```text
/langfuse-init --yes --local
```

This writes a private Docker Compose stack with generated secrets to `$PI_CODING_AGENT_DIR/langfuse/` and starts it. Init refuses to run in a non-empty directory.

```text
URL:      http://localhost:3100/auth/sign-in
Email:    local@example.test
Password: generated, shown once in the init output
```

Save the password when it appears, or pass your own with `--password`.

From then on Pi traces every prompt. If the local stack is down, the extension runs `docker compose up -d` for you. Set `PI_LANGFUSE_AUTOSTART=0` to turn that off. Runs without a saved session (`--no-session`) are not traced by default.

More in [Self-hosting](./docs/self-hosting.md).

### Langfuse Cloud or an existing instance

```text
/langfuse-init --yes --remote \
  --host https://cloud.langfuse.com \
  --public-key pk-lf-... \
  --secret-key sk-lf-...
```

This writes only `$PI_CODING_AGENT_DIR/langfuse/pi-langfuse.json`. It creates no Docker files.

## Configuration

Settings come from these places, first match wins:

1. The `/extensions:settings` panel, if that optional extension is installed
2. `pi-langfuse.json` (path override: `PI_LANGFUSE_CONFIG`)
3. `LANGFUSE_*` and `PI_LANGFUSE_*` environment variables
4. Built-in defaults

An edit to `pi-langfuse.json` applies from the next prompt.

The settings most people touch:

| Setting | Env var | Default |
| :--- | :--- | :--- |
| Public key | `LANGFUSE_PUBLIC_KEY` | none |
| Secret key | `LANGFUSE_SECRET_KEY` | none |
| Base URL | `LANGFUSE_BASE_URL` | `https://cloud.langfuse.com` |
| User ID | `PI_LANGFUSE_USER_ID` | `$USER` |
| Environment tag | `PI_LANGFUSE_ENV` | none |
| Capture policy | `PI_LANGFUSE_CAPTURE_POLICY` | `full-debug` |
| Redaction | `PI_LANGFUSE_REDACTION` | `true` |
| Identity mode | `PI_LANGFUSE_IDENTITY` | `raw` |
| Raw traces | `PI_LANGFUSE_RAW_TRACE` | `false` |

For the local stack, use `http://127.0.0.1:3100` as the base URL. The stack listens on IPv4 only, and `localhost` often resolves to IPv6 first, which adds about 250 ms to every new connection.

Every setting is listed in [Configuration](./docs/configuration.md).

## Commands

Run these inside Pi.

| Command | What it does |
| :--- | :--- |
| `/langfuse-init` | Set up local or remote Langfuse. |
| `/langfuse:toggle [on\|off]` | Turn tracing on or off. |
| `/langfuse-status` | Show the active config and the last error. Never prints the secret key. |
| `/langfuse-test` | Check the connection and send a test trace. |
| `/langfuse-score <good\|bad> [comment]` | Rate this session's last finished trace. |
| `/langfuse-privacy [policy]` | Show or change what gets captured. |
| `/langfuse:export` | Write a redacted local copy of sessions and raw traces. |

Flags and exact behavior are in [Commands](./docs/commands.md).

## How it works

Pi writes its own session file. The extension redacts its copy of each event, then sends it to Langfuse and, if enabled, appends it to a raw trace file.

```text
                              YOU TYPE A PROMPT
                               pi "..."
                                      |
                   +------------------+------------------+
                   |                                     |
                   v                                     v
    +---------------------------+         +---------------------------+
    |   Pi session JSONL        |         |   pi-langfuse extension    |
    |   (Pi core writes this)   |         |                           |
    |                           |         |   sanitize() runs BEFORE  |
    |   Unredacted originals.  |         |   every write boundary    |
    |   pi-langfuse never       |         |                           |
    |   touches these.          |         |   Redacts: secrets, keys, |
    |                           |         |   tokens, PII, credentials|
    |   ~/.pi/agent/            |         |   blobs, assignments.     |
    |     sessions/             |         |                           |
    +---------------------------+         +------+------------+-------+
                                                 |            |
                                     +-----------+            +----------+
                                     v                                   v
                      +-------------------------+           +------------------+
                      |   Raw trace JSONL       |           |   Langfuse       |
                      |   (if enabled)          |           |   server         |
                      |                         |           |                  |
                      |   Append-only companion |           |   Local:         |
                      |   Redacted on write.   |           |   localhost:3100 |
                      |                         |           |   Cloud:         |
                      |   langfuse/raw-traces/  |           |   cloud.langfuse |
                      +-------------------------+           |                  |
                                                          |   Redacted on   |
                                                          |   send.         |
                                                          +------------------+
```

Each prompt produces this tree in Langfuse:

```text
Trace "pi-agent"
└── Span "agent.prompt"
    └── Span "agent.turn"
        ├── Generation "llm-response"   tokens and cost
        └── Span "tool:<name>"          arguments and result
```

Each finished prompt also gets scores such as `turn_count`, `tool_call_count`, and `tool_success_rate`. They count what happened. They do not say whether the task succeeded. For your own verdict, use `/langfuse-score`. See [Prompt scores](./docs/scores.md).

Internals are in [Architecture](./docs/architecture.md).

## Raw traces

Langfuse is built for looking at traces, not for archiving them. Its UI can truncate fields. Raw traces are an optional append-only JSONL file per session, redacted on write, meant for audits and training data. Enable them in `pi-langfuse.json`:

```json
{
  "rawTraceEnabled": true
}
```

Files land in `$PI_CODING_AGENT_DIR/langfuse/raw-traces/`, in the same folder layout as Pi's sessions. They keep writing when Langfuse is down or tracing is off. See [Raw traces](./docs/raw-traces.md) for record types and the full-request capture mode.

## Export

`/langfuse:export` copies your sessions and raw traces, redacts the copies, scans them for leftover secrets, and writes a report. Nothing is uploaded and the originals stay unchanged. For large archives, use the standalone CLI, which does not block Pi:

```bash
pi-langfuse-export \
  --sessions-dir ~/.pi/agent/sessions \
  --raw-dir ~/.pi/agent/langfuse/raw-traces \
  --out ~/export \
  --require-trufflehog
```

From a Git checkout, build the CLI first with `npm install && npm run build`.

`--format openai-chat|anthropic-messages|sharegpt` also writes training records for review. A clean scan is not permission to train on the data. See [Export pipeline](./docs/export.md).

## Privacy

- **Local stays local.** The local stack binds to `127.0.0.1` only, with Langfuse's own telemetry disabled. This does not change where your LLM provider sends prompts.
- **Redaction is on by default.** It covers configured keys, secret-looking environment values, private keys, bearer and provider tokens, JWTs, `.env` assignments, credentials in URLs, emails, phone numbers, card numbers, and large encoded blobs. Add your own literals with `PI_LANGFUSE_REDACTION_SECRETS`. `PI_LANGFUSE_UNREDACTED=1` turns redaction off for local debugging. Exports always redact.
- **Capture less.** `/langfuse-privacy` switches between `metadata-only`, `prompts-only`, `conversations`, and `full-debug`.
- **Hide your identity.** `PI_LANGFUSE_IDENTITY=pseudonymous` hashes your user ID and repository names with a private salt and rewrites your home directory to `~`. Set `identityKeepRepo` to `true` to keep repository names readable. This is pseudonymization, not anonymization: folder names, branch names, code, and prompts can still identify you.
- **Old data is not rewritten.** Sessions and traces from before you installed the extension stay as they were. If secrets already reached Langfuse, delete those traces and rotate the credentials.

No scanner catches everything, and redaction does not remove ordinary business content. Treat traces as private and review exports before you share them. Details are in [Privacy and capture](./docs/privacy.md).

## Troubleshooting

Start with `/langfuse-status`, then `/langfuse-test`.

- **No traces?** Check that status says `ON`, the keys belong to the same project, and `http://127.0.0.1:3100/api/public/health` answers.
- **Docker did not start?** Run `docker compose up -d` in `$PI_CODING_AGENT_DIR/langfuse/`.
- **Lost the login?** Read `LANGFUSE_INIT_USER_EMAIL` and `LANGFUSE_INIT_USER_PASSWORD` in the generated `.env`.
- **Cost is zero?** Pricing is not configured for that model. Tokens are still counted.
- **Payloads too large in the Langfuse UI?** Pick a smaller capture policy or set payload budgets.
- **No raw trace file?** Check `rawTraceEnabled`, and that the run is not `--no-session`.

Every warning is also written to `$PI_CODING_AGENT_DIR/langfuse/diagnostics.jsonl`. More in [Troubleshooting](./docs/troubleshooting.md).

## Acknowledgments

Heavily refactored fork of [hdkiller/pi-langfuse](https://github.com/hdkiller/pi-langfuse).

## License

MIT
