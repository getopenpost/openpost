<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import {
		areaBetween,
		isMarkableArea,
		type FeedbackArea,
		type FeedbackShot
	} from '#lib/feedback-capture.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	interface Props {
		shot: FeedbackShot;
		onMark: (area: FeedbackArea | null) => void;
		onSkip: () => void;
		onCancel: () => void;
	}

	let { shot, onMark, onSkip, onCancel }: Props = $props();

	let dialog = $state<HTMLDialogElement>();
	let drag = $state<{ start: { x: number; y: number }; now: { x: number; y: number } } | null>(
		null
	);
	const box = $derived(drag ? areaBetween(drag.start, drag.now, shot) : null);

	// A modal <dialog> sits above every other layer, keeps the keyboard inside,
	// and turns Escape into a cancel event.
	$effect(() => {
		if (dialog && !dialog.open) dialog.showModal();
	});

	function point(event: PointerEvent) {
		return { x: event.clientX, y: event.clientY };
	}

	function onpointerdown(event: PointerEvent & { currentTarget: HTMLDialogElement }) {
		if (event.button !== 0 || event.target !== event.currentTarget) return;
		event.currentTarget.setPointerCapture(event.pointerId);
		drag = { start: point(event), now: point(event) };
	}

	function onpointerup(event: PointerEvent) {
		if (!drag) return;
		const area = areaBetween(drag.start, point(event), shot);
		drag = null;
		if (isMarkableArea(area)) onMark(area);
	}
</script>

<dialog
	bind:this={dialog}
	aria-label={m.feedback_mark_label()}
	data-feedback-ignore
	class="fixed inset-0 m-0 h-dvh max-h-none w-dvw max-w-none cursor-crosshair touch-none overflow-hidden border-0 bg-transparent p-0 outline-none select-none backdrop:bg-transparent"
	oncancel={(event) => {
		event.preventDefault();
		onCancel();
	}}
	{onpointerdown}
	onpointermove={(event) => {
		if (drag) drag = { ...drag, now: point(event) };
	}}
	{onpointerup}
	onpointercancel={() => (drag = null)}
>
	<img
		src={shot.url}
		alt=""
		draggable="false"
		class="pointer-events-none absolute start-0 top-0 max-w-none"
		style:width="{shot.width}px"
		style:height="{shot.height}px"
	/>
	{#if box}
		<!-- The marked area stays bright; its spread shadow dims the rest. -->
		<div
			class="pointer-events-none absolute rounded-[2px] shadow-[0_0_0_200vmax_var(--scrim)] outline-3 outline-destructive"
			style:left="{box.x}px"
			style:top="{box.y}px"
			style:width="{box.width}px"
			style:height="{box.height}px"
		></div>
	{:else}
		<div class="pointer-events-none absolute inset-0 bg-scrim"></div>
	{/if}
	<div
		class={[
			'absolute start-1/2 top-4 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 cursor-default flex-wrap items-center justify-center gap-2 rounded-xl border bg-popover p-2 text-popover-foreground shadow-lg transition-opacity motion-reduce:transition-none sm:rounded-full sm:py-1 sm:ps-4 sm:pe-1 rtl:translate-x-1/2',
			box && 'pointer-events-none opacity-0'
		]}
	>
		<p class="flex-1 text-sm max-sm:basis-[calc(100%-3.5rem)] max-sm:ps-1 sm:flex-auto">
			{m.feedback_mark_hint()}
		</p>
		<Button
			type="button"
			variant="outline"
			size="sm"
			class="max-sm:order-last"
			onclick={() => onMark(null)}
		>
			{m.feedback_mark_whole_page()}
		</Button>
		<Button type="button" variant="outline" size="sm" class="max-sm:order-last" onclick={onSkip}>
			{m.feedback_screenshot_skip()}
		</Button>
		<Button
			type="button"
			variant="ghost"
			size="icon-sm"
			aria-label={m.common_cancel()}
			onclick={onCancel}
		>
			<ThemeIcon role="close" class="size-4" />
		</Button>
	</div>
</dialog>
