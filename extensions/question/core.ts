// Pure logic for the question tool: result formatting and cursor bounds.
// Functional core — no TUI/IO — so it is unit-testable with node:test.

export type TagColor = "accent" | "success" | "warning" | "error" | "muted";

export interface QuestionOption {
	label: string;
	description?: string;
	tag?: string;
	tagColor?: TagColor;
}

export interface QuestionParams {
	/** Background for the user, shown above the questions; never echoed in results. */
	context?: string;
	questions: { question: string; options: QuestionOption[] }[];
}

// Type alias, not an interface: pi's `ToolResultMessage.details` is gated by
// `IsJsonCompatible<TDetails>`, which requires an implicit index signature.
// Interfaces have none, so an interface here makes every synthetic toolResult
// message carrying these details unassignable to `AgentMessage`.
export type QuestionDetails = {
	questions: { question: string; options: string[] }[];
	answers: string[][];
	notes: (string | null)[];
	cancelled: boolean;
	/** User minimized and answered in chat instead; distinct from `cancelled`. */
	skipped?: boolean;
	/** User continued in chat; the questions moved to a background batch. */
	backgrounded?: boolean;
	/** User deliberately discarded the questions (Ctrl+C in the dock). */
	dismissed?: boolean;
}

export interface QuestionModalAnswer {
	answers: string[][];
	notes: (string | null)[];
	content: string;
}

/** How a question modal run ended. Functional core for the minimize/skip flow. */
export type QuestionModalOutcome =
	| { kind: "answered"; answer: QuestionModalAnswer }
	| { kind: "cancelled" }
	| { kind: "skipped" }
	// "interrupted": an agent abort moved the question, not a chat message.
	| { kind: "backgrounded"; reason?: "interrupted" }
	| { kind: "dismissed" };

// The chat message is not always a reply to the form: a recovered question can
// open while the user submits an unrelated message (index.ts before_agent_start
// gate). It is also not always the next message: startup redelivery appends
// this text after it. So the text asks the agent to read, not to assume.
export const SKIPPED_RESULT_TEXT =
	"Not answered: the user skipped the form and continued in chat. Read their chat message.";

// The chat message may already settle the questions, so the agent reads it
// first; otherwise the background answer follows (background-questions.ts).
export const BACKGROUNDED_RESULT_TEXT =
	"Moved to background: the user continued in chat. Read their chat message. If it does not settle these questions, the answer arrives later as a separate message.";

// An abort (Esc, /new, quit) has no chat message to read; the answer comes later.
export const INTERRUPTED_BACKGROUNDED_RESULT_TEXT =
	"Moved to background: the run was interrupted. The answer arrives later as a separate message.";

export const DISMISSED_RESULT_TEXT = "Not answered: the user dismissed the questions.";

// Cancellation only comes from aborts and session teardown, never from a user
// gesture in the dock (Esc minimizes or skips, Ctrl+C dismisses), see modal.ts cancel().
export const CANCELLED_RESULT_TEXT = "Not answered: the run was interrupted.";

export interface QuestionToolResult {
	content: [{ type: "text"; text: string }];
	details: QuestionDetails;
}

export interface BatchResult {
	answers: string[][]; // checked labels per question, original order
	notes: (string | null)[]; // per-question trimmed note, null if empty
	content: string; // agent-facing text, one line per question (note inline)
}

// Build the agent-facing batch result. Per-question selections use the ORIGINAL
// 1-based option index so the agent can map an answer back to the option it
// offered. A single question omits the "Q<n> " prefix (nothing to disambiguate).
// Each question owns its note, appended inline after "|" on that question's line.
export function formatBatchResult(
	questions: { question: string; labels: string[] }[],
	checked: boolean[][],
	notes: string[],
): BatchResult {
	const answers: string[][] = [];
	const outNotes: (string | null)[] = [];
	const lines: string[] = [];
	const multi = questions.length > 1;
	for (let q = 0; q < questions.length; q++) {
		const labels = questions[q].labels;
		const row = checked[q] ?? [];
		const sel: string[] = [];
		const parts: string[] = [];
		for (let i = 0; i < labels.length; i++) {
			if (row[i]) {
				sel.push(labels[i]);
				parts.push(`${i + 1}. ${labels[i]}`);
			}
		}
		answers.push(sel);
		const trimmed = (notes[q] ?? "").trim();
		const note = trimmed.length > 0 ? trimmed : null;
		outNotes.push(note);
		const prefix = multi ? `Q${q + 1} ` : "";
		lines.push(`${prefix}"${questions[q].question}": ${formatSelection(parts, note)}`);
	}
	return { answers, notes: outNotes, content: lines.join("\n") };
}

/** One question's answer as the agent reads it: numbered picks plus the note.
 * Shared by blocking results and background answers (background-state.ts) so
 * both read the same (DRY). */
export function formatSelection(parts: string[], note: string | null): string {
	const selStr = parts.length ? parts.join(", ") : "(no selection)";
	return note !== null ? `${selStr} | note: ${note}` : selStr;
}

const SUMMARY_LABEL_CHARS = 12;
const SUMMARY_NOTE_CHARS = 15;
const SUMMARY_MAX_LABELS = 2;

function clip(text: string, max: number): string {
	const chars = [...text];
	return chars.length > max ? `${chars.slice(0, max).join("")}…` : text;
}

/** Compact one-line view of a question's draft for the question list of a
 * multi-question dock: `→ Postgres, Fly +1 ✎ "needs JSONB sup…"`. Empty when
 * nothing is checked and the note is blank, so unanswered questions stay bare.
 * Pure (Functional Core): the dock only styles and places the string. */
export function summarizeAnswer(labels: string[], checked: boolean[], note: string): string {
	const picked = labels.filter((_, i) => checked[i]);
	const parts: string[] = [];
	if (picked.length > 0) {
		const shown = picked.slice(0, SUMMARY_MAX_LABELS).map((l) => clip(l, SUMMARY_LABEL_CHARS));
		const more = picked.length - shown.length;
		parts.push(`→ ${shown.join(", ")}${more > 0 ? ` +${more}` : ""}`);
	}
	const flat = note.replace(/\s+/g, " ").trim();
	if (flat) parts.push(`✎ "${clip(flat, SUMMARY_NOTE_CHARS)}"`);
	return parts.join(" ");
}

// Rows are: option rows 0..optionCount-1, then the note row at index optionCount.
// Functional Core / Imperative Shell: both live execution and session recovery use
// this constructor so their persisted meaning cannot drift apart.
export function formatQuestionResult(
	params: QuestionParams,
	outcome: QuestionModalOutcome,
): QuestionToolResult {
	const questions = params.questions.map((question) => ({
		question: question.question,
		options: question.options.map((option) => option.label),
	}));
	if (outcome.kind !== "answered") {
		// Every unanswered outcome carries no selection; one flag names its kind.
		const unanswered = {
			cancelled: { text: CANCELLED_RESULT_TEXT, flag: {} },
			skipped: { text: SKIPPED_RESULT_TEXT, flag: { skipped: true } },
			backgrounded: {
				text: outcome.kind === "backgrounded" && outcome.reason === "interrupted"
					? INTERRUPTED_BACKGROUNDED_RESULT_TEXT : BACKGROUNDED_RESULT_TEXT,
				flag: { backgrounded: true },
			},
			dismissed: { text: DISMISSED_RESULT_TEXT, flag: { dismissed: true } },
		}[outcome.kind];
		return {
			content: [{ type: "text", text: unanswered.text }],
			details: {
				questions,
				answers: [],
				notes: [],
				cancelled: outcome.kind === "cancelled",
				...unanswered.flag,
			},
		};
	}
	return {
		content: [{ type: "text", text: outcome.answer.content }],
		details: {
			questions,
			answers: outcome.answer.answers,
			notes: outcome.answer.notes,
			cancelled: false,
		},
	};
}

/** Result returned when a second `question` call arrives while another question
 * is already pending. `details: undefined` satisfies the SDK type contract
 * (AgentToolResult.details is a required property) while keeping renderResult
 * on the plain-text path instead of an answer summary. */
export function formatBusyQuestionResult(): {
	content: [{ type: "text"; text: string }];
	details: undefined;
} {
	return {
		details: undefined,
		content: [
			{
				type: "text",
				text: "Not asked: another blocking question is still open. Ask again after it is answered.",
			},
		],
	};
}

export function clampCursor(cursor: number, optionCount: number): number {
	if (cursor < 0) return 0;
	if (cursor > optionCount) return optionCount;
	return cursor;
}

export function isNoteRow(cursor: number, optionCount: number): boolean {
	return cursor === optionCount;
}

/** Terminal rows pi's own chrome usually occupies beside the question dock:
 * the fullscreen transcript minimum (1), status (0 or 2), widget spacer and
 * pending widget (2), footer (2, or 3 with an extension status). Margin of
 * Safety: overestimating only shortens the context viewport; underestimating
 * clips the dock's bottom, which pi partly absorbs by shrinking its chrome.
 * Large widgets from other extensions or many queued messages exceed it. */
export const PI_CHROME_ROWS = 7;
/** Context rows that stay visible however tall the questions are. */
export const MIN_CONTEXT_ROWS = 3;

/** The slice of the rendered context the dock shows: lines [start, end). */
export interface ContextViewport {
	start: number;
	end: number;
	/** Some context lines are hidden, so the dock shows a scroll indicator. */
	clipped: boolean;
}

/** Fits the agent's context into the rows the questions leave free, so the
 * questions and the note stay on screen in pi's usual layout (like pi's Editor, a component
 * sizes itself from the terminal height because pi passes it no height).
 * `contextLines` excludes the separator row after the context, which a clipped
 * viewport reuses for its scroll indicator. `scrollTop` may be out of range;
 * the result is clamped, so callers store `start` back. */
export function contextViewport(
	contextLines: number,
	otherDockLines: number,
	terminalRows: number,
	scrollTop: number,
): ContextViewport {
	const height = Math.max(
		MIN_CONTEXT_ROWS,
		terminalRows - PI_CHROME_ROWS - otherDockLines - 1,
	);
	if (contextLines <= height) return { start: 0, end: contextLines, clipped: false };
	const start = Math.max(0, Math.min(scrollTop, contextLines - height));
	return { start, end: start + height, clipped: true };
}

export interface ChatYieldInput {
	/** The active question modal is minimized according to its run lifecycle,
	 * independent of any disposable dock component. */
	minimized: boolean;
	/** The input event's `source` field. */
	source: string;
	/** Raw submitted text. */
	text: string;
}

// The user finished a batch at the form (answer or dismissal) and is still
// working through questions, so the next pending batch may open. Minimizing,
// chatting and interruption mean the user turned away from the form.
export function continuesToNextQuestion(outcome: QuestionModalOutcome): boolean {
	return outcome.kind === "answered" || outcome.kind === "dismissed";
}

/** A chat message yields a pending question to the chat (index.ts
 * ActiveQuestion.yieldToChat) only when the modal is minimized and
 * the message is a genuine interactive, non-command, non-empty submission.
 * Extension commands are dispatched before the input event, so a plain
 * "/question" text never reaches this check, but the guard stays as defense in
 * depth against future dispatch-order changes. */
export function isChatYieldInput(eligibility: ChatYieldInput): boolean {
	const text = eligibility.text.trim();
	return (
		eligibility.minimized &&
		eligibility.source === "interactive" &&
		text.length > 0 &&
		!text.startsWith("/")
	);
}

/** How long after the last keystroke into the chat editor the user still
 * counts as composing. It spans ordinary pauses between keystrokes. */
export const COMPOSING_IDLE_MS = 1000;

export interface ComposingSignals {
	/** The chat editor's current text. */
	editorText: string;
	/** Milliseconds since the last keystroke that reached the chat editor. */
	msSinceEditorInput: number;
}

/** Whether the user is writing a chat message right now. An arriving question
 * then opens minimized (index.ts execute): a shown dock would take
 * the editor's input, so the next keystrokes would land in the note and Enter
 * would submit the focused option. A draft is the deterministic signal; recent
 * editor input also covers the first keystrokes into an empty editor. */
export function isComposing(signals: ComposingSignals): boolean {
	return (
		signals.editorText.trim().length > 0 ||
		signals.msSinceEditorInput < COMPOSING_IDLE_MS
	);
}

/** What Esc does in a question dock.
 *
 * A minimizable modal hides and hands input back to the chat editor. A modal
 * opened by the recovery GATE is NOT minimizable: pinned pi runs that gate
 * inside `session.prompt()`, where `onInputCallback` is cleared and streaming
 * has not started, so a submitted message lands in `pendingUserInputs` without
 * firing the input event and extension commands cannot be dispatched. A hidden
 * gate modal would therefore capture no input at all and wedge the session, so
 * Esc resolves it as skipped instead — exact, because the prompt the user
 * already submitted IS the continuation. */
export function escapeAction(minimizable: boolean): "minimize" | "skip" {
	return minimizable ? "minimize" : "skip";
}

/** Whether a shutdown must settle an open question modal.
 *
 * Runtime replacement ("new"/"resume"/"fork") and "reload" tear the old runtime
 * down deterministically — pinned pi aborts and then awaits idle — so a modal
 * left pending there would block the teardown.
 *
 * "quit" is different: nothing awaits the modal, so cancelling only starts a
 * race between agent-core persisting a "cancelled" tool result and the process
 * exiting. That race would decide by luck whether the question is re-asked on
 * the next start, and quitting is not cancelling anyway. Leaving the call
 * dangling is both truthful and deterministic: session recovery re-opens it. */
export function shouldSettleModalOnShutdown(reason: string): boolean {
	return reason !== "quit";
}

export interface OutcomeLatch<T> {
	promise: Promise<T>;
	readonly settled: boolean;
	settle(value: T): void;
}

/** First-settled-wins latch. The modal's own keys, an external skip and an abort
 * all race for the same run: every caller may settle again harmlessly and all
 * awaiters observe the first value. */
export function createOutcomeLatch<T>(): OutcomeLatch<T> {
	let resolve!: (value: T) => void;
	let settled = false;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return {
		promise,
		get settled() {
			return settled;
		},
		settle(value: T) {
			if (settled) return;
			settled = true;
			resolve(value);
		},
	};
}
