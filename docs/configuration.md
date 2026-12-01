# Configuration

Configuration precedence:

1. `/extensions:settings` if the optional settings extension is installed
2. `pi-langfuse.json` (default `$PI_CODING_AGENT_DIR/langfuse/pi-langfuse.json`; override the path with `PI_LANGFUSE_CONFIG`)
3. `LANGFUSE_*` and `PI_LANGFUSE_*` environment variables
4. Built-in defaults

The extension does not load an extension-local `config.json`. Use `pi-langfuse.json`, the settings panel, or environment variables.

The extension reads `pi-langfuse.json` and the environment when a session starts and when each prompt starts, not on every event. An edit to the file applies from the next prompt. A change in the settings panel, `/langfuse:toggle`, or `/langfuse-privacy` applies at once.

## Settings

| Setting | Env Var | Default | Description |
| :--- | :--- | :--- | :--- |
| **Config File** | `PI_LANGFUSE_CONFIG` | `$PI_CODING_AGENT_DIR/langfuse/pi-langfuse.json` | Path of the `pi-langfuse.json` file the extension loads. |
| **Enabled** | - | `true` | Global toggle for tracing. |
| **Public Key** | `LANGFUSE_PUBLIC_KEY` | - | Langfuse project public key. |
| **Secret Key** | `LANGFUSE_SECRET_KEY` | - | Langfuse project secret key. |
| **Base URL** | `LANGFUSE_BASE_URL` / `LANGFUSE_HOST` | `https://cloud.langfuse.com` | API host. Use `http://127.0.0.1:3100` for the local stack: it listens on IPv4 only, and `localhost` often resolves to IPv6 first, which adds about 250 ms to every new connection. |
| **User ID** | `PI_LANGFUSE_USER_ID` | `$USER` | Associate traces with a specific user. |
| **Environment** | `PI_LANGFUSE_ENV` | - | Tag traces, e.g. `local`, `staging`, `production`. |
| **Release** | `PI_LANGFUSE_RELEASE` | - | Tag traces with a version or release ID. |
| **Local Autostart** | `PI_LANGFUSE_AUTOSTART` | `config dependent` | `0` disables Docker autostart, `1` forces it. |
| **Local Autostart Dir** | `PI_LANGFUSE_AUTOSTART_DIR` | `$PI_CODING_AGENT_DIR/langfuse` | Directory containing `docker-compose.yml`. |
| **Local Autostart Health Timeout** | `PI_LANGFUSE_AUTOSTART_TIMEOUT_MS` | `2000` | Config key `localAutostartTimeoutMs` (50 to 5000). How long the health check waits before autostart treats the stack as down. |
| **Capture Provider Payload** | `PI_LANGFUSE_CAPTURE_PROVIDER_PAYLOAD` | `false` | Optional provider payload capture inside Langfuse metadata. |
| **Secret Redaction** | `PI_LANGFUSE_REDACTION` / `PI_LANGFUSE_UNREDACTED=1` | `true` | Redact known secrets and common token/PII-shaped patterns before Langfuse/raw-trace writes. Settings/config values take precedence over env opt-outs. |
| **Additional Redaction Secrets** | `PI_LANGFUSE_REDACTION_SECRETS` | - | Comma-separated literal secrets to redact in addition to env/config secrets. |
| **Identity Mode** | `PI_LANGFUSE_IDENTITY` | `raw` | `raw` keeps usernames, home paths, and repository names as captured. `pseudonymous` hashes the user ID and repository identity with a private salt and rewrites the home directory to `~`. This is pseudonymization, not anonymization. See [Identity pseudonymization](./privacy.md#identity-pseudonymization). |
| **Keep Repository Identity** | `PI_LANGFUSE_IDENTITY_KEEP_REPO` | `false` | Config key `identityKeepRepo`. Only `true` keeps repository owner, name, remote path, root name, and project tags readable in `pseudonymous` mode. |
| **Raw Trace Export** | `PI_LANGFUSE_RAW_TRACE` | `false` | Redacted JSONL companion stream for training/distillation data. |
| **Raw Trace Directory** | `PI_LANGFUSE_RAW_TRACE_DIR` | `$PI_CODING_AGENT_DIR/langfuse/raw-traces` | Root directory for raw trace companion files. |
| **Raw Provider Request Mode** | `PI_LANGFUSE_RAW_PROVIDER_REQUEST` | `summary` | Controls `provider_request` raw records: `summary` stores bounded request shape, `full` stores the exact redacted request contents (required for `--format` training records), `off` skips the record. |
| **Capture Policy** | `PI_LANGFUSE_CAPTURE_POLICY` | `full-debug` | Select `metadata-only`, `prompts-only`, `conversations`, or `full-debug`. |
| **Capture Overrides** | `PI_LANGFUSE_CAPTURE_*` | `inherit` | Set field overrides to `on` or `off` for prompt, system prompt, provider input, assistant output, tool input, tool output, or metadata. |
| **Payload Budgets** | `PI_LANGFUSE_PAYLOAD_MAX_*` | `unlimited` | Bound strings, tool strings, depth, array items, object keys, or total nodes. Use `unlimited` for an explicit unlimited value. |
