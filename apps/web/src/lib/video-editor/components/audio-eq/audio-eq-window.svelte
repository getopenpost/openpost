<!--
	The floating EQ window: portalled to the body, moved by its title bar,
	resized from its corner, closed with Esc or the close button (focus
	returns to the control that opened it).
-->
<script lang="ts">
	import { Portal } from 'bits-ui';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import type { EqTarget } from '#lib/video-editor/audio/eq-target.ts';
	import { eqWindow } from '#lib/video-editor/audio/eq-window.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import AudioEqEditor from './audio-eq-editor.svelte';

	let { target, onedit }: { target: EqTarget; onedit: () => void } = $props();

	const owner = $derived.by(() => {
		if (target.kind === 'master') return m.video_editor_mixer_master();
		if (target.kind === 'track') {
			return timelineStore.tracks.find((track) => track.id === target.trackId)?.name ?? '';
		}
		const first = timelineStore.itemById.get(target.itemIds[0] ?? '');
		return target.itemIds.length > 1
			? m.video_editor_items_selected({ count: target.itemIds.length })
			: (first?.label.trim() ?? '');
	});

	let panel = $state<HTMLElement | null>(null);
	// Start centred over the lower half of the window, clear of the inspector.
	let position = $state({
		x: Math.max(16, Math.round((window.innerWidth - Math.min(1040, window.innerWidth - 32)) / 2)),
		y: Math.max(16, Math.round(window.innerHeight * 0.28))
	});
	let drag: { pointerId: number; dx: number; dy: number } | null = null;

	function startMove(event: PointerEvent): void {
		if (event.button !== 0) return;
		if (event.target instanceof Element && event.target.closest('button')) return;
		drag = {
			pointerId: event.pointerId,
			dx: event.clientX - position.x,
			dy: event.clientY - position.y
		};
		if (event.currentTarget instanceof Element)
			event.currentTarget.setPointerCapture(event.pointerId);
	}

	function move(event: PointerEvent): void {
		if (!drag || drag.pointerId !== event.pointerId) return;
		const width = panel?.offsetWidth ?? 0;
		position = {
			x: Math.min(Math.max(8 - width + 80, event.clientX - drag.dx), window.innerWidth - 80),
			y: Math.min(Math.max(8, event.clientY - drag.dy), window.innerHeight - 40)
		};
	}

	function endMove(event: PointerEvent): void {
		if (drag?.pointerId === event.pointerId) drag = null;
	}

	function keydown(event: KeyboardEvent): void {
		if (event.key !== 'Escape' || event.defaultPrevented) return;
		event.preventDefault();
		event.stopPropagation();
		eqWindow.close();
	}

	function focusOnOpen(node: HTMLElement) {
		node.focus({ preventScroll: true });
	}
</script>

<Portal>
	<div
		bind:this={panel}
		class="video-editor-theme fixed z-50 flex max-h-[calc(100dvh-2rem)] max-w-[calc(100vw-1rem)] min-w-[22rem] resize flex-col overflow-hidden rounded-lg border border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] text-[var(--video-editor-text)] shadow-2xl"
		style:left={`${position.x}px`}
		style:top={`${position.y}px`}
		style:width="min(65rem, calc(100vw - 2rem))"
		style:height="min(36rem, calc(100dvh - 4rem))"
		data-density="editor"
		role="dialog"
		aria-modal="false"
		aria-label={m.video_editor_audio_eq_window_title({ name: owner })}
		tabindex="-1"
		data-audio-eq-window
		onkeydown={keydown}
		{@attach focusOnOpen}
	>
		<div
			class="flex h-8 shrink-0 cursor-move touch-none items-center gap-2 border-b border-[var(--video-editor-border)] ps-3 pe-1 select-none"
			onpointerdown={startMove}
			onpointermove={move}
			onpointerup={endMove}
			onpointercancel={endMove}
			role="presentation"
		>
			<h2 class="min-w-0 flex-1 truncate text-sm font-medium">
				{m.video_editor_audio_eq_window_title({ name: owner })}
			</h2>
			<Tip label={m.common_close()}>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class="grid size-7 place-items-center rounded text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
						aria-label={m.common_close()}
						onclick={() => eqWindow.close()}
					>
						<ThemeIcon role="close" class="size-4" />
					</button>
				{/snippet}
			</Tip>
		</div>
		<div class="min-h-0 flex-1 overflow-auto p-3">
			<AudioEqEditor {target} {onedit} curveClass="h-56" />
		</div>
	</div>
</Portal>
