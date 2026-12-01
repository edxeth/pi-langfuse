# Prompt scores

Each prompt finalizes its scores once, when Pi reports the run settled (`agent_settled`), including runs that no `before_agent_start` announced. Scores describe observed events. They are not task success, proof that files changed, human participation, or user acceptance. Use `/langfuse-score` for an explicit judgment.

| Score | Type | Meaning |
| :--- | :--- | :--- |
| `tool_call_count`, `turn_count`, `total_tool_errors`, `tool_success_rate`, `session_had_errors` | numeric / boolean | Existing operational health signals. A run that Pi reports as aborted, or that ended on a failed assistant message, counts as incomplete. A failure that a later run of the same prompt recovered from does not. |
| `last_tool_is_error` | boolean | `isError` of the last tool result in the prompt, in Pi's finalized transcript order (the last turn that returned tool results), not the order in which parallel tools finished. Omitted when the prompt has no tool result. |
| `edit_write_call_count` | numeric | Distinct `edit` and `write` tool calls attempted, counted once per tool call id. Failed and blocked attempts count; the count does not show that any file changed. |
| `ask_user_wait_ms` | numeric | Time that [pi-ask](https://github.com/FasalZein/pi-ask) dialogs were open, as the union of the intervals between each flow's `pi-ask:started` and `pi-ask:completed` events (overlapping flows count once). Omitted unless every observed flow was measured. |

`ask_user_wait_ms` reads the pi-ask lifecycle events and keeps only flow id, tool call id, source, timestamps, and the cancellation flag and reason, never questions or answers. Setup and the rest of the `ask_user` tool span are not part of it, and a cancelled dialog still counts as open time. A dialog that a bridge answered through `pi-ask:submit` is still a dialog flow, so the value is not proof that a person was present. Total prompt latency (`durationMs`) is unchanged.

Flows are matched to a prompt by tool call id. A flow without one (such as `/answer`) belongs to no prompt. When the same tool call id is active in more than one session, the flow is attributed to none of them. The prompt metadata `askUserWait` (also `askUserWaitStatus` and `askUserWaitMs` on the trace) reports the outcome, and the `tool:<name>` span metadata `askUserWait` lists the flows of that tool:

- Absent: no pi-ask flow was observed. This is missing instrumentation, not a measured zero.
- `measured`: every flow has a start and an end; `waitMs` can be 0.
- `incomplete`: a flow lacks its start or end event, has no valid timestamp for one of them (absent or non-finite; receipt time is never substituted), or ends before it starts. No score is written.
- `ambiguous`: an event matched several sessions. No score is written.

Native Pi `ui_prompt_start` and `ui_prompt_end` events are not used: they carry no tool call id, and using both sources would double-count.
