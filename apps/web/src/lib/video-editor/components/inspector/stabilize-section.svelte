<!-- Steady: clip stabilization with strength live preview, Keep still (tripod), and crop readout. -->
<script lang="ts">
	import { NumberControl, Section, SwitchRow } from '#lib/components/editor-density/index.ts';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import { editorCommands } from '../../commands/registry.ts';
	import { targetsLocked } from '../../inspector/inspector-gestures.ts';
	import { motionSession } from '../../motion/motion-session.svelte.ts';
	import {
		DEFAULT_STABILIZATION_STRENGTH,
		isStabilizationOutOfMeasuredRange,
		stabilizationPlanForClip
	} from '../../motion/stabilize-math.ts';
	import type { TimelineItem } from '../../project/types.ts';
	import { timelineStore } from '../../timeline/stores/timeline-store.svelte.ts';

	let {
		items,
		defaultOpen,
		onedit
	}: { items: TimelineItem[]; defaultOpen: boolean; onedit: () => void } = $props();

	const primary = $derived(items[0]!);
	const locked = $derived(targetsLocked(items));
	const busy = $derived(items.some((item) => motionSession.busyItemId === item.id));
	const enabled = $derived(primary.stabilization?.enabled === true);
	const previewOverride = $derived(
		motionSession.stabilizePreview?.itemId === primary.id ? motionSession.stabilizePreview : null
	);
	const strength = $derived(
		previewOverride?.strength ?? primary.stabilization?.strength ?? DEFAULT_STABILIZATION_STRENGTH
	);
	const lock = $derived(previewOverride?.lock ?? primary.stabilization?.lock ?? false);
	const plan = $derived(
		enabled ? stabilizationPlanForClip(primary, timelineStore.fps, { strength, lock }) : null
	);
	const outOfMeasuredRange = $derived(
		enabled && items.some((item) => isStabilizationOutOfMeasuredRange(item, timelineStore.fps))
	);
	const cropPercent = $derived(plan ? Math.round(plan.cropPercent) : 0);

	const summary = $derived.by(() => {
		if (!enabled) return undefined;
		if (lock) return m.motion_steady_locked_summary({ crop: cropPercent });
		return m.motion_steady_summary({
			strength: Math.round(strength * 100),
			crop: cropPercent
		});
	});

	let feedback = $state('');

	async function toggleEnabled(next: boolean): Promise<void> {
		feedback = '';
		const result = await editorCommands.invoke('clip.stabilize', {
			itemIds: items.map((item) => item.id),
			enabled: next,
			strength,
			lock
		});
		if (!result.ok) {
			if (!result.silent) feedback = result.message;
			return;
		}
		onedit();
	}

	async function commitSettings(nextStrength: number, nextLock: boolean): Promise<void> {
		motionSession.stabilizePreview = null;
		feedback = '';
		const result = await editorCommands.invoke('clip.stabilize', {
			itemIds: items.map((item) => item.id),
			enabled: true,
			strength: nextStrength,
			lock: nextLock
		});
		if (!result.ok && !result.silent) feedback = result.message;
		else if (result.ok) onedit();
	}

	$effect(() => {
		return () => {
			if (motionSession.stabilizePreview?.itemId === primary.id) {
				motionSession.stabilizePreview = null;
			}
			motionSession.showCropGuide = false;
		};
	});
</script>

<Section id="inspector.stabilize" label={m.motion_steady()} {summary} {defaultOpen}>
	<div class="flex flex-col gap-1 px-2.5 pb-2" data-testid="clip-stabilize-section">
		<SwitchRow
			label={m.motion_steady()}
			checked={enabled}
			disabled={locked || busy}
			onchange={(checked) => void toggleEnabled(checked)}
		/>
		{#if enabled}
			<NumberControl
				label={m.common_strength()}
				value={strength}
				defaultValue={DEFAULT_STABILIZATION_STRENGTH}
				min={0}
				max={1}
				step={0.01}
				displayScale={100}
				precision={0}
				unit="%"
				disabled={locked || busy}
				oninput={(next) => {
					motionSession.stabilizePreview = { itemId: primary.id, strength: next, lock };
				}}
				oncommit={(next) => void commitSettings(next, lock)}
				oncancel={() => {
					motionSession.stabilizePreview = null;
				}}
			/>
			<SwitchRow
				label={m.motion_steady_keep_still()}
				checked={lock}
				disabled={locked || busy}
				onchange={(next) => void commitSettings(strength, next)}
			/>
			<SwitchRow
				label={m.motion_steady_crop_guide()}
				checked={motionSession.showCropGuide}
				disabled={locked}
				onchange={(next) => {
					motionSession.showCropGuide = next;
				}}
			/>
			<p class="px-0.5 text-xs text-[var(--video-editor-muted)] tabular-nums">
				{m.motion_steady_crop_readout({ crop: cropPercent })}
			</p>
			{#if outOfMeasuredRange}
				<div class="flex items-center justify-between gap-2 px-0.5">
					<p class="text-xs text-warning" role="status">{m.motion_steady_out_of_range()}</p>
					<Button
						size="sm"
						variant="outline"
						disabled={locked || busy}
						onclick={() => void commitSettings(strength, lock)}
					>
						{m.motion_steady_measure_again()}
					</Button>
				</div>
			{/if}
			{#if plan?.status === 'already-steady'}
				<p class="px-0.5 text-xs text-[var(--video-editor-muted)]" role="status">
					{m.motion_steady_already_steady()}
				</p>
			{:else if plan?.status === 'limited'}
				<p class="px-0.5 text-xs text-warning" role="status">
					{m.motion_steady_limited({ crop: cropPercent })}
				</p>
			{:else if plan?.status === 'unable'}
				<p class="px-0.5 text-xs text-warning" role="alert">
					{m.motion_steady_unable()}
				</p>
			{/if}
		{/if}
		{#if feedback}
			<p class="px-0.5 text-xs text-destructive" role="alert">{feedback}</p>
		{/if}
	</div>
</Section>
