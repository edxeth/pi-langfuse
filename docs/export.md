# Export pipeline

Use `/langfuse:export` inside Pi for small exports, or the standalone `pi-langfuse-export` CLI for bulk exports. Originals are never modified.

```text
+-----------+    +-----------+    +------------+    +----------+
| DISCOVER  |--->|  COPY &   |--->|    SCAN    |--->|   GATE   |
|           |    |  REDACT   |    |            |    |          |
| Walk      |    |           |    | Built-in   |    | approved |
| sessions/ |    | JSON      |    | residual   |    | if 0     |
| raw-      |    | parse     |    | checks +   |    | findings |
| traces/   |    | per line  |    | TruffleHog |    |          |
+-----------+    +-----------+    +------------+    +-----+----+
                                                          |
                                                          v
+--------------------------------------------------------------+
|  ~/export/                                                    |
|                                                               |
|  sessions/           redacted Pi session copies              |
|  raw-traces/         redacted raw trace copies               |
|  manifest.jsonl      one record per exported file             |
|  approved.jsonl      approved file records                    |
|  rejected.jsonl      rejected file records                    |
|  training-index.jsonl approved redacted derivatives           |
|  report.json         scanner findings + approved/rejected     |
|  REVIEW.md           human review summary                     |
|                                                               |
|  Nothing uploaded. Nothing sent. Purely local.                |
+--------------------------------------------------------------+
```

## Inside Pi

```text
/langfuse:export
```

Synchronous. convenient for small exports, but blocks the TUI during processing.

## Standalone CLI (recommended for bulk)

```bash
pi-langfuse-export \
  --sessions-dir ~/.pi/agent/sessions \
  --raw-dir ~/.pi/agent/langfuse/raw-traces \
  --out ~/export \
  --require-trufflehog
```

Streams progress to stderr, prints JSON summary to stdout. Speed depends on JSONL size, disk, and TruffleHog scan time. Large archives can take minutes.

Flags:

```text
--sessions-only           export sessions only
--raw-only                export raw traces only
--require-trufflehog      reject export if TruffleHog is unavailable
--no-trufflehog           skip external scan (local debug only)
--format <name>           also write training-index.<name>.jsonl review records
                          (requires the TruffleHog scan; refuses --no-trufflehog)
--license <text>          operator-declared license for review records
--consent <value>         operator-declared consent: unknown (default), granted, denied
```

## Export invariants

- Redaction is always on. `PI_LANGFUSE_UNREDACTED` and `redactionEnabled` only affect live telemetry, not exports.
- Absolute source paths are replaced with `[PATH_ROOT]`.
- Original files are never modified (read-only copy).
- TruffleHog runs detection-only (`--no-verification --no-update`): no candidate credential is sent to a vendor to check whether it is valid.

## Training review records (`--format`)

`--format openai-chat`, `anthropic-messages`, or `sharegpt` additionally writes `training-index.<format>.jsonl` next to the usual artifacts. These are **local review records, not certified provider-upload-ready datasets**. Nothing is uploaded, and no per-record permission system exists.

One record is one normally completed assistant generation: the full provider context observed in a raw `provider_request`, with the answer of the `assistant_output` that followed it appended. Tool calls and results earlier in that context stay in it. Records come only from raw traces that passed the built-in scan, and the generated records are scanned again. `--format` makes the external scan mandatory, as if `--require-trufflehog` were given: records are kept only if TruffleHog was available, exited with status 0 (a signal-killed or otherwise incomplete run counts as failure even with empty output), and reported no findings. Otherwise the export is `rejected` and the review file is empty. `--format` with `--no-trufflehog` is refused before anything is written. A passing scan is not permission to train. `--format` also cannot be combined with `--sessions-only`: Pi session files are not converted.

A value-taking option (`--out`, `--sessions-dir`, `--raw-dir`, `--format`, `--license`, `--consent`) followed directly by another recognized option is refused as missing its value and never swallows that option, so `--license --consent denied` cannot hide a denial. An explicit empty argument (`--license ""`) is a valid empty license.

A sample is accepted only if all of these hold, otherwise it is rejected with a reason code and counted in `report.json`, `REVIEW.md`, and the CLI output (`training.rejectionReasons`):

- The answer ended with `stopReason: "stop"`, has text, and has no tool calls. `aborted`, `error`, `length`, and tool-call endings are rejected, as are history turns that ended that way.
- The request is a `full` capture of a supported shape: Pi-native `context.messages`, Responses `input` (items or a string, plus top-level `instructions`), or Chat Completions / Anthropic `messages`. Google `contents`, images and other non-text blocks, custom tool calls, unknown roles, and mid-conversation system messages are rejected. The default `summary` mode, legacy records, and raw records without capture provenance cannot be converted.
- Capture was complete. Each `provider_request` and `assistant_output` raw record carries `captureProvenance`, measured where the record is shaped: a content field is listed under `verified` only if its emitted value equals the same field shaped with every capture field forced on and every payload limit lifted. Fields that the capture policy or a payload budget cut appear under `degraded` as `policy-omitted` or `budget-truncated`, and records with any such required field are rejected. Redaction, identity normalization, and the always-removed opaque reasoning payloads are not counted as degradation.
- No history item states an incomplete status. Responses messages, function calls, function outputs, and reasoning items may carry `status`; any explicit value other than `completed` (`in_progress`, `incomplete`, or anything else) rejects the sample. An absent or null status is accepted because the input schema allows it.
- The request is self-contained. If the provider payload referenced stored context (`previous_response_id` or `conversation`), the raw record carries `serverSideContext` (the field names only, never the ids) and the sample is rejected (`request-server-side-context`): the captured items are not the context the model saw. Nothing is looked up or reconstructed. The marker is written by the provider hook from the payload it observes, before any later adapter reduces a continuation request; it makes no claim about what a given adapter sends afterwards. Records written before this marker existed cannot show it.
- Tool calls and results pair exactly: unique non-empty ids, every call answered once by a matching result before the next turn, no orphan or duplicate results, parseable object arguments.
- The pairing of request and answer is unambiguous. Within one prompt (raw `agent_prompt_start` records split prompts, and `turnIndex` restarts for each), a request pairs only with the next request-or-answer record when it answers the same turn. A turn index that occurs on more than one request or answer in a prompt, such as a provider retry, rejects all records involved (`ambiguous-turn`) instead of guessing the order.

Format notes:

| Format | Shape | Not carried |
| --- | --- | --- |
| `openai-chat` | `{messages}`; assistant `tool_calls[].function.arguments` is a JSON string; tool messages use `tool_call_id` | tool definitions, reasoning, the tool error flag (listed in `omitted` when present) |
| `anthropic-messages` | `{system, messages}`; `tool_use.input` is an object; `tool_result` blocks sit in the user message right after their `tool_use`, `is_error` is kept | tool definitions, reasoning |
| `sharegpt` | `{system?, conversations}` with `human`/`gpt` turns only; the system prompt is a top-level `system` string, a private convention because ShareGPT has no system role or tool schema | everything with tool calls or results is rejected, never flattened to prose |

Tool arguments are normalized through JSON parse and stringify, so whitespace can differ from the source. Multiple text blocks join with a newline. Reasoning text and encrypted or signed reasoning state are never copied into answer text; each record lists what was left out in `omitted`.

Privacy for `--format` is fixed regardless of live capture settings: redaction on, identity pseudonymous with repository identity hashed. The identity salt must exist before anything is written, and it is created in the `PI_LANGFUSE_CONFIG` file if missing; an unreadable, malformed, or unwritable config stops the export. Derivative file and directory names, manifests, and index references are pseudonymized too (the encoded home directory becomes `~`); source files are never renamed. Pseudonymous is not anonymous: code, commits, relative paths, and business content can still identify people or repositories.

`--license <text>` / `exportLicense` (default empty) and `--consent unknown|granted|denied` / `exportConsent` (default `unknown`) are operator declarations that are copied into every record. They are never inferred from a scan, a license, or an approval, and nothing verifies them. A missing license or unknown consent produces a warning. `denied` refuses the export. Environment variables `PI_LANGFUSE_EXPORT_LICENSE` and `PI_LANGFUSE_EXPORT_CONSENT` set the same values. The config file value outranks the environment. A config declaration of the wrong JSON type (an array, object, number, boolean, or `null`) is never coerced: a `--format` export refuses with `invalid-export-option` naming the key, unless a flag replaces that declaration. Defaults (empty license, `unknown` consent) apply only to missing or blank values. Live telemetry and exports without `--format` ignore these keys.

Both are review records only. Neither the declarations nor a clean scan grant training rights.
