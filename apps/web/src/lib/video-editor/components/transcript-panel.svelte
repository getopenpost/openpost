<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';
	import TranscriptCueDetails from './transcript-cue-details.svelte';
	import { m } from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Textarea } from '$lib/components/ui/textarea';
	import { writeClipboardText } from '$lib/clipboard';
	import { ThemeIcon } from '$lib/themes/icons';
	import { timelineStore } from '../timeline/stores/timeline-store.svelte';
	import { addTextItemAtFrame, setCurrentFrame } from '../timeline/actions/items';
	import { transcriptDocument, selectedTranscriptCues } from '../transcript/transcript-document';
	import {
		correctTranscript,
		loadTimelineTranscripts,
		removeTranscriptWords,
		transcriptWordsByMedia
	} from '../transcript/timeline-transcript.svelte';
	import { transcriptionService } from '../transcript/transcription-service.svelte';
	import { toUserMessage } from '../errors';
	import { findTranscriptWordMatches } from '../transcript/fuzzy-search';
	import { buildTranscriptClipboardItems } from '../transcript/transcript-clipboard';
	import { editorCommands } from '../commands/registry';
	import { defineEditorCommand } from '../commands/types';
	import { shortcutCommandLabels } from '../commands/shortcut-labels';
	import { itemClipboardStore } from '../timeline/stores/item-clipboard-store.svelte';
	import { snapshotTimelineState } from '../timeline/utils/state-snapshot.svelte';
	import { effectiveMediaTracks } from '../timeline/utils/track-groups';
	import {
		createBrowserPointerGestureSessionHost,
		type PointerGestureSessionHost
	} from '../timeline/pointer-gesture-session';
	import { formatTimelinePreviewTimecode } from '../preview/timeline-preview-scrub';
	import { buildVirtualRowLayout, queryVirtualRowLayout } from '../timeline/virtual-row-window';
	import type { TimelineItem } from '../project/types';
	import { sameItems } from '../preview/stable-list';
	import { createActiveWordLookup } from '../transcript/active-word';
	import { timelineTranscriptWords } from '../transcript/source-transcript-model';

	let {
		onedit,
		ontextinserted,
		itemIds = [],
		showHeading = true,
		onimportcaptions
	}: {
		onedit: () => void;
		ontextinserted?: (itemId: string) => void;
		/** Offered in the empty state: SRT and WebVTT files become a caption layer. */
		onimportcaptions?: () => void;
		itemIds?: string[];
		showHeading?: boolean;
	} = $props();
	const MIN_STICKY_PANEL_HEIGHT = 240;
	let panelHeight = $state(0);
	let panel: HTMLDivElement;
	let searchBar: HTMLDivElement;
	let selectionToolbar = $state<HTMLDivElement>();
	let search = $state('');
	let matchIndex = $state(-1);
	let scope = $state<'project' | 'selection'>('project');
	let anchorId = $state<string | null>(null);
	let focusId = $state<string | null>(null);
	let dragging = $state(false);
	let dragScrollFrame = 0;
	let autoScroll = $state(true);
	let showPauses = $state(false);
	let settingsOpen = $state(false);
	let draft = $state<string | null>(null);
	let correcting = $state(false);
	let status = $state('');
	let gestures: PointerGestureSessionHost | null = null;
	let unregisterCommands: (() => void) | undefined;
	// Only clips with a transcript and the caption layers made from transcripts feed the
	// document. Keeping that list stable means unrelated edits (moving music, trimming b-roll)
	// do not rebuild every word.
	let previousDocumentItems: TimelineItem[] = [];
	const documentItems = $derived.by(() => {
		const next: TimelineItem[] = [];
		const captionClipIds = new Set<string>();
		for (const item of timelineStore.items) {
			if (item.type !== 'subtitle' || item.captionSource?.type !== 'transcript') continue;
			next.push(item);
			captionClipIds.add(item.captionSource.clipId);
		}
		for (const item of timelineStore.items) {
			if ((item.type !== 'video' && item.type !== 'audio') || !item.mediaId) continue;
			if (captionClipIds.has(item.id) || transcriptionService.storedTranscript(item.mediaId))
				next.push(item);
		}
		previousDocumentItems = sameItems(previousDocumentItems, next);
		return previousDocumentItems;
	});
	const words = $derived(
		transcriptDocument(
			timelineTranscriptWords(
				documentItems,
				transcriptWordsByMedia(documentItems, timelineStore.fps),
				timelineStore.fps,
				scope === 'selection' && itemIds.length ? itemIds : undefined
			)
		)
	);
	// Stored transcripts load per media file; the key changes only when media joins the timeline.
	const timelineMediaKey = $derived(
		[...new Set(timelineStore.items.flatMap((item) => (item.mediaId ? [item.mediaId] : [])))]
			.toSorted()
			.join('|')
	);
	$effect(() => {
		if (timelineMediaKey) void loadTimelineTranscripts();
	});
	/** Speech the audio has but the transcript lacks, per media file, in source seconds. */
	const missingSpeechByMedia = $derived(
		new Map(
			[...new Set(words.map((word) => word.source.mediaId))].map((mediaId) => [
				mediaId,
				transcriptionService.mediaCoverage(mediaId)?.missingRanges ?? []
			])
		)
	);
	const activeWordAt = $derived(createActiveWordLookup(words));
	const anchor = $derived(words.findIndex((word) => word.id === anchorId));
	const focus = $derived(words.findIndex((word) => word.id === focusId));
	const selected = $derived(
		anchor < 0 || focus < 0 ? [] : words.slice(Math.min(anchor, focus), Math.max(anchor, focus) + 1)
	);
	const sourceWords = $derived(selected.map((word) => word.source));
	const selectedCues = $derived(selectedTranscriptCues(selected, timelineStore.items));
	const lockedTracks = $derived(
		new Set(
			effectiveMediaTracks(timelineStore.tracks)
				.filter((track) => track.locked)
				.map((track) => track.id)
		)
	);
	const canCorrect = $derived(
		sourceWords.length > 0 && sourceWords.every((word) => word.mediaId === sourceWords[0]?.mediaId)
	);
	const canEditCues = $derived(
		selectedCues.length > 0 && selectedCues.every(({ item }) => !lockedTracks.has(item.trackId))
	);
	const canCut = $derived(
		selected.length > 0 &&
			sourceWords.every((word) => {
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
	const MAX_PARAGRAPH_WORDS = 120;
	const paragraphs = $derived.by(() => {
		const groups: number[][] = [];
		words.forEach((word, index) => {
			const previous = words[index - 1];
			const group = groups.at(-1);
			if (
				!previous ||
				previous.itemId !== word.itemId ||
				word.startFrame - previous.endFrame >= timelineStore.fps ||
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

	// Long transcripts render only the paragraphs near the visible scroll
	// window; the rest are reserved as measured (or estimated) space.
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
		const lines = Math.ceil((wordsPerParagraph * 52) / Math.max(160, panelWidth - 24));
		return 20 + 20 + lines * 32;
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

	function findScroller(): HTMLElement | null {
		let candidate: HTMLElement | null = panel;
		while (candidate && !/(auto|scroll)/.test(getComputedStyle(candidate).overflowY))
			candidate = candidate.parentElement;
		return candidate;
	}

	function updateScrollWindow(): void {
		if (!scroller || !paragraphList) return;
		const top = scroller.getBoundingClientRect().top - paragraphList.getBoundingClientRect().top;
		const height = scroller.clientHeight;
		if (scrollWindow.top !== top || scrollWindow.height !== height) scrollWindow = { top, height };
	}

	$effect(() => {
		if (!virtualized || !paragraphList) return;
		scroller = findScroller();
		const target = scroller;
		if (!target) return;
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
		unregisterCommands = editorCommands.register(transcriptCommands, {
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
		if (autoScroll && activeIndex >= 0 && draft === null && !dragging) scrollToWord(activeIndex);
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
		draft = null;
	}
	function selectWord(index: number, extend = false) {
		if (!words[index]) return;
		if (!extend || anchor < 0) anchorId = words[index]!.id;
		focusId = words[index]!.id;
		draft = null;
		setCurrentFrame(words[index].startFrame);
	}
	function stopDragSelection() {
		dragging = false;
		cancelAnimationFrame(dragScrollFrame);
	}
	function startSelection(index: number, event: PointerEvent) {
		if (event.button !== 0) return;
		selectWord(index, event.shiftKey);
		panel.focus({ preventScroll: true });
		dragging = true;
		let pointer = { x: event.clientX, y: event.clientY };
		let scroller: HTMLElement | null = panel;
		while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY))
			scroller = scroller.parentElement;
		const extendSelection = () => {
			const bounds = scroller?.getBoundingClientRect();
			const top = Math.max(bounds?.top ?? 0, searchBar.getBoundingClientRect().bottom);
			const bottom = Math.min(
				bounds?.bottom ?? window.innerHeight,
				selectionToolbar?.getBoundingClientRect().top ?? window.innerHeight
			);
			const y = Math.max(top + 2, Math.min(bottom - 2, pointer.y));
			const target = document
				.elementFromPoint(pointer.x, y)
				?.closest<HTMLElement>('[data-transcript-word]');
			if (target && panel.contains(target)) {
				focusId = words[Number(target.dataset.transcriptWord)]?.id ?? focusId;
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
		};
		const scrollAtEdge = () => {
			if (!dragging) return;
			if (scroller) {
				const bounds = scroller.getBoundingClientRect();
				const edge = 36;
				const delta =
					pointer.y < bounds.top + edge
						? pointer.y - bounds.top - edge
						: pointer.y > bounds.bottom - edge
							? pointer.y - bounds.bottom + edge
							: 0;
				if (delta) {
					scroller.scrollTop += Math.max(-12, Math.min(12, delta / 3));
					extendSelection();
				}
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
	function deleteVideo() {
		if (!canCut) return;
		const count = selected.length;
		const retainedLockedCaptions = selectedCues.some(({ item }) => lockedTracks.has(item.trackId));
		const result = removeTranscriptWords(sourceWords);
		if (!result.removedItemCount) return;
		status = m.video_editor_transcript_cut_words({ count });
		if (retainedLockedCaptions) status += ` ${m.video_editor_transcript_cut_locked_captions()}`;
		clearSelection();
		onedit();
	}
	async function copyWords(cut: boolean): Promise<void> {
		if (!selected.length || (cut && !canCut)) return;
		const text = selected.map((word) => word.text).join(' ');
		const clips = buildTranscriptClipboardItems(
			sourceWords,
			timelineStore.items.map((item) => snapshotTimelineState(item)),
			timelineStore.fps
		);
		if (clips.length) itemClipboardStore.copy(clips, cut ? 'cut' : 'copy');
		try {
			await writeClipboardText(text);
		} catch {
			status = m.interaction_copy_failed();
			return;
		}
		if (cut) deleteVideo();
		else
			status = m.video_editor_transcript_copied_words({
				count: selected.length
			});
	}
	function beginCorrection() {
		draft = selected.map((word) => word.text).join(' ');
		void tick().then(() => panel.querySelector<HTMLTextAreaElement>('textarea')?.focus());
	}
	async function saveCorrection() {
		if (draft === null || !draft.trim() || !canCorrect || correcting) return;
		correcting = true;
		try {
			if (await correctTranscript(sourceWords, draft)) {
				draft = null;
				onedit();
			}
		} catch (error) {
			status = toUserMessage(error, m.video_editor_transcript_correct_failed());
		} finally {
			correcting = false;
		}
	}
	function addText() {
		if (!canAddText) return;
		const text = selected.map((word) => word.text).join(' ');
		const frame = Math.min(...selected.map((word) => word.startFrame));
		const id = addTextItemAtFrame(text, frame);
		ontextinserted?.(id);
		setCurrentFrame(frame);
		status = m.video_editor_transcript_text_added();
		onedit();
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
		setCurrentFrame(words[span.start]!.startFrame);
		scrollToWord(span.start);
	}
	function stepWord(direction: -1 | 1, extend: boolean) {
		const index = Math.max(0, Math.min(words.length - 1, focus + direction));
		selectWord(index, extend);
		scrollToWord(index);
	}

	function transcriptCommand(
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

	// The transcript owns these keys while focus is inside it.
	const transcriptCommands = [
		transcriptCommand('copy', m.common_copy, ['mod+c'], () => void copyWords(false)),
		transcriptCommand('cut', shortcutCommandLabels.CUT, ['mod+x'], () => void copyWords(true)),
		transcriptCommand('selectAll', m.image_editor_select_all, ['mod+a'], () => {
			anchorId = words[0]?.id ?? null;
			focusId = words.at(-1)?.id ?? null;
		}),
		transcriptCommand(
			'deleteWords',
			m.video_editor_transcript_delete_video,
			['delete', 'backspace'],
			deleteVideo
		),
		transcriptCommand(
			'clearSelection',
			m.video_editor_command_clear_selection,
			['escape'],
			clearSelection
		),
		transcriptCommand(
			'previousWord',
			m.video_editor_command_previous_word,
			['left', 'shift+left'],
			(shortcut) => stepWord(-1, shortcut === 'shift+left'),
			true
		),
		transcriptCommand(
			'nextWord',
			m.video_editor_command_next_word,
			['right', 'shift+right'],
			(shortcut) => stepWord(1, shortcut === 'shift+right'),
			true
		)
	];
</script>

<div
	bind:this={panel}
	bind:clientHeight={panelHeight}
	bind:clientWidth={panelWidth}
	class="video-editor-theme transcript-document flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-2 [&>*]:shrink-0"
	role="region"
	aria-label={m.video_editor_transcript()}
	tabindex="-1"
	data-editor-shortcuts-owned
	data-testid="transcript-panel"
>
	<div
		bind:this={searchBar}
		class="top-0 z-20 flex min-w-0 items-center gap-2 bg-card py-1"
		class:sticky={panelHeight >= MIN_STICKY_PANEL_HEIGHT}
	>
		{#if showHeading}<h3 class="text-sm font-medium">
				{m.video_editor_transcript()}
			</h3>{/if}
		<div class="relative min-w-0 flex-1">
			<Input
				type="search"
				class="h-8 min-w-0 text-xs"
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
		</div>
		<Button
			size="icon-xs"
			variant="ghost"
			aria-label={m.video_editor_transcript_options()}
			aria-expanded={settingsOpen}
			onclick={() => (settingsOpen = !settingsOpen)}
			><ThemeIcon role="settings" class="size-4" /></Button
		>
	</div>
	{#if search}
		<div
			class="flex items-center justify-between gap-2 text-xs text-muted-foreground"
			aria-live="polite"
		>
			<span
				>{matches.spans.length
					? `${Math.max(0, matchIndex + 1)}/${matches.spans.length}`
					: m.video_editor_transcript_search_empty()}</span
			>
			<div class="flex gap-1">
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={m.video_editor_transcript_search_previous()}
					disabled={!matches.spans.length}
					onclick={() => findMatch(-1)}><ThemeIcon role="chevron-up" class="size-3" /></Button
				>
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={m.video_editor_transcript_search_next()}
					disabled={!matches.spans.length}
					onclick={() => findMatch(1)}><ThemeIcon role="chevron-down" class="size-3" /></Button
				>
			</div>
		</div>
	{/if}
	{#if settingsOpen}
		<div class="flex flex-wrap items-center gap-2 border-b border-border pb-2">
			<Button
				size="sm"
				variant={autoScroll ? 'secondary' : 'ghost'}
				aria-pressed={autoScroll}
				onclick={() => (autoScroll = !autoScroll)}>{m.video_editor_transcript_auto_scroll()}</Button
			>
			<Button
				size="sm"
				variant={showPauses ? 'secondary' : 'ghost'}
				aria-pressed={showPauses}
				onclick={() => (showPauses = !showPauses)}>{m.video_editor_transcript_show_pauses()}</Button
			>
			{#if itemIds.length}<Button
					size="sm"
					variant={scope === 'selection' ? 'secondary' : 'ghost'}
					aria-pressed={scope === 'selection'}
					onclick={() => {
						scope = scope === 'selection' ? 'project' : 'selection';
						clearSelection();
					}}>{m.video_editor_transcript_only_selection()}</Button
				>{/if}
		</div>
	{/if}
	{#if !words.length}
		<div class="flex flex-col items-center gap-2 py-8 text-center">
			<p class="text-sm text-muted-foreground">{m.video_editor_transcript_empty()}</p>
			{#if onimportcaptions}
				<Button size="sm" variant="ghost" onclick={onimportcaptions}
					>{m.video_editor_import_captions()}</Button
				>
			{/if}
		</div>
	{:else}
		<p class="text-xs leading-relaxed text-muted-foreground">
			{m.video_editor_transcript_read_help()}
		</p>
		<div class="pb-4" data-testid="transcript-text" bind:this={paragraphList}>
			{#if paragraphWindow.beforeSize > 0}
				<div style:height="{paragraphWindow.beforeSize}px" aria-hidden="true"></div>
			{/if}
			{#each visibleParagraphs as paragraph (words[paragraph[0]!]!.id)}
				{@const first = words[paragraph[0]!]!}
				<div
					class={paragraph[0] === 0 ? '' : 'pt-5'}
					data-transcript-paragraph={first.id}
					use:measureParagraph
				>
					<button
						type="button"
						class="mb-1 text-[11px] text-muted-foreground tabular-nums hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:coarse)]:min-h-11"
						title={timelineStore.itemById.get(first.itemId)?.label}
						onclick={() => setCurrentFrame(first.startFrame)}
						>{formatTimelinePreviewTimecode(first.startFrame, timelineStore.fps)}</button
					>
					<p class="text-sm leading-8 break-words" dir="auto">
						{#each paragraph as index (words[index]!.id)}
							{@const word = words[index]!}
							{@const previous = words[index - 1]}
							{@const inSelection =
								anchor >= 0 && index >= Math.min(anchor, focus) && index <= Math.max(anchor, focus)}
							{@const active = activeIndex === index}
							{@const matched = matchedIndices.has(index)}
							{#if showPauses && previous && previous.itemId === word.itemId && word.startFrame - previous.endFrame >= timelineStore.fps / 2}
								{@const gapSeconds = (word.startFrame - previous.endFrame) / timelineStore.fps}
								{@const untranscribed = (missingSpeechByMedia.get(word.source.mediaId) ?? []).some(
									(range) => range.start < word.source.start && range.end > previous.source.end
								)}
								<span
									class="mx-1 inline-block rounded px-1.5 text-xs {untranscribed
										? 'bg-warning text-warning-foreground'
										: 'bg-muted text-muted-foreground'}"
									>{untranscribed
										? m.video_editor_transcript_untranscribed_speech({
												duration: gapSeconds.toFixed(1)
											})
										: m.video_editor_transcript_pause({ duration: gapSeconds.toFixed(1) })}</span
								>
							{/if}
							<button
								type="button"
								class="transcript-word -mx-0.5 rounded-sm px-0.5 text-start focus-visible:outline-2 focus-visible:outline-ring"
								data-transcript-word={index}
								data-selected={inSelection}
								data-active={active}
								data-match={matched}
								aria-pressed={inSelection}
								onpointerdown={(event) => startSelection(index, event)}
								onclick={(event) => {
									if (event.detail === 0) selectWord(index, event.shiftKey);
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
		</div>
	{/if}
	{#if selected.length}
		<div
			bind:this={selectionToolbar}
			class:sticky={panelHeight >= MIN_STICKY_PANEL_HEIGHT}
			class="bottom-0 z-10 grid grid-cols-2 items-center gap-1 rounded-md border border-border bg-card p-1.5 shadow-sm"
			role="toolbar"
			aria-label={m.video_editor_transcript_words_selected({
				count: selected.length
			})}
		>
			<Button
				class="px-2 text-xs"
				size="sm"
				variant="ghost"
				disabled={!canCorrect}
				onclick={beginCorrection}>{m.video_editor_transcript_correct()}</Button
			>
			<Button
				class="px-2 text-xs"
				size="sm"
				variant="ghost"
				disabled={!canAddText}
				onclick={addText}>{m.video_editor_transcript_add_text()}</Button
			>
			<Button
				class="px-2 text-xs"
				size="sm"
				variant="ghost"
				disabled={!canCut}
				onclick={deleteVideo}>{m.video_editor_transcript_delete_video()}</Button
			>
			<Button size="icon-xs" variant="ghost" aria-label={m.common_close()} onclick={clearSelection}
				><ThemeIcon role="close" class="size-3" /></Button
			>
		</div>
		{#if !canCut}<p class="text-xs text-muted-foreground">
				{m.video_editor_transcript_cut_unavailable()}
			</p>{/if}
	{/if}
	{#if draft !== null}
		<form
			class="space-y-2 rounded-md border border-border p-3"
			onsubmit={(event) => {
				event.preventDefault();
				void saveCorrection();
			}}
		>
			<p class="text-xs text-muted-foreground">
				{m.video_editor_transcript_correct_help()}
			</p>
			<Textarea
				aria-label={m.video_editor_transcript_line()}
				class="min-h-20 text-sm"
				bind:value={draft}
			/>
			<div class="flex flex-wrap gap-2">
				<Button type="submit" size="sm" disabled={!draft.trim() || correcting}
					>{m.video_editor_transcript_save_correction()}</Button
				><Button size="sm" variant="ghost" onclick={() => (draft = null)}
					>{m.common_cancel()}</Button
				>
			</div>
		</form>
	{/if}
	{#if canEditCues && draft === null}<TranscriptCueDetails entries={selectedCues} {onedit} />{/if}
	<p class="text-xs text-muted-foreground" role="status">{status}</p>
</div>

<style>
	.transcript-word {
		user-select: none;
		cursor: text;
	}
	.transcript-word:hover {
		background: var(--muted);
	}
	.transcript-word[data-match='true'] {
		box-shadow: inset 0 -2px var(--video-editor-focus);
	}
	.transcript-word[data-active='true'] {
		background: var(--muted);
		text-decoration: underline;
		text-underline-offset: 4px;
	}
	.transcript-word[data-selected='true'] {
		background: var(--primary);
		color: var(--primary-foreground);
	}
	@media (pointer: coarse) {
		.transcript-word {
			min-height: 44px;
		}
	}
</style>
