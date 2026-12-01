# Commands

Seven slash commands drive setup, runtime control, diagnostics, feedback, and exports. Run them inside the Pi TUI.

| Command | Description |
| :--- | :--- |
| `/langfuse-init` | Initialize local self-hosted or remote Langfuse. |
| `/langfuse:toggle` | Enable or disable tracing. |
| `/langfuse-status` | Print safe configuration and runtime status. |
| `/langfuse-test` | Check connectivity and send an isolated test trace. |
| `/langfuse-score` | Rate this session's last finalized trace as good or bad. |
| `/langfuse-privacy` | Show or persist the capture policy. |
| `/langfuse:export` | Create a local redacted export of sessions and raw traces. |

## /langfuse-init

Configures Langfuse for Pi without overwriting existing files. Local mode creates a self-hosted Docker Compose stack with generated secrets. Remote mode points Pi at Langfuse Cloud or an existing instance.

```text
/langfuse-init --yes --local
/langfuse-init --yes --local --no-start
/langfuse-init --yes --remote \
  --host https://cloud.langfuse.com \
  --public-key pk-lf-... \
  --secret-key sk-lf-...
/langfuse-init --dir ~/.pi/agent/langfuse
```

Flags:

| Flag | Effect |
| :--- | :--- |
| `--mode local\|remote` | Setup type. `--local`, `--remote`, and `--cloud` select the same modes. |
| `--dir <path>` | Target directory. Default `$PI_CODING_AGENT_DIR/langfuse`. |
| `--host <url>` | Langfuse API host. Local mode requires an `http://` URL on `localhost` or `127.0.0.1` (IPv4 loopback; `[::1]` is refused because the stack publishes `127.0.0.1` only); the published web port comes from the URL (default `3100`). Remote mode accepts any Langfuse URL. |
| `--email`, `--name`, `--password` | Local Langfuse login. A unique password is generated when `--password` is omitted. |
| `--public-key`, `--secret-key` | Remote project keys. Also read from `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY`. |
| `--yes`, `-y` | Skip interactive prompts. |
| `--no-start` | Write files without running Docker Compose. |

Local mode writes `docker-compose.yml`, `.env`, and `pi-langfuse.json`. Remote mode writes only `pi-langfuse.json`. Init refuses a non-empty directory.

With `--dir <path>`, files land outside the default search path. Set `PI_LANGFUSE_CONFIG=<path>/pi-langfuse.json` before starting `pi` so the extension discovers the configuration; local mode also pins `localAutostartDir` in the generated file.

## /langfuse:toggle

```text
/langfuse:toggle [on|off]
```

With no argument, flips the current tracing state. `on` forces tracing on, `off` forces it off. The change persists to settings, refreshes the active config, updates the status line, and notifies with the resolved host or `disabled`.

## /langfuse-status

```text
/langfuse-status
```

Prints safe runtime and config status: the ON/OFF label, resolved config source (`settings panel`, `pi-langfuse.json`, `environment`, or `defaults`), host, masked public key, capture policy, active-run state, config path, runtime mode (`disabled`, `v5-otel`, or `unconfigured`), the last runtime error, and the path of the diagnostics log. The public key is masked; the secret key is never printed.

Every diagnostic the extension raises is appended, sanitized, to `$PI_CODING_AGENT_DIR/langfuse/diagnostics.jsonl` (owner-only, capped at 1 MB with one previous file kept as `diagnostics.jsonl.1`). Pi shows each distinct cause at most once every 15 minutes; repeats only reach the log.

## /langfuse-test

```text
/langfuse-test
```

Requires configured keys. The command makes an authenticated request to `<host>/api/public/projects` and then sends an isolated test trace under a bounded timeout. It reports pass or fail without flushing or closing an active session runtime. Errors are redacted before they reach the notification.

## /langfuse-score

```text
/langfuse-score <good|bad> [comment]
```

Writes a `user_feedback` BOOLEAN score (`good` = 1, `bad` = 0) on the last trace this session finalized. Any other first word prints usage and writes nothing.

- **Target.** Only the invoking session's last finalized trace qualifies. A prompt that is still running is never scored; while one runs, the command targets the previous finalized trace. The command rejects the request when the session has not finalized a trace.
- **Destination.** The trace keeps the Langfuse host and public key it was created for. After a configuration change that points elsewhere, the command rejects the request instead of writing to another project. It accepts the request again once the original destination is configured.
- **Comment.** The comment is optional. A comment over 4000 characters is rejected with its length (never echoed) and nothing is saved. Otherwise the original text is redacted first (always, whatever the redaction setting, with the full configuration), then flattened to one line and cut to 500 characters. Redacting first keeps secrets that contain whitespace or span lines matchable, and a cut never leaves a secret fragment.
- **Delivery.** Success means the scores endpoint accepted the score. A rejected or failed delivery shows an error notification and a runtime diagnostic; the command never reports enqueueing as success. Repeating the command adds another score.

## /langfuse-privacy

```text
/langfuse-privacy [policy]
```

With no argument or `show`, prints the capture policy, the identity mode, per-field capture overrides, and payload budgets. With one of `metadata-only`, `prompts-only`, `conversations`, or `full-debug`, it persists the policy to settings and refreshes the active config. Any other input prints usage.

## /langfuse:export

```text
/langfuse:export [--out <dir>] [--sessions-dir <dir>] [--raw-dir <dir>]
                 [--sessions-only] [--raw-only] [--no-trufflehog] [--require-trufflehog]
                 [--format openai-chat|anthropic-messages|sharegpt]
                 [--license <text>] [--consent unknown|granted|denied]
```

Creates a local redacted copy of Pi sessions and raw traces. The command blocks the TUI during processing. Redaction is always on for exports, and original files are never modified. For the full pipeline, output files, and the recommended standalone CLI for bulk runs, see [Export pipeline](./export.md).
