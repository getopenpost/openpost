<!--
	Calm inline control inside the go-to-time field when older exports exist:
	lets someone type a time from a previous export (such as "26:30") and jump
	to where that material sits now on the timeline.
-->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import {
		mapExportTimeToTimeline,
		parseExportTimeInput,
		type ExportReceiptMap
	} from '../export/export-time-map';
	import { editorSelection } from '../editor-selection.svelte';
	import { mediaPool } from '../media/pool.svelte';
	import { setCurrentFrame } from '../timeline/actions/items';
	import { timelineStore } from '../timeline/stores/timeline-store.svelte';

	let {
		receipts,
		onclose
	}: {
		receipts: readonly ExportReceiptMap[];
		onclose: () => void;
	} = $props();

	let selectedId = $state('');
	let draft = $state('');
	let note = $state('');
	let inputEl = $state<HTMLInputElement | null>(null);

	const activeReceipt = $derived(
		receipts.find((entry) => entry.exportId === selectedId) ?? receipts[0] ?? null
	);

	function formatDate(timestamp: number): string {
		if (timestamp <= 0) return '';
		return new Intl.DateTimeFormat(undefined, {
			dateStyle: 'short',
			timeStyle: 'short'
		}).format(timestamp);
	}

	function submit(): void {
		if (!activeReceipt) return;
		const frame = parseExportTimeInput(draft, activeReceipt.fps);
		if (frame === null) {
			note = m.video_editor_older_export_invalid_time();
			return;
		}
		const mapped = mapExportTimeToTimeline(activeReceipt, frame, {
			items: timelineStore.items,
			tracks: timelineStore.tracks,
			fps: timelineStore.fps,
			mediaList: mediaPool.mediaList
		});
		if (mapped.status === 'mapped' && mapped.frame !== null) {
			setCurrentFrame(mapped.frame);
			if (mapped.item_id) editorSelection.selectItem(mapped.item_id);
			onclose();
			return;
		}
		if (mapped.status === 'removed') {
			note = m.video_editor_older_export_removed();
			return;
		}
		note = m.video_editor_older_export_not_found();
	}

	function onKeydown(event: KeyboardEvent): void {
		event.stopPropagation();
		if (event.key === 'Escape') {
			event.preventDefault();
			onclose();
			return;
		}
		if (event.key === 'Enter') {
			event.preventDefault();
			submit();
		}
	}

	$effect(() => {
		if (!selectedId && receipts[0]) selectedId = receipts[0].exportId;
	});

	$effect(() => {
		inputEl?.focus();
	});
</script>

<div class="space-y-2" data-older-export-time-form>
	{#if receipts.length > 1}
		<select
			class="h-7 w-full rounded border border-[var(--video-editor-border)] bg-[var(--video-editor-control)] px-2 text-xs text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:h-11"
			aria-label={m.video_editor_exports_previous()}
			bind:value={selectedId}
			onchange={() => (note = '')}
		>
			{#each receipts as receipt (receipt.exportId)}
				<option value={receipt.exportId}>
					{receipt.fileName}{receipt.exportedAt ? ` (${formatDate(receipt.exportedAt)})` : ''}
				</option>
			{/each}
		</select>
	{:else if activeReceipt}
		<p class="truncate text-xs text-[var(--video-editor-muted)]">
			{activeReceipt.fileName}
		</p>
	{/if}
	<div class="flex items-center gap-1.5">
		<Input
			bind:ref={inputEl}
			class="h-7 flex-1 rounded px-2 font-mono text-xs tabular-nums"
			placeholder="26:30"
			aria-label={m.video_editor_go_to_older_export_time()}
			spellcheck="false"
			autocomplete="off"
			bind:value={draft}
			oninput={() => (note = '')}
			onkeydown={onKeydown}
		/>
		<Button
			size="sm"
			variant="outline"
			class="h-7 px-2 text-xs [@media(pointer:coarse)]:h-11"
			onclick={submit}
		>
			{m.video_editor_go_to_time_go()}
		</Button>
	</div>
	{#if note}
		<p class="text-xs text-[var(--video-editor-muted)]" role="status" data-older-export-note>
			{note}
		</p>
	{/if}
</div>
