import type { PostTextValue } from '@openpost/platform-text/mentions';
import type { PostTextHunk, PostTextRange } from '@openpost/ui/post-editor-change';
import { isAbortError, isAllowanceProblem, toUserMessage } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import { type PlatformLimit, platformTextLength } from '#lib/platform-limits.ts';
import { rewritePostText, type RewriteRequest } from '#lib/post-builder/client.ts';
import {
	carryMentions,
	changeHunks,
	mentionsIn,
	paragraphAt,
	trimRange,
	wholeWords
} from './rewrite-text';

export type RewriteIntent = RewriteRequest['intent'];

/** What this needs from the post editor. Offsets are string offsets in the plain text. */
export interface RewriteEditor {
	focus(): void;
	focusAt(offset: number): void;
	caretOffset(): number;
	selectedRange(): PostTextRange | null;
	selectRange(range: PostTextRange): void;
	rangeRects(range: PostTextRange): DOMRect[];
	showTarget(range: PostTextRange, writing: boolean): void;
	showChange(hunks: readonly PostTextHunk[]): void;
	clearMarks(): void;
	replaceRange(range: PostTextRange, value: PostTextValue): void;
}

/** One open editor: its text, and what the text is written for. */
export interface RewriteSource {
	editor: RewriteEditor;
	value: PostTextValue;
	/** Limits of every network this text goes to, counted on the text as it is written. */
	limits: PlatformLimit[];
	accountIds: string[];
	voiceProfileId: string;
}

interface RewriteHost {
	readonly workspaceId: string;
	/** False while the post is being sent or built, and when the server has no AI. */
	readonly enabled: boolean;
	/** The open editor of a post, or undefined when its text cannot be edited here. */
	source(postKey: string): RewriteSource | undefined;
}

interface Target {
	postKey: string;
	source: RewriteSource;
	range: PostTextRange;
	/** Where the caret was, for a target nobody selected. */
	caret: number | null;
}

interface Version {
	text: string;
	hunks: PostTextHunk[];
	/** How far the whole post is over its tightest limit. */
	over: { count: number; network: string } | null;
}

/** Long enough that a selection made to copy or type over is gone before the bar shows. */
const BEAT = 320;

/**
 * Rewrites the words someone is looking at. The post is not edited until a version is kept:
 * until then the change is only drawn in the editor, so autosave, limits and other accounts
 * never see it.
 */
export class ComposerRewrite {
	phase = $state<'closed' | 'menu' | 'ask' | 'writing' | 'review' | 'message'>('closed');
	intent = $state<RewriteIntent>('clearer');
	message = $state('');
	/** Whether the message comes from a failure that can be tried again. */
	canRetry = $state(false);
	versions = $state.raw<Version[]>([]);
	index = $state(0);
	target = $state.raw<Target | null>(null);
	/** Called from the keyboard, so the first action takes the focus. */
	byKeyboard = $state(false);

	readonly version = $derived<Version | undefined>(this.versions[this.index]);

	private readonly host: RewriteHost;
	private readonly request: typeof rewritePostText;
	private instruction = '';
	private pending: AbortController | null = null;
	private beat: ReturnType<typeof setTimeout> | undefined;
	/** The post whose text is being pressed. The bar never shows while selecting. */
	private pressedIn: string | undefined;
	/** The selection that was just put back. It does not reopen the bar. */
	private settled: PostTextRange | null = null;

	constructor(host: RewriteHost, request = rewritePostText) {
		this.host = host;
		this.request = request;
	}

	/** The selection in a post's editor changed. */
	selected = (postKey: string, range: PostTextRange | null) => {
		clearTimeout(this.beat);
		if (this.phase !== 'closed' && this.phase !== 'menu') return;
		if (!range) {
			this.settled = null;
			if (this.phase === 'menu') this.close();
			return;
		}
		if (this.settled?.start === range.start && this.settled.end === range.end) return;
		if (this.phase === 'menu') this.close();
		if (!this.pressedIn) this.beat = setTimeout(() => this.openSelection(postKey, false), BEAT);
	};

	/** A selection made by the page, not the person. It does not open the bar. */
	hold = (range: PostTextRange) => (this.settled = range);

	/** A press outside the bar, in a post's text or anywhere else. */
	pressed = (postKey: string | undefined) => {
		clearTimeout(this.beat);
		this.pressedIn = postKey;
		if (this.phase !== 'closed' && this.phase !== 'writing' && this.phase !== 'review')
			this.close();
	};

	released = () => {
		const postKey = this.pressedIn;
		this.pressedIn = undefined;
		if (!postKey || this.phase !== 'closed') return;
		clearTimeout(this.beat);
		this.beat = setTimeout(() => this.openSelection(postKey, false), BEAT);
	};

	/** Opens the bar for the selection, or for the paragraph the caret is in. */
	open = (postKey: string): boolean => {
		clearTimeout(this.beat);
		if (this.phase === 'menu' || this.phase === 'message') {
			this.byKeyboard = true;
			return true;
		}
		if (this.phase !== 'closed') return this.phase === 'review';
		if (this.openSelection(postKey, true)) return true;
		const source = this.host.enabled ? this.host.source(postKey) : undefined;
		if (!source) return false;
		const caret = source.editor.caretOffset();
		const range = paragraphAt(source.value.body, caret);
		if (!range) return false;
		this.target = { postKey, source, range, caret };
		source.editor.showTarget(range, false);
		this.byKeyboard = true;
		this.phase = 'menu';
		return true;
	};

	private openSelection(postKey: string, byKeyboard: boolean): boolean {
		const source = this.host.enabled ? this.host.source(postKey) : undefined;
		const selection = source?.editor.selectedRange();
		const picked = source && selection && trimRange(source.value.body, selection);
		if (!picked || picked.end - picked.start < 2) return false;
		const labels = (source.value.mentions ?? []).map(({ text }) => text);
		const range = wholeWords(source.value.body, picked, labels);
		if (
			!byKeyboard &&
			this.settled?.start === selection.start &&
			this.settled.end === selection.end
		)
			return false;
		this.target = { postKey, source, range, caret: null };
		this.byKeyboard = byKeyboard;
		this.phase = 'menu';
		return true;
	}

	/** Shortens a whole post until it fits everywhere it goes. */
	fit = (postKey: string) => {
		this.dismiss();
		const source = this.host.enabled ? this.host.source(postKey) : undefined;
		const range =
			source && trimRange(source.value.body, { start: 0, end: source.value.body.length });
		if (!range || !source.limits.length) return;
		this.target = { postKey, source, range, caret: range.end };
		void this.run('fit');
	};

	ask = () => {
		const { target } = this;
		if (!target) return;
		// The field takes the browser's own selection away, so the words stay marked.
		target.source.editor.showTarget(target.range, false);
		this.phase = 'ask';
	};

	run = async (intent: RewriteIntent, instruction = '') => {
		const { target } = this;
		if (!target || !this.host.enabled) return;
		const { source, range } = target;
		const { body } = source.value;
		this.pending?.abort();
		const pending = new AbortController();
		this.pending = pending;
		this.intent = intent;
		this.instruction = instruction;
		this.versions = [];
		this.index = 0;
		this.message = '';
		this.byKeyboard = false;
		this.phase = 'writing';
		// Typing now goes after the words instead of over them, and stops the rewrite.
		source.editor.focusAt(range.end);
		source.editor.showTarget(range, true);
		try {
			const result = await this.request(
				{
					workspace_id: this.host.workspaceId,
					intent,
					instruction: instruction || undefined,
					before: body.slice(0, range.start),
					selection: body.slice(range.start, range.end),
					after: body.slice(range.end),
					mentions: [
						...new Set(mentionsIn(source.value, range).map(({ mention }) => mention.text))
					],
					limits: source.limits.map(({ key, limit }) => ({ platform: key, max_characters: limit })),
					social_account_ids: source.accountIds,
					voice_profile_id: source.voiceProfileId || undefined
				},
				pending.signal
			);
			if (this.pending !== pending) return;
			const labels = mentionsIn(source.value, range).map(({ mention }) => mention.text);
			this.versions = result.versions.map(({ text }) => ({
				text,
				hunks: changeHunks(body.slice(range.start, range.end), text, labels).map((hunk) => ({
					start: range.start + hunk.start,
					end: range.start + hunk.end,
					insert: hunk.insert
				})),
				over: overLimit(body.slice(0, range.start) + text + body.slice(range.end), source.limits)
			}));
			if (!this.versions.length) this.say(m.compose_rewrite_nothing(), false);
			else this.show(0);
		} catch (cause) {
			if (this.pending !== pending || isAbortError(cause)) return;
			this.say(toUserMessage(cause, m.compose_rewrite_failed()), !isAllowanceProblem(cause));
		} finally {
			if (this.pending === pending) this.pending = null;
		}
	};

	retry = () => void this.run(this.intent, this.instruction);

	private say(message: string, canRetry: boolean) {
		this.message = message;
		this.canRetry = canRetry;
		this.phase = 'message';
		this.target?.source.editor.showTarget(this.target.range, false);
	}

	private show(index: number) {
		this.index = index;
		this.phase = 'review';
		if (this.version) this.target?.source.editor.showChange(this.version.hunks);
	}

	step = (by: number) => {
		const count = this.versions.length;
		if (this.phase === 'review' && count > 1) this.show((this.index + by + count) % count);
	};

	keep = () => {
		const { target, version } = this;
		if (this.phase !== 'review' || !target || !version) return;
		this.close();
		target.source.editor.replaceRange(
			target.range,
			carryMentions(target.source.value, target.range, version.text)
		);
	};

	/** Leaves the text as it was, with the selection or the caret back where it was. */
	dismiss = () => {
		const { target, phase } = this;
		if (!target || phase === 'closed') return;
		this.close();
		if (target.caret !== null) target.source.editor.focusAt(target.caret);
		else {
			this.settled = target.source.editor.selectedRange() ?? target.range;
			target.source.editor.selectRange(this.settled);
		}
	};

	/** Stops without moving the caret: someone typed, or left this text. */
	close = () => {
		clearTimeout(this.beat);
		this.pending?.abort();
		this.pending = null;
		const { target } = this;
		this.phase = 'closed';
		this.target = null;
		this.versions = [];
		target?.source.editor.clearMarks();
	};

	/** Keys that belong to an open bar. Returns whether the event was used. */
	key = (event: KeyboardEvent, inText: boolean): boolean => {
		if (this.phase === 'closed' || event.isComposing) return false;
		if (event.key === 'Escape') {
			this.dismiss();
			return true;
		}
		if (this.phase !== 'review' || !inText) return false;
		if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false;
		if (event.key === 'Tab' || event.key === 'Enter') {
			this.keep();
			return true;
		}
		if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && this.versions.length > 1) {
			const forward = document.documentElement.dir === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
			this.step(event.key === forward ? 1 : -1);
			return true;
		}
		return false;
	};
}

function overLimit(text: string, limits: PlatformLimit[]): Version['over'] {
	let worst: Version['over'] = null;
	for (const { key, limit, platform } of limits) {
		const count = platformTextLength(key, text) - limit;
		if (count > 0 && count > (worst?.count ?? 0)) worst = { count, network: platform };
	}
	return worst;
}
