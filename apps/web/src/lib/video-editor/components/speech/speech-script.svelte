<!--
	The Speech script: the transcript of the clips in scope as paragraphs with timestamps in the
	gutter. Click a word to seek; drag or Shift-click to select, then Delete (with its duration),
	Correct, Add as text or Copy from the floating toolbar. Typing over a selection corrects the
	text without cutting media. Words cut from the timeline stay in place struck through and put
	the cut back when clicked. Cleanup candidates highlight inline while a chip is on. Long
	transcripts render only the paragraphs near the view.
-->
<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { writeClipboardText } from '#lib/clipboard.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { timelineStore } from '../../timeline/stores/timeline-store.svelte';
	import { addTextItemAtFrame, setCurrentFrame } from '../../timeline/actions/items';
	import { editorCommands } from '../../commands/registry';
	import { defineEditorCommand } from '../../commands/types';
	import { shortcutCommandLabels } from '../../commands/shortcut-labels';
	import { itemClipboardStore } from '../../timeline/stores/item-clipboard-store.svelte';
	import { snapshotTimelineState } from '../../timeline/utils/state-snapshot.svelte';
	import { effectiveMediaTracks } from '../../timeline/utils/track-groups';
	import {
		createBrowserPointerGestureSessionHost,
		type PointerGestureSessionHost
	} from '../../timeline/pointer-gesture-session';
	import { buildVirtualRowLayout, queryVirtualRowLayout } from '../../timeline/virtual-row-window';
	import { createActiveWordLookup } from '../../transcript/active-word';
	import { findTranscriptWordMatches } from '../../transcript/fuzzy-search';
	import { buildTranscriptClipboardItems } from '../../transcript/transcript-clipboard';
	import type {
		DeletedWordGap,
		TranscriptSourceWord
	} from '../../transcript/timeline-transcript.svelte';
	import type {
		SpeechCleanupCandidate,
		SpeechCleanupCandidates,
		SpeechCleanupKind
	} from '../../transcript/speech-cleanup-candidates';
	import {
		formatSpeechSeconds,
		formatSpeechTime,
		wordsDurationSeconds
	} from '../../transcript/speech-workflow.svelte';

	let {
		words,
		gaps = [],
		cleanup,
		highlight = null,
		autoScroll = true,
		onedit,
		ontextinserted
	}: {
		/** Timeline words of the clips in scope, in timeline order. */
		words: readonly TranscriptSourceWord[];
		/** Words cut from the timeline, shown struck through where they were. */
		gaps?: readonly DeletedWordGap[];
		cleanup?: SpeechCleanupCandidates;
		/** The cleanup chip whose candidates are highlighted inline. */
		highlight?: SpeechCleanupKind | null;
		autoScroll?: boolean;
		onedit: () => void;
		ontextinserted?: (itemId: string) => void;
	} = $props();

	let panel: HTMLDivElement;
	let searchBar = $state<HTMLDivElement>();
	let toolbar = $state<HTMLDivElement>();
	let search = $state('');
	let matchIndex = $state(-1);
	let anchorId = $state<string | null>(null);
	let focusId = $state<string | null>(null);
	/** A click only places the caret (and seeks); dragging, Shift or a double-click selects. */
	let selecting = $state(false);
	// The gesture captures the pointer, so double-clicks are detected from two presses.
	let lastPress: { index: number; time: number } | null = null;
	let dragging = $state(false);
	let dragScrollFrame = 0;
	let draft = $state<string | null>(null);
	let correcting = $state(false);
	let toolbarPosition = $state<{ top: number; left: number } | null>(null);
	let gestures: PointerGestureSessionHost | null = null;
	let unregisterCommands: (() => void) | undefined;

	const fps = $derived(timelineStore.fps);
	const tokens = $derived(
		words.map((word) => ({ startFrame: word.timelineStartFrame, endFrame: word.timelineEndFrame }))
	);
	const activeWordAt = $derived(createActiveWordLookup(tokens));
	const anchor = $derived(words.findIndex((word) => word.id === anchorId));
	const focus = $derived(words.findIndex((word) => word.id === focusId));
	const selectionStart = $derived(
		!selecting || anchor < 0 || focus < 0 ? -1 : Math.min(anchor, focus)
	);
	const selectionEnd = $derived(
		!selecting || anchor < 0 || focus < 0 ? -1 : Math.max(anchor, focus)
	);
	const selected = $derived(
		selectionStart < 0 ? [] : words.slice(selectionStart, selectionEnd + 1)
	);
	const selectedSeconds = $derived(wordsDurationSeconds(selected));
	const lockedTracks = $derived(
		new Set(
			effectiveMediaTracks(timelineStore.tracks)
				.filter((track) => track.locked)
				.map((track) => track.id)
		)
	);
	const canCorrect = $derived(
		selected.length > 0 && selected.every((word) => word.mediaId === selected[0]?.mediaId)
	);
	/** A clicked word with no range selected is the caret: Backspace and Delete remove it. */
	const deleteTargets = $derived(
		selected.length > 0 ? selected : focus >= 0 && words[focus] ? [words[focus]!] : []
	);
	const canDelete = $derived(
		deleteTargets.length > 0 &&
			deleteTargets.every((word) => {
				const source = timelineStore.itemById.get(word.sourceItemId);
				return source && !lockedTracks.has(source.trackId);
			})
	);
	const canCut = $derived(
		selected.length > 0 &&
			selected.every((word) => {
				const source = timelineStore.itemById.get(word.sourceItemId);
				return source && !lockedTracks.has(source.trackId);
			})
	);
	const canAddText = $derived(
		selected.length > 0 &&
			effectiveMediaTracks(timelineStore.tracks).some(
				(track) => track.kind !== 'audio' && !track.locked
			)
	);
	const matches = $derived(
		findTranscriptWordMatches(
			words.map((word) => word.text),
			search
		)
	);
	const matchedIndices = $derived(
		new Set(
			matches.spans.flatMap((span) =>
				Array.from({ length: span.end - span.start + 1 }, (_, i) => span.start + i)
			)
		)
	);
	// Parked playhead: updates a few times per second while playing.
	const activeIndex = $derived(activeWordAt(timelineStore.currentFrame));
	/** One tab stop into the script: the caret, else the word at the playhead. */
	const rovingIndex = $derived(focus >= 0 ? focus : Math.max(0, activeIndex));

	/** The first word index at or after a timeline frame. */
	function wordIndexAtFrame(frame: number): number {
		let low = 0;
		let high = words.length;
		while (low < high) {
			const middle = (low + high) >>> 1;
			if (words[middle]!.timelineStartFrame < frame) low = middle + 1;
			else high = middle;
		}
		return low;
	}

	/** Inline cleanup marks for the highlighted chip, keyed by word id. */
	const marks = $derived.by(() => {
		const byWord = new Map<
			string,
			{ kind: SpeechCleanupKind; edge: 'start' | 'end' | 'both' | null }
		>();
		const pauses = new Map<number, SpeechCleanupCandidate>();
		if (!highlight || !cleanup) return { byWord, pauses };
		for (const candidate of cleanup[highlight]) {
			if (candidate.kind === 'pause') {
				pauses.set(wordIndexAtFrame(candidate.timelineFrame), candidate);
				continue;
			}
			candidate.wordIds.forEach((id, index) => {
				const last = candidate.wordIds.length - 1;
				byWord.set(id, {
					kind: candidate.kind,
					edge:
						candidate.kind !== 'repeat'
							? null
							: index === 0 && index === last
								? 'both'
								: index === 0
									? 'start'
									: index === last
										? 'end'
										: null
				});
			});
		}
		return { byWord, pauses };
	});
	/** Deleted words shown before the word that now follows the cut. */
	const gapsBefore = $derived(
		new Map(gaps.map((gap) => [wordIndexAtFrame(gap.frame), gap] as const))
	);

	const DOUBLE_PRESS_MS = 450;
	const MAX_PARAGRAPH_WORDS = 120;
	const paragraphs = $derived.by(() => {
		const groups: number[][] = [];
		words.forEach((word, index) => {
			const previous = words[index - 1];
			const group = groups.at(-1);
			if (
				!previous ||
				previous.mediaId !== word.mediaId ||
				word.timelineStartFrame - previous.timelineEndFrame >= fps ||
				(group && group.length >= 40 && /[.!?]$/.test(previous.text)) ||
				// Unpunctuated speech still breaks into paragraphs so long
				// transcripts can render only the paragraphs near the view.
				(group && group.length >= MAX_PARAGRAPH_WORDS)
			)
				groups.push([index]);
			else group?.push(index);
		});
		return groups;
	});

	const VIRTUALIZE_MIN_WORDS = 400;
	const PARAGRAPH_OVERSCAN_PX = 1200;
	let paragraphList = $state<HTMLDivElement>();
	let panelWidth = $state(0);
	let scrollWindow = $state({ top: 0, height: 0 });
	let paragraphHeights = $state.raw(new Map<string, number>());
	let scroller: HTMLElement | null = null;
	const virtualized = $derived(words.length >= VIRTUALIZE_MIN_WORDS);
	const paragraphKeys = $derived(paragraphs.map((paragraph) => words[paragraph[0]!]!.id));
	const estimatedParagraphHeight = $derived.by(() => {
		const wordsPerParagraph = words.length / Math.max(1, paragraphs.length);
		const lines = Math.ceil((wordsPerParagraph * 52) / Math.max(160, panelWidth - 72));
		return 16 + lines * 28;
	});
	const paragraphWindow = $derived.by(() => {
		if (!virtualized) {
			return { startIndex: 0, endIndex: paragraphs.length, beforeSize: 0, afterSize: 0 };
		}
		const layout = buildVirtualRowLayout(paragraphKeys, paragraphHeights, estimatedParagraphHeight);
		return queryVirtualRowLayout(
			layout,
			scrollWindow.top,
			scrollWindow.height || 800,
			PARAGRAPH_OVERSCAN_PX
		);
	});
	const visibleParagraphs = $derived(
		paragraphs.slice(paragraphWindow.startIndex, paragraphWindow.endIndex)
	);

	function updateScrollWindow(): void {
		if (!scroller || !paragraphList) return;
		const top = scroller.getBoundingClientRect().top - paragraphList.getBoundingClientRect().top;
		const height = scroller.clientHeight;
		if (scrollWindow.top !== top || scrollWindow.height !== height) scrollWindow = { top, height };
	}

	$effect(() => {
		if (!virtualized || !paragraphList) return;
		const target = panel;
		scroller = target;
		let frame = 0;
		const schedule = () => {
			if (frame) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				updateScrollWindow();
			});
		};
		updateScrollWindow();
		target.addEventListener('scroll', schedule, { passive: true });
		const observer = new ResizeObserver(schedule);
		observer.observe(target);
		return () => {
			cancelAnimationFrame(frame);
			target.removeEventListener('scroll', schedule);
			observer.disconnect();
		};
	});

	let paragraphObserver: ResizeObserver | null = null;

	function rememberParagraphHeights(entries: ResizeObserverEntry[]): void {
		let next: Map<string, number> | null = null;
		for (const entry of entries) {
			if (!(entry.target instanceof HTMLElement)) continue;
			const key = entry.target.dataset.transcriptParagraph;
			const height = entry.target.offsetHeight;
			if (!key || !height || paragraphHeights.get(key) === height) continue;
			next ??= new Map(paragraphHeights);
			next.set(key, height);
		}
		if (next) paragraphHeights = next;
	}

	function measureParagraph(node: HTMLElement) {
		paragraphObserver ??= new ResizeObserver(rememberParagraphHeights);
		paragraphObserver.observe(node);
		return { destroy: () => paragraphObserver?.unobserve(node) };
	}

	function paragraphIndexOf(wordIndex: number): number {
		let low = 0;
		let high = paragraphs.length - 1;
		while (low < high) {
			const middle = (low + high + 1) >>> 1;
			if (paragraphs[middle]![0]! <= wordIndex) low = middle;
			else high = middle - 1;
		}
		return low;
	}

	/** Bring an unrendered paragraph into the window before scrolling to one of its words. */
	function revealParagraph(wordIndex: number): void {
		if (!virtualized || !scroller || !paragraphList) return;
		const index = paragraphIndexOf(wordIndex);
		if (index >= paragraphWindow.startIndex && index < paragraphWindow.endIndex) return;
		const layout = buildVirtualRowLayout(paragraphKeys, paragraphHeights, estimatedParagraphHeight);
		const listTop = paragraphList.getBoundingClientRect().top;
		const scrollerTop = scroller.getBoundingClientRect().top;
		scroller.scrollTop +=
			listTop + (layout.offsets[index] ?? 0) - scrollerTop - scroller.clientHeight / 3;
		updateScrollWindow();
	}

	onMount(() => {
		gestures = createBrowserPointerGestureSessionHost();
		unregisterCommands = editorCommands.register(scriptCommands, {
			surface: {
				scope: 'transcript',
				isActive: (event) => event.target instanceof Node && !!panel?.contains(event.target)
			}
		});
	});
	onDestroy(() => {
		paragraphObserver?.disconnect();
		gestures?.destroy();
		stopDragSelection();
		unregisterCommands?.();
	});
	$effect(() => {
		if ((anchorId && anchor < 0) || (focusId && focus < 0)) clearSelection();
	});
	$effect(() => {
		if (autoScroll && activeIndex >= 0 && draft === null && !dragging && selected.length === 0)
			scrollToWord(activeIndex);
	});
	// The toolbar floats over the word the selection ends on, measured after it renders.
	$effect(() => {
		const index = focus;
		if (index < 0 || selected.length === 0 || !paragraphList) {
			toolbarPosition = null;
			return;
		}
		void tick().then(() => {
			const list = paragraphList;
			const word = list?.querySelector<HTMLElement>(`[data-transcript-word="${index}"]`);
			if (!list || !word) return;
			const listRect = list.getBoundingClientRect();
			const rect = word.getBoundingClientRect();
			const height = toolbar?.offsetHeight ?? 30;
			const width = toolbar?.offsetWidth ?? 220;
			const above = rect.top - listRect.top - height - 6;
			toolbarPosition = {
				top: above >= 0 ? above : rect.bottom - listRect.top + 6,
				left: Math.max(0, Math.min(rect.left - listRect.left, listRect.width - width))
			};
		});
	});

	function scrollToWord(index: number) {
		revealParagraph(index);
		void tick().then(() =>
			panel
				?.querySelector<HTMLElement>(`[data-transcript-word="${index}"]`)
				?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
		);
	}
	function clearSelection() {
		anchorId = null;
		focusId = null;
		selecting = false;
		draft = null;
	}
	function selectWord(index: number, extend = false) {
		if (!words[index]) return;
		selecting = extend && anchor >= 0;
		if (!selecting) anchorId = words[index]!.id;
		focusId = words[index]!.id;
		draft = null;
		setCurrentFrame(words[index].timelineStartFrame);
	}
	function stopDragSelection() {
		dragging = false;
		cancelAnimationFrame(dragScrollFrame);
	}
	function startSelection(index: number, event: PointerEvent) {
		if (event.button !== 0) return;
		const doublePress =
			lastPress?.index === index && event.timeStamp - lastPress.time < DOUBLE_PRESS_MS;
		lastPress = { index, time: event.timeStamp };
		selectWord(index, event.shiftKey);
		if (doublePress) selecting = true;
		// Focus the pressed word, the script's one tab stop, so arrows continue from it.
		event.preventDefault();
		(panel.querySelector<HTMLElement>(`[data-transcript-word="${index}"]`) ?? panel).focus({
			preventScroll: true
		});
		dragging = true;
		let pointer = { x: event.clientX, y: event.clientY };
		const extendSelection = () => {
			const bounds = panel.getBoundingClientRect();
			const top = Math.max(bounds.top, searchBar?.getBoundingClientRect().bottom ?? bounds.top);
			const bottom = bounds.bottom;
			const y = Math.max(top + 2, Math.min(bottom - 2, pointer.y));
			const target = document
				.elementFromPoint(pointer.x, y)
				?.closest<HTMLElement>('[data-transcript-word]');
			if (target && panel.contains(target)) {
				focusId = words[Number(target.dataset.transcriptWord)]?.id ?? focusId;
				if (focusId !== anchorId) selecting = true;
				return;
			}
			if (pointer.y >= top && pointer.y <= bottom) return;
			let nearest: HTMLElement | undefined;
			let distance = Infinity;
			for (const word of panel.querySelectorAll<HTMLElement>('[data-transcript-word]')) {
				const rect = word.getBoundingClientRect();
				if (rect.bottom <= top || rect.top >= bottom) continue;
				const nextDistance = Math.hypot(
					Math.max(rect.left - pointer.x, 0, pointer.x - rect.right),
					Math.max(rect.top - y, 0, y - rect.bottom)
				);
				if (nextDistance < distance) {
					nearest = word;
					distance = nextDistance;
				}
			}
			if (nearest) focusId = words[Number(nearest.dataset.transcriptWord)]?.id ?? focusId;
			if (focusId !== anchorId) selecting = true;
		};
		const scrollAtEdge = () => {
			if (!dragging) return;
			const bounds = panel.getBoundingClientRect();
			const edge = 36;
			const delta =
				pointer.y < bounds.top + edge
					? pointer.y - bounds.top - edge
					: pointer.y > bounds.bottom - edge
						? pointer.y - bounds.bottom + edge
						: 0;
			if (delta) {
				panel.scrollTop += Math.max(-12, Math.min(12, delta / 3));
				extendSelection();
			}
			dragScrollFrame = requestAnimationFrame(scrollAtEdge);
		};
		dragScrollFrame = requestAnimationFrame(scrollAtEdge);
		gestures?.start({
			pointerId: event.pointerId,
			target: panel,
			onMove: (move) => {
				pointer = { x: move.clientX, y: move.clientY };
				extendSelection();
			},
			onCommit: stopDragSelection,
			onCancel: (reason) => {
				stopDragSelection();
				if (reason === 'escape') clearSelection();
			}
		});
		event.preventDefault();
	}
	async function deleteWords(): Promise<void> {
		if (!canDelete) return;
		const wordIds = deleteTargets.map((word) => word.id);
		const result = await editorCommands.invoke('speech.removeWords', { wordIds });
		if (!result.ok) return;
		clearSelection();
		onedit();
	}
	async function copyWords(cut: boolean): Promise<void> {
		if (!selected.length || (cut && !canCut)) return;
		const text = selected.map((word) => word.text).join(' ');
		const clips = buildTranscriptClipboardItems(
			selected,
			timelineStore.items.map((item) => snapshotTimelineState(item)),
			fps
		);
		if (clips.length) itemClipboardStore.copy(clips, cut ? 'cut' : 'copy');
		try {
			await writeClipboardText(text);
		} catch {
			return;
		}
		if (cut) await deleteWords();
	}
	function beginCorrection(initial?: string) {
		if (!canCorrect) return;
		draft = initial ?? selected.map((word) => word.text).join(' ');
		void tick().then(() => {
			const input = panel.querySelector<HTMLInputElement>('[data-speech-correction]');
			input?.focus();
			if (initial === undefined) input?.select();
		});
	}
	async function saveCorrection(): Promise<void> {
		if (draft === null || !draft.trim() || !canCorrect || correcting) return;
		correcting = true;
		try {
			const result = await editorCommands.invoke('speech.correctWords', {
				wordIds: selected.map((word) => word.id),
				text: draft
			});
			if (result.ok) {
				clearSelection();
				onedit();
				panel.focus({ preventScroll: true });
			}
		} finally {
			correcting = false;
		}
	}
	function addText() {
		if (!canAddText) return;
		const text = selected.map((word) => word.text).join(' ');
		const frame = Math.min(...selected.map((word) => word.timelineStartFrame));
		const id = addTextItemAtFrame(text, frame);
		ontextinserted?.(id);
		setCurrentFrame(frame);
		onedit();
	}
	function restore(gap: DeletedWordGap) {
		void editorCommands
			.invoke('speech.restoreWords', { leftItemId: gap.leftItemId, rightItemId: gap.rightItemId })
			.then((result) => {
				if (result.ok) onedit();
			});
	}
	function findMatch(direction: number) {
		if (!matches.spans.length) return;
		matchIndex =
			matchIndex < 0
				? direction < 0
					? matches.spans.length - 1
					: 0
				: (matchIndex + direction + matches.spans.length) % matches.spans.length;
		const span = matches.spans[matchIndex]!;
		setCurrentFrame(words[span.start]!.timelineStartFrame);
		scrollToWord(span.start);
	}
	function stepWord(direction: -1 | 1, extend: boolean) {
		const index = Math.max(0, Math.min(words.length - 1, focus + direction));
		selectWord(index, extend);
		scrollToWord(index);
		// Keyboard focus follows the caret so the script stays one tab stop.
		if (document.activeElement?.closest('[data-transcript-word]')) {
			requestAnimationFrame(() =>
				panel
					.querySelector<HTMLElement>(`[data-transcript-word="${index}"]`)
					?.focus({ preventScroll: true })
			);
		}
	}
	/** Typing a character over a selection starts correcting it with that character. */
	function typeOver(event: KeyboardEvent) {
		if (
			draft !== null ||
			!selected.length ||
			event.key.length !== 1 ||
			event.metaKey ||
			event.ctrlKey ||
			event.altKey ||
			event.key === ' ' ||
			!(event.target instanceof HTMLElement) ||
			event.target.closest('input, textarea')
		)
			return;
		event.preventDefault();
		beginCorrection(event.key);
	}

	function scriptCommand(
		id: string,
		label: () => string,
		keys: string[],
		run: (shortcut: string | undefined) => void,
		repeat = false
	) {
		return defineEditorCommand({
			id: `transcript.${id}`,
			label,
			scope: 'transcript',
			keys,
			target: 'text',
			repeat,
			run: (ctx) => {
				run(ctx.key);
				return { ok: true };
			}
		});
	}

	// The script owns these keys while focus is inside it.
	const scriptCommands = [
		scriptCommand('copy', m.common_copy, ['mod+c'], () => void copyWords(false)),
		scriptCommand('cut', shortcutCommandLabels.CUT, ['mod+x'], () => void copyWords(true)),
		scriptCommand('selectAll', m.image_editor_select_all, ['mod+a'], () => {
			anchorId = words[0]?.id ?? null;
			focusId = words.at(-1)?.id ?? null;
			selecting = true;
		}),
		scriptCommand('deleteWords', m.video_editor_speech_delete, ['delete', 'backspace'], () => {
			void deleteWords();
		}),
		scriptCommand('clearSelection', m.video_editor_command_clear_selection, ['escape'], () =>
			clearSelection()
		),
		scriptCommand(
			'previousWord',
			m.video_editor_command_previous_word,
			['left', 'shift+left'],
			(shortcut) => stepWord(-1, shortcut === 'shift+left'),
			true
		),
		scriptCommand(
			'nextWord',
			m.video_editor_command_next_word,
			['right', 'shift+right'],
			(shortcut) => stepWord(1, shortcut === 'shift+right'),
			true
		)
	];
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -- typing over the word selection inside the focusable script region corrects it -->
<div
	bind:this={panel}
	bind:clientWidth={panelWidth}
	class="speech-script flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain"
	role="region"
	aria-label={m.video_editor_transcript()}
	tabindex="-1"
	data-editor-shortcuts-owned
	data-testid="speech-script"
	onkeydown={typeOver}
>
	<div
		bind:this={searchBar}
		class="sticky top-0 z-20 flex min-w-0 shrink-0 items-center gap-1 bg-[var(--video-editor-panel)] px-2 py-1.5"
	>
		<Input
			type="search"
			class="h-7 min-w-0 flex-1 text-xs"
			placeholder={m.video_editor_transcript_search()}
			aria-label={m.video_editor_transcript_search()}
			value={search}
			oninput={(event) => {
				search = event.currentTarget.value;
				matchIndex = -1;
			}}
			onkeydown={(event) => {
				if (event.key === 'Enter') {
					event.preventDefault();
					findMatch(event.shiftKey ? -1 : 1);
				}
			}}
		/>
		{#if search}
			<span
				class="shrink-0 text-xs text-[var(--video-editor-muted)] tabular-nums"
				aria-live="polite"
				>{matches.spans.length
					? `${Math.max(0, matchIndex + 1)}/${matches.spans.length}`
					: m.video_editor_transcript_search_empty()}</span
			>
			<Button
				variant="ghost"
				size="icon-xs"
				aria-label={m.video_editor_transcript_search_previous()}
				disabled={!matches.spans.length}
				onclick={() => findMatch(-1)}><ThemeIcon role="chevron-up" class="size-3.5" /></Button
			>
			<Button
				variant="ghost"
				size="icon-xs"
				aria-label={m.video_editor_transcript_search_next()}
				disabled={!matches.spans.length}
				onclick={() => findMatch(1)}><ThemeIcon role="chevron-down" class="size-3.5" /></Button
			>
		{/if}
	</div>
	<div class="relative px-2 pb-6" data-testid="transcript-text" bind:this={paragraphList}>
		{#if paragraphWindow.beforeSize > 0}
			<div style:height="{paragraphWindow.beforeSize}px" aria-hidden="true"></div>
		{/if}
		{#each visibleParagraphs as paragraph (words[paragraph[0]!]!.id)}
			{@const first = words[paragraph[0]!]!}
			<div
				class="grid grid-cols-[2.5rem_minmax(0,1fr)] gap-x-1 pt-2"
				data-transcript-paragraph={first.id}
				use:measureParagraph
			>
				<Tip label={timelineStore.itemById.get(first.sourceItemId)?.label ?? ''}>
					{#snippet trigger(props)}
						<button
							{...props}
							type="button"
							class="h-7 self-start text-start text-xs text-[var(--video-editor-muted)] tabular-nums hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11"
							onclick={() => setCurrentFrame(first.timelineStartFrame)}
							>{formatSpeechTime(first.timelineStartFrame, fps)}</button
						>
					{/snippet}
				</Tip>
				<p class="text-sm leading-6 break-words text-[var(--video-editor-text)]" dir="auto">
					{#each paragraph as index (words[index]!.id)}
						{@const word = words[index]!}
						{@const gap = gapsBefore.get(index)}
						{@const pause = marks.pauses.get(index)}
						{@const mark = marks.byWord.get(word.id)}
						{#if gap}
							<Tip label={m.video_editor_speech_restore_hint()}>
								{#snippet trigger(props)}
									<button
										{...props}
										type="button"
										class="speech-deleted"
										aria-label={m.video_editor_speech_restore_words({
											text: gap.words.map((entry) => entry.text).join(' ')
										})}
										onclick={() => restore(gap)}
										>{gap.words.map((entry) => entry.text).join(' ')}</button
									>
								{/snippet}
							</Tip>
							<!-- eslint-disable-next-line svelte/no-useless-mustaches -- Keep a word separator after the deleted words. -->
							{' '}
						{/if}
						{#if pause}
							<span class="speech-pause" data-cleanup="pause"
								>{m.video_editor_speech_pause_seconds({
									duration: formatSpeechSeconds(pause.end - pause.start)
								})}</span
							>
							<!-- eslint-disable-next-line svelte/no-useless-mustaches -- Keep a word separator after the pause. -->
							{' '}
						{/if}
						<button
							type="button"
							class="transcript-word"
							data-transcript-word={index}
							tabindex={index === rovingIndex ? 0 : -1}
							data-selected={index >= selectionStart &&
								index <= selectionEnd &&
								selectionStart >= 0}
							data-active={activeIndex === index}
							data-match={matchedIndices.has(index)}
							data-cleanup={mark?.kind}
							data-edge={mark?.edge}
							aria-pressed={index >= selectionStart && index <= selectionEnd && selectionStart >= 0}
							onpointerdown={(event) => startSelection(index, event)}
							onclick={(event) => {
								// Keyboard activation selects the word; pointers select on press.
								if (event.detail !== 0) return;
								selectWord(index, event.shiftKey);
								selecting = true;
							}}>{word.text}</button
						>
						<!-- eslint-disable-next-line svelte/no-useless-mustaches -- Keep a word separator across the each-block boundary. -->
						{' '}
					{/each}
				</p>
			</div>
		{/each}
		{#if paragraphWindow.afterSize > 0}
			<div style:height="{paragraphWindow.afterSize}px" aria-hidden="true"></div>
		{/if}
		{#if selected.length}
			<div
				bind:this={toolbar}
				class="absolute z-30 flex max-w-[calc(100%-1rem)] items-center gap-0.5 rounded-[var(--editor-radius,5px)] border border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] p-0.5 text-[var(--video-editor-text)] shadow-lg"
				style:top="{toolbarPosition?.top ?? 0}px"
				style:left="{toolbarPosition?.left ?? 0}px"
				style:visibility={toolbarPosition ? 'visible' : 'hidden'}
				role="toolbar"
				tabindex="-1"
				aria-label={m.video_editor_transcript_words_selected({ count: selected.length })}
				onpointerdown={(event) => event.stopPropagation()}
			>
				{#if draft !== null}
					<form
						class="flex min-w-0 items-center gap-0.5"
						onsubmit={(event) => {
							event.preventDefault();
							void saveCorrection();
						}}
					>
						<Input
							data-speech-correction
							aria-label={m.video_editor_speech_correct()}
							class="h-6 w-44 min-w-0 text-xs"
							bind:value={draft}
							onkeydown={(event) => {
								if (event.key === 'Escape') {
									event.preventDefault();
									event.stopPropagation();
									draft = null;
									panel.focus({ preventScroll: true });
								}
							}}
						/>
						<Button type="submit" size="xs" disabled={!draft.trim() || correcting}
							>{m.common_save()}</Button
						>
					</form>
				{:else}
					<Tip label={canCut ? '' : m.video_editor_transcript_cut_unavailable()}>
						{#snippet trigger(props)}
							<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
							<span {...props} class="inline-flex" tabindex={canCut ? undefined : 0}>
								<Button
									size="xs"
									variant="ghost"
									class="text-destructive hover:text-destructive"
									disabled={!canCut}
									onclick={() => void deleteWords()}
									>{m.video_editor_speech_delete_seconds({
										duration: formatSpeechSeconds(selectedSeconds)
									})}</Button
								>
							</span>
						{/snippet}
					</Tip>
					<Button size="xs" variant="ghost" disabled={!canCorrect} onclick={() => beginCorrection()}
						>{m.video_editor_speech_correct()}</Button
					>
					<Tip label={m.video_editor_speech_add_text()}>
						{#snippet trigger(props)}
							<Button
								{...props}
								size="icon-xs"
								variant="ghost"
								disabled={!canAddText}
								aria-label={m.video_editor_speech_add_text()}
								onclick={addText}><ThemeIcon role="add" class="size-3.5" /></Button
							>
						{/snippet}
					</Tip>
					<Tip label={m.common_copy()}>
						{#snippet trigger(props)}
							<Button
								{...props}
								size="icon-xs"
								variant="ghost"
								aria-label={m.common_copy()}
								onclick={() => void copyWords(false)}
								><ThemeIcon role="copy" class="size-3.5" /></Button
							>
						{/snippet}
					</Tip>
					<Tip label={m.common_close()}>
						{#snippet trigger(props)}
							<Button
								{...props}
								size="icon-xs"
								variant="ghost"
								aria-label={m.common_close()}
								onclick={clearSelection}><ThemeIcon role="close" class="size-3.5" /></Button
							>
						{/snippet}
					</Tip>
				{/if}
			</div>
		{/if}
	</div>
</div>

<style>
	.transcript-word {
		margin-inline: -0.125rem;
		border-radius: 0.2rem;
		padding-inline: 0.125rem;
		text-align: start;
		user-select: none;
		cursor: text;
	}
	.transcript-word:hover {
		background: var(--video-editor-control-hover);
	}
	.transcript-word:focus-visible,
	.speech-deleted:focus-visible {
		outline: 2px solid var(--video-editor-focus);
	}
	.transcript-word[data-match='true'] {
		box-shadow: inset 0 -2px var(--video-editor-focus);
	}
	.transcript-word[data-active='true'] {
		background: var(--video-editor-accent-soft);
		text-decoration: underline;
		text-underline-offset: 4px;
	}
	.transcript-word[data-cleanup='filler'] {
		background: color-mix(in oklch, var(--video-editor-warning) 32%, transparent);
		text-decoration: line-through;
		text-decoration-color: var(--video-editor-warning-text);
		text-decoration-thickness: 2px;
	}
	.transcript-word[data-cleanup='repeat'] {
		background: color-mix(in oklch, var(--video-editor-warning) 22%, transparent);
	}
	.transcript-word[data-edge='start']::before,
	.transcript-word[data-edge='both']::before {
		content: '[';
		color: var(--video-editor-warning-text);
		font-weight: 700;
		margin-inline-end: 0.1rem;
	}
	.transcript-word[data-edge='end']::after,
	.transcript-word[data-edge='both']::after {
		content: ']';
		color: var(--video-editor-warning-text);
		font-weight: 700;
		margin-inline-start: 0.1rem;
	}
	.transcript-word[data-selected='true'] {
		background: var(--video-editor-selection);
		color: var(--video-editor-selection-text);
	}
	.speech-deleted {
		/* A button centres its text; deleted words stay inline with the script. */
		display: inline;
		text-align: start;
		border-radius: 0.2rem;
		color: var(--video-editor-muted);
		text-decoration: line-through;
		opacity: 0.75;
		cursor: pointer;
	}
	.speech-deleted:hover {
		background: var(--video-editor-control-hover);
		color: var(--video-editor-text);
		opacity: 1;
	}
	.speech-pause {
		display: inline-block;
		border-radius: 0.25rem;
		background: color-mix(in oklch, var(--video-editor-warning) 32%, transparent);
		padding-inline: 0.35rem;
		font-size: 0.75rem;
		line-height: 1.25rem;
		color: var(--video-editor-text);
		font-variant-numeric: tabular-nums;
	}
	@media (pointer: coarse) {
		.transcript-word,
		.speech-deleted {
			min-height: 44px;
		}
	}
</style>
