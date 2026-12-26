<script lang="ts">
	import { onMount, mount, unmount, untrack } from 'svelte';
	import { Editor, Extension } from '@tiptap/core';
	import { shift } from '@floating-ui/dom';
	import { IsUsingKeyboard } from 'bits-ui';
	import Document from '@tiptap/extension-document';
	import Paragraph from '@tiptap/extension-paragraph';
	import Text from '@tiptap/extension-text';
	import HardBreak from '@tiptap/extension-hard-break';
	import Mention from '@tiptap/extension-mention';
	import { UndoRedo, Placeholder } from '@tiptap/extensions';
	import { Plugin, PluginKey } from '@tiptap/pm/state';
	import { Decoration, DecorationSet } from '@tiptap/pm/view';
	import { closeHistory } from '@tiptap/pm/history';
	import { Fragment, type Node as ProseMirrorNode } from '@tiptap/pm/model';
	import { exitSuggestion, type SuggestionProps } from '@tiptap/suggestion';
	import { postTextDocument, postTextValue } from '../post-text.js';
	import {
		changeDecorations,
		postTextPositions,
		type PostTextHunk,
		type PostTextRange
	} from '../post-editor-change.js';
	import {
		readMentionMetadata,
		type MentionCandidate,
		type PostTextValue
	} from '@openpost/platform-text/mentions';
	import { getUiMessages } from '../messages.js';
	import MentionList from './mention-list.svelte';

	let {
		id,
		value,
		onchange,
		lookup,
		mentionScope,
		disabled = false,
		placeholder = '',
		label,
		class: className = '',
		style = '',
		onpaste,
		onpasted,
		onfocus,
		minimumQueryLength = 2,
		oncreate,
		onbackspaceatstart,
		highlight,
		onselect,
		onmarkslost
	}: {
		id: string;
		value: PostTextValue;
		onchange: (value: PostTextValue) => void;
		lookup?: (query: string, signal: AbortSignal) => Promise<MentionCandidate[]>;
		mentionScope?: { provider: string; authority?: string };
		disabled?: boolean;
		placeholder?: string;
		label: string;
		class?: string;
		style?: string;
		onpaste?: (event: ClipboardEvent) => void;
		/**
		 * Runs after pasted text is in the document and `onchange` has reported it.
		 * The range is the inserted text, as string offsets in the new value.
		 */
		onpasted?: (range: { start: number; end: number }) => void;
		onfocus?: () => void;
		minimumQueryLength?: number;
		oncreate?: (query: string, complete: (candidate: MentionCandidate) => void) => void;
		/** Backspace with the caret before the first character. Return true when it was handled. */
		onbackspaceatstart?: () => boolean;
		/**
		 * Character ranges of the plain text to decorate with a class, such as linked URLs.
		 * `acrossBreaks` decorates every part of a range that spans lines or mentions.
		 */
		highlight?: (
			text: string
		) => { start: number; end: number; class: string; acrossBreaks?: boolean }[];
		/** The selected text changed. Null when only the caret is left or the text was edited. */
		onselect?: (range: PostTextRange | null) => void;
		/** The text changed under a target or a proposed change, so its marks were removed. */
		onmarkslost?: () => void;
	} = $props();
	const messages = getUiMessages();
	const componentID = $props.id();
	const popupID = `${componentID}-mentions`;
	const suggestionKey = new PluginKey(popupID);
	let element: HTMLDivElement;
	let editor = $state<Editor>();
	const keyboard = new IsUsingKeyboard();
	let pending: AbortController | undefined;
	let editorError = $state('');
	let currentQuery = '';
	let currentSuggestion: SuggestionProps<MentionCandidate> | undefined;
	const list = $state({
		items: [] as MentionCandidate[],
		selected: 0,
		error: '',
		loading: false,
		hint: '',
		create: undefined as (() => void) | undefined,
		choose,
		retry: () => {
			void retry();
		}
	});
	let shownHighlights = '[]';
	// Mentions and line breaks are atoms: a range that touches one is left alone.
	function highlightDecorations(doc: ProseMirrorNode): Decoration[] {
		// A proposed change says what happens to the words, so other marks would only fight it.
		if (!highlight || (marks && 'hunks' in marks && doc === markedDocument)) return [];
		const { text, at, atomic } = postTextPositions(doc);
		const positions = atomic.map((whole, index) => (whole ? undefined : at[index]));
		const decorations: Decoration[] = [];
		const ranges = highlight(text);
		shownHighlights = JSON.stringify(ranges);
		for (const range of ranges) {
			if (range.acrossBreaks) {
				let runStart: number | undefined;
				for (let index = range.start; index <= range.end; index += 1) {
					const position = index < range.end ? positions[index] : undefined;
					const previous = index > range.start ? positions[index - 1] : undefined;
					if (runStart !== undefined && previous !== undefined && position !== previous + 1) {
						decorations.push(Decoration.inline(runStart, previous + 1, { class: range.class }));
						runStart = undefined;
					}
					if (runStart === undefined) runStart = position;
				}
				continue;
			}
			const from = positions[range.start];
			const last = positions[range.end - 1];
			if (from === undefined || last === undefined || last - from !== range.end - 1 - range.start)
				continue;
			decorations.push(Decoration.inline(from, last + 1, { class: range.class }));
		}
		return decorations;
	}
	/** Words waiting for a replacement, or the replacement itself. The document stays as it was. */
	let marks: ({ target: PostTextRange } | { hunks: readonly PostTextHunk[] }) | null = null;
	/** The document the marks were made for. An edit leaves them behind. */
	let markedDocument: ProseMirrorNode | undefined;
	let ink = $state.raw<{ x: number; y: number; width: number; height: number }[]>([]);
	let inked: PostTextRange | null = null;
	function markDecorations(doc: ProseMirrorNode): Decoration[] {
		if (!marks || doc !== markedDocument) return [];
		if ('hunks' in marks) return changeDecorations(doc, marks.hunks);
		const { at } = postTextPositions(doc);
		return [
			Decoration.inline(at[marks.target.start], at[marks.target.end], { class: 'post-change-target' })
		];
	}
	function showMarks(next: typeof marks) {
		if (!editor || editor.isDestroyed) return;
		marks = next;
		markedDocument = editor.state.doc;
		editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false));
	}
	function placeInk() {
		if (!inked) return;
		const origin = element.getBoundingClientRect();
		ink = rangeRects(inked).map(({ left, top, width, height }) => ({
			x: left - origin.left,
			y: top - origin.top,
			width,
			height
		}));
	}
	function loseMarks() {
		if (!marks) return;
		marks = null;
		inked = null;
		ink = [];
		onmarkslost?.();
	}
	function choose(index: number) {
		if (index === list.items.length && oncreate && currentSuggestion && editor) {
			const instance = editor;
			const range = { ...currentSuggestion.range };
			const document = instance.state.doc;
			const query = currentSuggestion.query;
			exitSuggestion(instance.view, suggestionKey);
			oncreate(query, (candidate) => {
				if (instance.isDestroyed || !instance.state.doc.eq(document)) return;
				if (postTextValue(instance.getJSON()).mentions.length >= 50) {
					editorError = messages.editor_mention_limit();
					return;
				}
				instance.chain().focus().insertContentAt(range, [
					{ type: 'mention', attrs: { id: candidate.target.id, label: candidate.label, identity: candidate.target } },
					{ type: 'text', text: ' ' }
				]).run();
			});
			return;
		}
		const item = list.items[index];
		if (postTextValue(editor!.getJSON()).mentions.length >= 50) {
			list.error = messages.editor_mention_limit();
			return;
		}
		if (item && currentSuggestion)
			currentSuggestion.command({ id: item.target.id, label: item.label, identity: item.target });
	}
	async function search(query: string) {
		pending?.abort();
		const controller = new AbortController();
		pending = controller;
		currentQuery = query;
		list.loading = true;
		list.error = '';
		list.hint = query.trim().length < minimumQueryLength ? messages.editor_search_characters() : '';
		if (!lookup || query.trim().length < minimumQueryLength) {
			list.loading = false;
			return [];
		}
		try {
			await new Promise<void>((resolve, reject) => {
				const timer = setTimeout(resolve, 180);
				controller.signal.addEventListener(
					'abort',
					() => {
						clearTimeout(timer);
						reject(controller.signal.reason);
					},
					{ once: true }
				);
			});
			const items = await lookup(query, controller.signal);
			return controller.signal.aborted ? [] : items;
		} catch (error) {
			const status =
				error && typeof error === 'object' && 'status' in error ? error.status : undefined;
			const kind = status === 403 ? 'permission_required' : status === 429 ? 'rate_limited' : '';
			if (!controller.signal.aborted)
				list.error =
					kind === 'permission_required'
						? messages.editor_permission_required()
						: kind === 'rate_limited'
							? messages.editor_rate_limited()
							: messages.editor_lookup_failed();
			return [];
		} finally {
			if (pending === controller) list.loading = false;
		}
	}
	async function retry() {
		const query = currentQuery;
		const items = await search(query);
		if (currentSuggestion && query === currentQuery) {
			list.items = items;
			list.selected = 0;
		}
	}
	function updateSuggestion(props: SuggestionProps<MentionCandidate>) {
		currentSuggestion = props;
		list.create = oncreate ? () => choose(list.items.length) : undefined;
		list.items = props.items;
		list.selected = 0;
		editor?.view.dom.setAttribute('aria-controls', popupID);
		updateActive();
	}
	function updateActive() {
		const dom = editor?.view.dom;
		if (list.items[list.selected] || (list.selected === list.items.length && list.create))
			dom?.setAttribute('aria-activedescendant', `${popupID}-${list.selected}`);
		else dom?.removeAttribute('aria-activedescendant');
	}

	const clipboardType = 'application/x-openpost-post-text+json';
	function copySelection(event: ClipboardEvent, cut = false) {
		if (!editor || !event.clipboardData || editor.state.selection.empty) return false;
		const content = editor.state.selection.content().content.toJSON();
		const selected = postTextValue({ type: 'doc', content });
		event.clipboardData.setData('text/plain', selected.body);
		event.clipboardData.setData(clipboardType, JSON.stringify(selected));
		event.preventDefault();
		if (cut) editor.commands.deleteSelection();
		return true;
	}
	function pastedValue(event: ClipboardEvent): PostTextValue {
		const body = event.clipboardData?.getData('text/plain') ?? '';
		const raw = event.clipboardData?.getData(clipboardType) ?? '';
		if (!raw) return { body, mentions: [] };
		if (raw.length >= 1024 * 1024) throw new Error('account');
		const parsed = JSON.parse(raw);
		if (Array.isArray(parsed.mentions) && parsed.mentions.length > 50) throw new Error('limit');
		const metadata = readMentionMetadata(body, { version: 1, spans: parsed.mentions });
		if (parsed.body !== body || !metadata) throw new Error('account');
		if (
			metadata.spans.some(
				(span) =>
					mentionScope &&
					span.target.provider !== 'workspace' &&
					(span.target.provider !== mentionScope.provider ||
						(span.target.provider === 'mastodon' &&
							span.target.authority?.replace(/\/$/, '').toLowerCase() !==
								mentionScope.authority?.replace(/\/$/, '').toLowerCase()))
			)
		)
			throw new Error('account');
		return { body, mentions: metadata.spans };
	}
	onMount(() => {
		const Mentions = Mention.extend({
			addAttributes() {
				return { ...this.parent?.(), identity: { default: null, rendered: false } };
			},
			addKeyboardShortcuts() {
				return {
					Backspace: () =>
						this.editor.commands.command(({ tr, state }) => {
							if (!state.selection.empty) return false;
							const before = state.selection.$anchor.nodeBefore;
							if (before?.type.name !== this.name) return false;
							tr.insertText(
								String(before.attrs.label ?? ''),
								state.selection.from - before.nodeSize,
								state.selection.from
							);
							return true;
						})
				};
			}
		}).configure({
			renderText: ({ node }) => String(node.attrs.label ?? ''),
			renderHTML: ({ node }) => [
				'span',
				{ 'data-mention': 'true', class: 'rounded-sm bg-primary/10 text-primary' },
				String(node.attrs.label ?? '')
			],
			suggestion: {
				pluginKey: suggestionKey,
				floatingUi: { middleware: [shift({ padding: 8 })] },
				allow: () => !!lookup && !disabled,
				items: ({ query }) => search(query),
				render: () => {
					let destroyPosition: (() => void) | undefined;
					let component: ReturnType<typeof mount> | undefined;
					let popup: HTMLDivElement | undefined;
					return {
						onStart(props) {
							updateSuggestion(props);
							popup = document.createElement('div');
							popup.style.zIndex = '80';
							component = mount(MentionList, {
								target: popup,
								props: { state: list, id: popupID, m: messages }
							});
							destroyPosition = props.mount(popup);
						},
						onUpdate: updateSuggestion,
						onKeyDown({ event }) {
							if (event.key === 'Escape') {
								exitSuggestion(editor!.view, suggestionKey);
								return true;
							}
							if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
								const size = list.items.length + (oncreate ? 1 : 0);
								if (!size) return false;
									list.selected =
									(list.selected + (event.key === 'ArrowDown' ? 1 : -1) + size) % size;
								updateActive();
								document
									.getElementById(`${popupID}-${list.selected}`)
									?.scrollIntoView({ block: 'nearest' });
								return true;
							}
							if ((event.key === 'Enter' || event.key === 'Tab') && (list.items.length || oncreate)) {
								choose(list.selected);
								return true;
							}
							return false;
						},
						onExit() {
							pending?.abort();
							currentSuggestion = undefined;
							destroyPosition?.();
							if (component) void unmount(component);
							popup?.remove();
							editor?.view.dom.removeAttribute('aria-controls');
							editor?.view.dom.removeAttribute('aria-activedescendant');
						}
					};
				}
			}
		});
		const Highlights = Extension.create({
			name: 'postTextHighlights',
			addProseMirrorPlugins: () => [
				new Plugin({
					props: {
						decorations: (state) =>
							DecorationSet.create(state.doc, [
								...highlightDecorations(state.doc),
								...markDecorations(state.doc)
							])
					}
				})
			]
		});
		const instance = new Editor({
			element,
			editable: !disabled,
			content: postTextDocument(untrack(() => value)),
			extensions: [
				Document.extend({ content: 'paragraph+' }),
				Paragraph,
				Text,
				HardBreak,
				UndoRedo,
				Placeholder.configure({ placeholder: () => placeholder }),
				Mentions,
				Highlights
			],
			editorProps: {
				attributes: {
					id,
					role: 'textbox',
					'aria-multiline': 'true',
					'aria-label': label,
					dir: 'auto',
					class: className,
					style,
					'aria-autocomplete': 'list'
				},
				handleDOMEvents: {
					pointerdown: (view) => {
						view.dom.removeAttribute('data-keyboard-focus');
						return false;
					},
					copy: (_view, event) => copySelection(event),
					cut: (_view, event) => copySelection(event, true)
				},
				handlePaste(_view, event) {
					onpaste?.(event);
					if (event.defaultPrevented) return true;
					const text = event.clipboardData?.getData('text/plain');
					if (text !== undefined) {
						try {
							const pasted = pastedValue(event);
							const { from, to } = instance.state.selection;
							const textLength = (doc: ProseMirrorNode) => postTextValue(doc.toJSON()).body.length;
							const start = textLength(instance.state.doc.cut(0, from));
							const after = textLength(instance.state.doc.cut(to));
							const retained =
								postTextValue(instance.state.doc.cut(0, instance.state.selection.from).toJSON())
									.mentions.length +
								postTextValue(instance.state.doc.cut(instance.state.selection.to).toJSON()).mentions
									.length;
							if (retained + (pasted.mentions?.length ?? 0) > 50) throw new Error('limit');
							const inserted = instance.commands.insertContent(
								postTextDocument(pasted).content?.[0]?.content ?? []
							);
							editorError = '';
							const end = textLength(instance.state.doc) - after;
							if (inserted && end > start) onpasted?.({ start, end });
						} catch (error) {
							editorError =
								error instanceof Error && error.message === 'limit'
									? messages.editor_mention_limit()
									: messages.editor_mention_account_required();
						}
						return true;
					}
					return false;
				},
				handleKeyDown(view, event) {
					if (event.key === 'Backspace' && !event.isComposing && onbackspaceatstart) {
						const { empty, from } = view.state.selection;
						if (empty && from === 1 && onbackspaceatstart()) return true;
					}
					if (event.key === 'Enter' && !event.isComposing && !currentSuggestion) {
						instance.commands.setHardBreak();
						return true;
					}
					const mac = /Mac|iPhone|iPad/.test(navigator.platform);
					if ((mac ? event.metaKey : event.ctrlKey) && ['b', 'i', 'u'].includes(event.key.toLowerCase()))
						return true;
					return false;
				}
			},
			onFocus: ({ editor }) => {
				if (keyboard.current) editor.view.dom.setAttribute('data-keyboard-focus', 'true');
				onfocus?.();
			},
			onBlur: ({ editor }) => editor.view.dom.removeAttribute('data-keyboard-focus'),
			onSelectionUpdate: ({ transaction }) => {
				if (!transaction.docChanged) onselect?.(selectedRange());
			},
			onTransaction: ({ transaction }) => {
				if (transaction.docChanged) loseMarks();
			},
			onUpdate: ({ editor }) => {
				onselect?.(null);
				const next = postTextValue(editor.getJSON());
				onchange(
					next.mentions.length > 0 || value.mentions !== undefined ? next : { body: next.body }
				);
			}
		});
		editor = instance;
		const resized = new ResizeObserver(placeInk);
		resized.observe(element);
		return () => {
			resized.disconnect();
			pending?.abort();
			instance.destroy();
		};
	});
	$effect(() => {
		const instance = editor;
		if (!instance) return;
		const next = value;
		untrack(() => {
			if (
				JSON.stringify(postTextValue(instance.getJSON())) !==
				JSON.stringify({ body: next.body, mentions: next.mentions ?? [] })
			)
				instance.commands.setContent(postTextDocument(next), { emitUpdate: false });
		});
	});
	// Highlights can change without an edit, such as when a link starts being tracked.
	$effect(() => {
		const instance = editor;
		if (!instance || !highlight) return;
		void value;
		if (JSON.stringify(highlight(postTextValue(instance.getJSON()).body)) === shownHighlights) return;
		untrack(() => instance.view.dispatch(instance.state.tr.setMeta('addToHistory', false)));
	});
	$effect(() => {
		editor?.setEditable(!disabled, false);
	});
	$effect(() => {
		if (editor) {
			editor.view.dom.id = id;
			editor.view.dom.className = `tiptap ProseMirror ${className} ${editor.isFocused ? 'ProseMirror-focused' : ''}`;
			editor.view.dom.style.cssText = style;
			editor.view.dom.setAttribute('aria-label', label);
			editor.view.dom.setAttribute('aria-disabled', String(disabled));
		}
	});
	export function focus() {
		editor?.commands.focus();
	}
	/** The caret as a string offset in the plain text. */
	export function caretOffset(): number {
		if (!editor) return 0;
		const { state, view } = editor;
		// The editor hears about a moved caret a moment later, so a fast shortcut asks the page.
		const shown = getSelection();
		const position =
			shown?.focusNode && view.dom.contains(shown.focusNode) && shown.isCollapsed
				? view.posAtDOM(shown.focusNode, shown.focusOffset)
				: state.selection.from;
		return postTextValue(state.doc.cut(0, position).toJSON()).body.length;
	}
	/** Focuses the text with the caret at a string offset. */
	export function focusAt(offset: number) {
		if (!editor || editor.isDestroyed) return;
		const { doc } = editor.state;
		let position = 1;
		let last = doc.content.size - 1;
		while (position < last) {
			const middle = (position + last) >> 1;
			if (postTextValue(doc.cut(0, middle).toJSON()).body.length < offset) position = middle + 1;
			else last = middle;
		}
		// The library's own focus command waits for the next frame, and keys pressed before it would
		// land at the start of the text.
		editor.commands.setTextSelection(position);
		editor.view.focus();
		editor.commands.scrollIntoView();
	}
	/** Whether the text is on screen and can be changed right now. */
	export function editable(): boolean {
		return Boolean(editor && !editor.isDestroyed && editor.isEditable);
	}
	/** The selected text as string offsets, or null when only a caret is there. */
	export function selectedRange(): PostTextRange | null {
		if (!editor || editor.isDestroyed || editor.state.selection.empty) return null;
		const { from, to } = editor.state.selection;
		const { at } = postTextPositions(editor.state.doc);
		const start = at.findIndex((position) => position >= from);
		const end = at.findIndex((position) => position >= to);
		return start >= 0 && end > start ? { start, end } : null;
	}
	export function selectRange({ start, end }: PostTextRange) {
		if (!editor || editor.isDestroyed) return;
		const { at } = postTextPositions(editor.state.doc);
		editor.chain().focus(undefined, { scrollIntoView: false }).setTextSelection({ from: at[start], to: at[end] }).run();
	}
	/** Where the text of a range is on screen, one rectangle per line. */
	export function rangeRects({ start, end }: PostTextRange): DOMRect[] {
		if (!editor || editor.isDestroyed) return [];
		const { at } = postTextPositions(editor.state.doc);
		const range = document.createRange();
		const from = editor.view.domAtPos(at[start], 1);
		const to = editor.view.domAtPos(at[end], -1);
		range.setStart(from.node, from.offset);
		range.setEnd(to.node, to.offset);
		const lines: DOMRect[] = [];
		for (const { left, top, right, bottom, width } of range.getClientRects()) {
			if (width < 1) continue;
			const line = lines.at(-1);
			if (line && Math.abs(line.bottom - bottom) < 8) {
				const x = Math.min(line.left, left);
				const y = Math.min(line.top, top);
				lines[lines.length - 1] = new DOMRect(
					x,
					y,
					Math.max(line.right, right) - x,
					Math.max(line.bottom, bottom) - y
				);
			} else lines.push(new DOMRect(left, top, right - left, bottom - top));
		}
		return lines;
	}
	/** Marks the words that will change. `writing` runs dither ink behind them. */
	export function showTarget(target: PostTextRange, writing: boolean) {
		showMarks({ target });
		inked = writing ? target : null;
		if (writing) placeInk();
		else ink = [];
	}
	/** Shows a proposed change in the text. Nothing is edited until `replaceRange`. */
	export function showChange(hunks: readonly PostTextHunk[]) {
		inked = null;
		ink = [];
		showMarks({ hunks });
	}
	export function clearMarks() {
		inked = null;
		ink = [];
		if (marks) showMarks(null);
	}
	/** Replaces a range as one undo step and leaves the caret after it. */
	export function replaceRange({ start, end }: PostTextRange, next: PostTextValue) {
		if (!editor || editor.isDestroyed) return;
		clearMarks();
		const { state, view } = editor;
		const { at } = postTextPositions(state.doc);
		const nodes = (postTextDocument(next).content?.[0]?.content ?? []).map((node) =>
			state.schema.nodeFromJSON(node)
		);
		view.dispatch(
			closeHistory(state.tr.replaceWith(at[start], at[end], Fragment.fromArray(nodes))).scrollIntoView()
		);
		// Typing straight after must not join this step.
		view.dispatch(closeHistory(view.state.tr));
		view.focus();
	}
	export function insertText(text: string) {
		editor?.commands.insertContent(
			postTextDocument({ body: text, mentions: [] }).content?.[0]?.content ?? []
		);
	}
</script>

<div class="post-editor relative isolate min-w-0" class:opacity-60={disabled}>
	<div bind:this={element}></div>
	{#each ink as line, index (index)}
		<span
			class="post-ink"
			aria-hidden="true"
			style:left="{line.x}px"
			style:top="{line.y}px"
			style:width="{line.width}px"
			style:height="{line.height}px"
			style:animation-delay="{index * 90}ms"
		></span>
	{/each}
</div>
{#if editorError}<p role="alert" class="text-sm text-destructive">{editorError}</p>{/if}

<style>
	.post-editor :global(.tiptap) {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		min-height: 44px;
		outline: none;
	}
	.post-editor :global(.tiptap[data-keyboard-focus='true']) {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.post-editor :global(p) {
		margin: 0;
	}
	/* An empty dir="auto" editor resolves to LTR; align an RTL UI placeholder to inline-start. */
	.post-editor:dir(rtl) :global(.is-editor-empty:first-child) {
		direction: rtl;
	}
	.post-editor :global(.is-editor-empty:first-child::before) {
		color: var(--muted-foreground);
		content: attr(data-placeholder);
		float: inline-start;
		height: 0;
		pointer-events: none;
	}
	.post-editor :global([data-mention]) {
		box-decoration-break: clone;
	}
	.post-editor :global(.post-change-target) {
		border-radius: 2px;
		background: color-mix(in oklch, var(--action-focal) 10%, transparent);
	}
	.post-editor :global(.post-change-old) {
		color: var(--muted-foreground);
		text-decoration: line-through;
		text-decoration-color: color-mix(in oklch, currentColor 55%, transparent);
	}
	.post-editor :global(.post-change-new) {
		margin-inline: 0.12em;
		border-radius: 2px;
		background: var(--success);
		color: var(--success-foreground);
		text-decoration: none;
		box-decoration-break: clone;
		white-space: pre-wrap;
	}
	/* Dither ink passing behind the words while a replacement is written. */
	.post-ink {
		position: absolute;
		z-index: -1;
		background: var(--action-focal);
		opacity: 0.18;
		mask-image: linear-gradient(90deg, transparent 20%, black 50%, transparent 80%);
		mask-size: 250% 100%;
		mask-position: 120% 0;
		mask-repeat: no-repeat;
		pointer-events: none;
		animation: post-ink 1.4s linear infinite;
	}
	:global([data-theme-decoration='dither']) .post-ink {
		opacity: 0.4;
		mask-image:
			linear-gradient(90deg, transparent 20%, black 50%, transparent 80%), var(--theme-dither-mask);
		mask-size:
			250% 100%,
			8px 64px;
		mask-repeat: no-repeat, repeat;
		mask-composite: intersect;
	}
	@keyframes post-ink {
		to {
			mask-position: -20% 0;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.post-ink {
			animation: none;
			mask-position: 50% 0;
		}
	}
</style>
