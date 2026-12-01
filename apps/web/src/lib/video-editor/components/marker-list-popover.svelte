<script lang="ts">
	import { mergeProps } from 'bits-ui';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { formatShortcutBinding } from '@openpost/editor-shared/settings';
	import { keyboardShortcuts } from '#lib/video-editor/settings/keyboard-shortcuts.svelte.ts';
	import * as Popover from '#lib/components/ui/popover/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatTimelinePreviewTimecode } from '#lib/video-editor/preview/timeline-preview-scrub.ts';
	import { clearAllMarkers, removeMarker } from '#lib/video-editor/timeline/actions/items.ts';
	import {
		markerAfter,
		markerBefore,
		markerDisplayName
	} from '#lib/video-editor/timeline/markers.ts';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import type { TimelineMarker } from '#lib/video-editor/project/types.ts';
	import { ThemeIcon, ProtectedIcon } from '#lib/themes/icons/index.ts';

	let {
		onselect,
		onedit
	}: {
		onselect: (marker: TimelineMarker) => void;
		onedit: () => void;
	} = $props();

	let open = $state(false);
	const sortedMarkers = $derived(
		[...timelineStore.markers].sort(
			(left, right) => left.frame - right.frame || left.id.localeCompare(right.id)
		)
	);

	function markerName(marker: TimelineMarker, index: number): string {
		return markerDisplayName(marker, index, (number) => m.video_editor_marker_number({ number }));
	}

	function chooseMarker(marker: TimelineMarker): void {
		onselect(marker);
		open = false;
	}

	function deleteMarker(markerId: string): void {
		if (!timelineStore.markers.some((marker) => marker.id === markerId)) return;
		removeMarker(markerId);
		onedit();
	}

	function clearMarkers(): void {
		if (!clearAllMarkers()) return;
		onedit();
		open = false;
	}

	const hasPrevious = $derived(!!markerBefore(timelineStore.markers, timelineStore.currentFrame));
	const hasNext = $derived(!!markerAfter(timelineStore.markers, timelineStore.currentFrame));
</script>

{#snippet stepMarker(
	props: Record<string, unknown>,
	label: string,
	disabled: boolean,
	command: string,
	icon: 'chevron-left' | 'chevron-right'
)}
	<Button
		{...props}
		type="button"
		variant="ghost"
		size="icon"
		class="size-7 rounded [@media(pointer:coarse)]:size-11"
		aria-label={label}
		{disabled}
		onclick={() => void editorCommands.invoke(command)}
	>
		<ThemeIcon role={icon} class="size-3.5" />
	</Button>
{/snippet}

<Popover.Root bind:open>
	<Popover.Trigger>
		{#snippet child({ props: popoverProps })}
			<Tip label={m.video_editor_marker_list()}>
				{#snippet trigger(tipProps)}
					<Button
						{...mergeProps(popoverProps, tipProps)}
						type="button"
						variant="ghost"
						size="icon"
						class="relative size-7 rounded [@media(pointer:coarse)]:size-11"
						aria-label={m.video_editor_marker_list_count({ count: timelineStore.markers.length })}
					>
						<ThemeIcon role="menu" class="size-3.5" />
						{#if timelineStore.markers.length > 0}
							<span
								class="absolute -end-0.5 -top-0.5 min-w-3.5 rounded-full bg-selection px-0.5 text-center text-[8px] leading-3.5 font-semibold text-selection-foreground"
								aria-hidden="true"
							>
								{timelineStore.markers.length > 99 ? '99+' : timelineStore.markers.length}
							</span>
						{/if}
					</Button>
				{/snippet}
			</Tip>
		{/snippet}
	</Popover.Trigger>
	<Popover.Content
		align="start"
		side="top"
		class="video-editor-theme w-72 max-w-[calc(100vw-1rem)] border-border bg-popover p-0 text-popover-foreground"
	>
		<div class="flex items-center justify-between border-b border-border px-3 py-2">
			<div>
				<p class="text-xs font-semibold">{m.video_editor_marker_list()}</p>
				<p class="text-[10px] text-[var(--video-editor-muted)]">
					{m.video_editor_marker_list_count({ count: timelineStore.markers.length })}
				</p>
			</div>
			<div class="flex items-center gap-0.5">
				<Tip
					label={hasPrevious
						? m.video_editor_previous_marker()
						: m.video_editor_no_previous_marker()}
					shortcut={hasPrevious
						? formatShortcutBinding(keyboardShortcuts.bindings.PREVIOUS_MARKER)
						: ''}
				>
					{#snippet trigger(props)}
						{#if hasPrevious}
							{@render stepMarker(
								props,
								m.video_editor_previous_marker(),
								false,
								'marker.previous',
								'chevron-left'
							)}
						{:else}
							<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
							<span {...props} class="inline-flex" tabindex="0">
								{@render stepMarker(
									{},
									m.video_editor_previous_marker(),
									true,
									'marker.previous',
									'chevron-left'
								)}
							</span>
						{/if}
					{/snippet}
				</Tip>
				<Tip
					label={hasNext ? m.video_editor_next_marker() : m.video_editor_no_next_marker()}
					shortcut={hasNext ? formatShortcutBinding(keyboardShortcuts.bindings.NEXT_MARKER) : ''}
				>
					{#snippet trigger(props)}
						{#if hasNext}
							{@render stepMarker(
								props,
								m.video_editor_next_marker(),
								false,
								'marker.next',
								'chevron-right'
							)}
						{:else}
							<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
							<span {...props} class="inline-flex" tabindex="0">
								{@render stepMarker(
									{},
									m.video_editor_next_marker(),
									true,
									'marker.next',
									'chevron-right'
								)}
							</span>
						{/if}
					{/snippet}
				</Tip>
			</div>
		</div>

		{#if sortedMarkers.length === 0}
			<div class="px-4 py-5 text-center">
				<p class="text-xs font-medium">{m.video_editor_marker_list_empty()}</p>
			</div>
		{:else}
			<div class="max-h-64 overflow-y-auto p-1.5">
				{#each sortedMarkers as marker, index (marker.id)}
					{@const name = markerName(marker, index)}
					<div
						class="group flex min-h-9 items-stretch rounded-md"
						class:bg-selection={timelineStore.selectedMarkerId === marker.id}
					>
						<Tip label={name} side="left">
							{#snippet trigger(props)}
								<button
									{...props}
									type="button"
									class="flex min-w-0 flex-1 items-center gap-2 rounded-s-md px-2 text-start hover:bg-accent focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:coarse)]:min-h-11"
									aria-pressed={timelineStore.selectedMarkerId === marker.id}
									onclick={() => chooseMarker(marker)}
								>
									<span
										class="size-2.5 shrink-0 rounded-full border border-[var(--canvas-pasteboard)]/25"
										style={`background:${marker.color}`}
										aria-hidden="true"
									></span>
									<span class="min-w-0 flex-1 truncate text-xs">{name}</span>
									<span class="shrink-0 font-mono text-[10px] text-[var(--video-editor-muted)]">
										{formatTimelinePreviewTimecode(marker.frame, timelineStore.fps)}
									</span>
								</button>
							{/snippet}
						</Tip>
						<Tip label={m.video_editor_marker_list_remove({ name })} side="right">
							{#snippet trigger(props)}
								<button
									{...props}
									type="button"
									class="grid w-8 shrink-0 place-items-center rounded-e-md text-muted-foreground opacity-70 hover:bg-destructive/10 hover:text-destructive focus-visible:z-10 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-destructive [@media(pointer:coarse)]:w-11"
									aria-label={m.video_editor_marker_list_remove({ name })}
									onclick={() => deleteMarker(marker.id)}
								>
									<ThemeIcon role="delete" class="size-3.5" />
								</button>
							{/snippet}
						</Tip>
					</div>
				{/each}
			</div>
			<div class="border-t border-border p-2">
				<Button
					type="button"
					variant="ghost"
					size="sm"
					class="w-full justify-center text-destructive hover:bg-destructive/10 hover:text-destructive"
					onclick={clearMarkers}
				>
					{m.video_editor_marker_list_clear()}
				</Button>
			</div>
		{/if}
	</Popover.Content>
</Popover.Root>
