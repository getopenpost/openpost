<!--
	Transform parent: the selected clips follow another clip or a controller in
	the same sequence while keeping their current pose. Errors show under the row.
-->
<script lang="ts">
	import { HintButton, Section, SelectRow } from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { targetsLocked } from '#lib/video-editor/inspector/inspector-gestures.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import {
		detachTransformParent,
		setTransformParent,
		type SetTransformParentResult
	} from '#lib/video-editor/timeline/actions/transform-parenting.ts';
	import { executeAtomic } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';

	let {
		items,
		defaultOpen,
		onedit
	}: { items: TimelineItem[]; defaultOpen: boolean; onedit: () => void } = $props();

	const NONE = '';
	const locked = $derived(targetsLocked(items));
	const targetIds = $derived(new Set(items.map((item) => item.id)));
	const candidates = $derived(
		timelineStore.items.filter(
			(candidate) =>
				!targetIds.has(candidate.id) &&
				candidate.type !== 'audio' &&
				candidate.type !== 'adjustment'
		)
	);
	const value = $derived.by(() => {
		const parents = new Set(items.map((item) => item.transformParent?.parentItemId ?? NONE));
		return parents.size === 1 ? [...parents][0]! : null;
	});
	const summary = $derived(value ? timelineStore.itemById.get(value)?.label : undefined);
	let error = $state('');

	function message(reason: Exclude<SetTransformParentResult, { ok: true }>['reason']): string {
		if (reason === 'locked-child') return m.video_editor_motion_track_locked();
		if (reason === 'cycle') return m.video_editor_motion_parent_cycle();
		return m.video_editor_motion_parent_failed();
	}

	/** One undo entry for the whole selection. */
	function change(parentId: string): void {
		if (locked) return;
		error = '';
		const changed = executeAtomic('SET_TRANSFORM_PARENTS', () => {
			let any = false;
			for (const item of items) {
				if (!parentId) {
					any = detachTransformParent(item.id) || any;
					continue;
				}
				if (item.transformParent?.parentItemId === parentId) continue;
				const result = setTransformParent(item.id, parentId);
				if (result.ok) any = true;
				else error = message(result.reason);
			}
			return any;
		});
		if (changed) onedit();
	}
</script>

<Section id="inspector.parent" label={m.video_editor_motion_parent_title()} {summary} {defaultOpen}>
	{#snippet actions()}
		<HintButton
			label={m.video_editor_motion_parent_title()}
			hint={m.video_editor_motion_parent_description()}
		/>
	{/snippet}
	<div class="flex flex-col px-2.5">
		<SelectRow
			label={m.video_editor_motion_parent_label()}
			{value}
			defaultValue={NONE}
			disabled={locked}
			options={[
				{ value: NONE, label: m.video_editor_motion_parent_none() },
				...candidates.map((candidate) => ({
					value: candidate.id,
					label: candidate.label.trim() || m.video_editor_clip()
				}))
			]}
			onchange={change}
		/>
		{#if error}
			<p class="pb-1.5 text-xs text-[var(--video-editor-danger)]" role="alert">{error}</p>
		{/if}
	</div>
</Section>
