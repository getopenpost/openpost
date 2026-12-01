<!--
	One applied motion preset: its name (click to jump to it), the curve and the length of the
	motion it created, and Remove. Easing and length rewrite every key the preset made.
-->
<script lang="ts">
	import { ControlRow, NumberControl } from '#lib/components/editor-density/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import type { EditorCommandArguments } from '#lib/video-editor/commands/types.ts';
	import type { EasingConfig, EasingType } from '#lib/video-editor/project/types.ts';
	import type { AnimationKeyframeApplication } from '#lib/video-editor/timeline/actions/keyframes.ts';
	import EasingCurve from '../keyframe-editor/easing-curve.svelte';
	import EasingPopover from '../keyframe-editor/easing-popover.svelte';
	import { easingLabel } from '../keyframe-editor/easing-labels';

	let {
		application,
		itemIds,
		fps,
		onjump,
		onremove,
		onedit
	}: {
		application: AnimationKeyframeApplication;
		itemIds: readonly string[];
		fps: number;
		onjump: (frame: number) => void;
		onremove: () => void;
		onedit: () => void;
	} = $props();

	let easingAnchor = $state<HTMLButtonElement | null>(null);
	let easingOpen = $state(false);
	const seconds = $derived((application.lastFrame - application.firstFrame) / Math.max(1, fps));
	const curveLabel = $derived(
		application.mixedEasing ? m.video_editor_motion_easing_mixed() : easingLabel(application.easing)
	);

	function retime(args: EditorCommandArguments): void {
		void editorCommands
			.invoke('motion.retimePreset', {
				itemIds: [...itemIds],
				applicationId: application.applicationId,
				...args
			})
			.then((result) => {
				if (result.ok) onedit();
			});
	}

	function applyEasing(easing: EasingType, config?: EasingConfig): void {
		const bezier = config?.bezier;
		retime(
			bezier
				? { easing, bezier: { x1: bezier.x1, y1: bezier.y1, x2: bezier.x2, y2: bezier.y2 } }
				: { easing }
		);
	}
</script>

<div class="flex flex-col gap-0.5 py-1" data-motion-applied={application.applicationId}>
	<div class="flex min-w-0 items-center gap-1">
		<Tip label={m.video_editor_motion_jump({ name: application.presetName })}>
			{#snippet trigger(props)}
				<button
					{...props}
					type="button"
					class="min-w-0 flex-1 truncate rounded px-0.5 text-start text-xs font-medium hover:text-[var(--video-editor-primary)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
					onclick={() => onjump(application.firstFrame)}
				>
					{application.presetName}
				</button>
			{/snippet}
		</Tip>
		<button
			type="button"
			class="shrink-0 rounded px-1.5 py-0.5 text-xs text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11"
			aria-label={m.video_editor_motion_layer_remove_named({ name: application.presetName })}
			onclick={onremove}
		>
			{m.video_editor_motion_layer_remove()}
		</button>
	</div>
	{#if application.segmentCount > 0}
		<ControlRow label={m.video_editor_motion_easing()} affordances={false}>
			<button
				bind:this={easingAnchor}
				type="button"
				class="flex h-[var(--editor-22,22px)] min-w-0 flex-1 items-center gap-1.5 rounded border border-[var(--video-editor-border)] bg-[var(--video-editor-control)] px-1.5 text-xs hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11"
				aria-haspopup="dialog"
				aria-expanded={easingOpen}
				aria-label={m.video_editor_motion_easing_named({
					name: application.presetName,
					easing: curveLabel
				})}
				onclick={() => (easingOpen = !easingOpen)}
			>
				<EasingCurve
					easing={application.easing}
					config={application.easingConfig}
					width={22}
					height={14}
					class="shrink-0"
				/>
				<span class="truncate">{curveLabel}</span>
			</button>
		</ControlRow>
		<NumberControl
			label={m.video_editor_motion_length()}
			value={seconds}
			min={1 / Math.max(1, fps)}
			max={60}
			step={1 / Math.max(1, fps)}
			precision={2}
			unit="s"
			slider={false}
			oncommit={(value) => retime({ durationSeconds: value })}
		/>
	{/if}
</div>

{#if easingOpen && easingAnchor}
	<EasingPopover
		anchor={easingAnchor}
		easing={application.easing}
		config={application.easingConfig}
		segmentCount={application.segmentCount}
		onapply={applyEasing}
		onclose={() => (easingOpen = false)}
	/>
{/if}
