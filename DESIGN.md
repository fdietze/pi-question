# Design

## Purpose

The `question` tool presents one or more multi-select questions in a dock below the transcript, each with its own note and optionally preceded by the agent's `context` (rendered as markdown). `blocking` defaults to `true`: the answer is the tool result. With `blocking: false`, the call acknowledges a durably stored background batch immediately and the answer arrives later as a custom message. Background questions require the TUI, like the existing form.

## Question lifetimes

`index.ts` owns at most one blocking call or blocking recovery operation. A second blocking call is rejected. Blocking calls keep their tool promise pending; an agent abort (Esc, session replacement, and pi's quit, which aborts before `session_shutdown`) moves a live call to the background the same way, so no abort loses a question, and a normal chat submission moves a minimized live blocking call to the background: the call settles with a backgrounded result and the same tool-call ID, parameters and draft become a background batch. A minimized recovered blocking call is skipped instead, because its tool call already ended. The input handler waits for the result or recovery marker before passing that chat message onward.

`background-questions.ts` owns multiple independent background batches. Their lifetime does not depend on the initiating tool promise or abort signal. Chat and agent interruption leave them open; only answering or dismissing settles them. A dismissal is persisted and delivered like an answer, but with `triggerTurn: false`, so it informs the agent at its next turn without waking it. This relies on pi >= 1.4 appending non-triggering custom messages only at turn boundaries.

## Shared presentation

All batches share one visible dock. New background requests open the view immediately, including when it was minimized, but do not replace an already visible form. A blocking question takes initial presentation priority and parks the background draft. When a batch ends by answer or dismissal (`continuesToNextQuestion`), a minimized blocking question, else the parked batch, else the oldest pending batch opens; other endings restore only the parked batch. Arrivals (a blocking call, a queued background request) stay minimized while the user composes a chat message: `isComposing` (`core.ts`) is true when the editor holds a non-blank draft or received a keystroke within `COMPOSING_IDLE_MS`. A shown dock would take the editor's input, sending the next keystrokes into the note and letting Enter submit the focused option. `index.ts` timestamps raw terminal input only while none of its surfaces is shown, so answering at the form never counts as composing. `/question` uses Pi's selection dialog when several batches are pending, allowing the user to choose their order. Each batch retains its own in-memory controller and draft when switching. Drafts are not persisted across restart or branch changes.

`modal.ts` owns a controller and completion promise; `modal-component.ts` renders the form. `Esc` minimizes without settling; `Ctrl+C` dismisses. The top border shows both actions; `headerLayout` computes their columns once for rendering and for mouse clicks, which pi delivers only in fullscreen mode. Pi passes components only a width, so the form sizes itself like pi's own editor: `contextViewport` (`core.ts`) gives the context the terminal rows left after the questions, the note and an estimate of pi's chrome (`PI_CHROME_ROWS`), and the form scrolls it with pi's `tui.editor.pageUp`/`pageDown` keys and the wheel. It advertises `Ctrl+PgUp`/`Ctrl+PgDn` because fullscreen pi consumes plain page keys for the transcript. `presentation-lifecycle.ts` generation-counts transitions so stale callbacks from a disposed presentation cannot minimize or settle a newer one. `index.ts` owns the shared pending-count widget, avoiding competing controllers clearing one another's indicator.

## Background persistence and delivery

`background-state.ts` reconstructs the background state from the active **raw session branch**, not compacted model context. Append-only `question-background-v1` custom entries contain:

- `pending`: version, request ID, original tool-call ID, question parameters, and creation time;
- `answered`: version, request ID, answer ID, and structured result.

The pending record is appended before the immediate tool acknowledgement. The answer record is appended before delivery. A `question-answer` custom message includes the questions, option labels, selections and note in its model-visible text; its details correlate request ID, tool-call ID and answer ID. `pi.sendMessage` uses `triggerTurn: true` and `deliverAs: "steer"`, supporting both a running and an idle agent.

An in-flight set prevents repeated enqueueing during a run. It is reset when the run ends or the branch is rebuilt, because Pi can clear queued messages without a delivery event. A matching persisted custom message is delivery evidence on reconstruction; no separate delivery marker is needed. Saved answers without that evidence are retried after restart, branch reconstruction or the next agent run. Ending a run does not itself restart the agent. This is at-least-once interrupted delivery, not an exactly-once guarantee or proof that the model processed the answer.

Startup restores the ledger synchronously and schedules guarded presentation and delivery without awaiting an answer. Background questions never enter the blocking recovery gate. Shutdown closes presentations without settling pending background records. Branch changes rebuild the ledger and invalidate old controller callbacks.

Queued messages can outlive a stopped run and a branch change. The `message_end` hook checks for the matching answered record on the current branch and for prior delivery. An invalid or duplicate answer is replaced with an empty, hidden `question-answer-discarded` custom message before persistence and display. The `context` hook removes discarded, unassociated or duplicate answers entirely (pi skips `message_end` for non-triggering dismissals appended at a turn boundary): hiding a message alone does not exclude it from model context.

## Blocking recovery compatibility

`question-recovery-v1` and `recovery.ts` retain the existing interrupted-blocking-call flow. Recovery records contain the tool-call ID, synthetic result, continuation user message and timestamp. Context repair supplies the stored result for a dangling blocking call; startup may re-present the questions or redeliver the continuation outside the TUI.

Explicit non-blocking calls and known background call IDs are excluded from blocking recovery. If a crash leaves a persisted background request without its acknowledgement, context repair supplies only the missing acknowledgement. A completed tool result is never replaced with the later answer.

A recovered blocking modal may gate a new agent turn. That gate cannot be minimized because Pi dispatches no editor input while awaiting it; `Esc` skips it instead. Idle recovery presentations remain minimizable. Dismissing a recovered question records the dismissed result but sends no continuation and is never redelivered at startup. This distinction is unchanged by the background mode.

## Source map and verification

- `index.ts`: Pi registration, blocking lifetime, shared navigation/widget, lifecycle and message hooks.
- `background-questions.ts`: background lifetime, controller cache, persistence and delivery orchestration.
- `background-state.ts`: pure ledger reconstruction, answer association, formatting and receipt repair.
- `core.ts`, `recovery.ts`, `presentation-lifecycle.ts`: pure result formatting, blocking recovery and presentation state transitions.
- `modal.ts`, `modal-component.ts`: dock controller and form.
- Adjacent unit tests and `index.test.ts`: pure behavior plus a Pi I/O harness exercising real modal input and lifecycle events.

The package has no service or network interface of its own; it runs with Pi's process permissions. Setup and verification commands are in `AGENTS.md`.
