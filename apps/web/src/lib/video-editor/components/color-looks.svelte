<script lang="ts">
	/**
	 * Looks: built-in and saved grades as thumbnails of the target clip,
	 * rendered with the real GPU stack when the popover opens. Applying a
	 * look replaces the clip's grade; the current grade can be saved as one.
	 */
	import { Tip } from '@openpost/ui/components/tooltip';
	import { onDestroy } from 'svelte';
	import * as Popover from '@openpost/ui/components/popover';
	import { Input } from '@openpost/ui/components/input';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import {
		readBlob,
		mediaThumbnailPath,
		getWorkspaceRoot
	} from '@openpost/editor-shared/workspace';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { replaceColorGradeEffects } from '#lib/video-editor/timeline/actions/effects.ts';
	import {
		lookWhiteBalanceInPrimaries,
		snapshotColorGrade,
		type GradeEffectSnapshot
	} from '#lib/video-editor/effects/color-grade.ts';
	import { getGpuEffectDefaultParams } from '#lib/video-editor/effects/gpu/registry.ts';
	import {
		loadColorGradePresets,
		persistColorGradePresets,
		removeColorGradePreset,
		saveColorGradePreset,
		type ColorGradePreset
	} from '#lib/video-editor/effects/color-grade-presets.ts';
	import { renderColorGradeTile } from '#lib/video-editor/effects/color-grade-tile-renderer.ts';
	import { colorPreviewStore } from '#lib/video-editor/effects/color-preview-store.svelte.ts';
	import { resolveColorGradeThumbnailTreatment } from '#lib/video-editor/effects/color-grade-thumbnail.ts';
	import {
		EDITOR_COLOR_GRADE_PRESETS,
		editorColorGradePresetLabel
	} from '#lib/editor-color-grade/presets.ts';
	import { defaultEditorColorGradeAdjustments } from '#lib/editor-color-grade/model.ts';
	import { editorColorGradeAdjustmentsToEffects } from '#lib/editor-color-grade/image-grade.ts';
	import type { ItemEffect } from '#lib/video-editor/effects/types.ts';

	let {
		itemId,
		targetItemIds,
		onedit,
		onstatus
	}: {
		itemId: string | null;
		/** Editable clips a look applies to. */
		targetItemIds: readonly string[];
		onedit: () => void;
		onstatus: (message: string) => void;
	} = $props();

	interface Look {
		id: string;
		name: string;
		effects: GradeEffectSnapshot[];
		saved?: ColorGradePreset;
	}

	let open = $state(false);
	let saved = $state.raw<ColorGradePreset[]>([]);
	let saveName = $state('');
	let baseUrl = $state<string | null>(null);
	let tileUrls = $state.raw<Record<string, string>>({});
	let renderGeneration = 0;

	const item = $derived(itemId ? timelineStore.itemById.get(itemId) : undefined);
	const currentGrade = $derived(snapshotColorGrade(item?.effects));
	const looks = $derived<Look[]>([
		...EDITOR_COLOR_GRADE_PRESETS.map((preset) => ({
			id: `builtin:${preset.id}`,
			name: editorColorGradePresetLabel(preset.id),
			effects: lookWhiteBalanceInPrimaries(
				editorColorGradeAdjustmentsToEffects({
					...defaultEditorColorGradeAdjustments(),
					...preset.adjustments
				}).map((effect) => ({ ...effect, enabled: true })),
				getGpuEffectDefaultParams('gpu-color-wheels')
			)
		})),
		...saved.map((preset) => ({
			id: `saved:${preset.id}`,
			name: preset.name,
			effects: preset.effects,
			saved: preset
		}))
	]);

	function asItemEffects(effects: readonly GradeEffectSnapshot[]): ItemEffect[] {
		return effects.map((effect, index) => ({
			id: `look-${index}`,
			type: 'gpu' as const,
			effectId: effect.effectId,
			params: { ...effect.params },
			enabled: effect.enabled
		}));
	}

	function releaseTiles(): void {
		for (const url of Object.values(tileUrls)) URL.revokeObjectURL(url);
		tileUrls = {};
	}

	/** The frame under the playhead, so each look previews this shot rather than the file's poster. */
	async function captureFrame(id: string): Promise<string | null> {
		const image = await colorPreviewStore.requestFrameCapture(id);
		if (!image) return null;
		const canvas = document.createElement('canvas');
		canvas.width = image.width;
		canvas.height = image.height;
		canvas.getContext('2d')?.putImageData(image, 0, 0);
		const blob = await new Promise<Blob | null>((resolve) =>
			canvas.toBlob(resolve, 'image/jpeg', 0.85)
		);
		return blob ? URL.createObjectURL(blob) : null;
	}

	async function loadBase(): Promise<string | null> {
		const id = item?.id;
		const captured = id ? await captureFrame(id).catch(() => null) : null;
		if (captured) return captured;
		const mediaId = item?.mediaId;
		const root = getWorkspaceRoot();
		if (!mediaId || !root) return null;
		const blob = await readBlob(root, mediaThumbnailPath(mediaId)).catch(() => null);
		return blob ? URL.createObjectURL(blob) : null;
	}

	async function renderTiles(): Promise<void> {
		const generation = ++renderGeneration;
		if (baseUrl) URL.revokeObjectURL(baseUrl);
		releaseTiles();
		baseUrl = await loadBase();
		if (!baseUrl || generation !== renderGeneration) return;
		const next: Record<string, string> = {};
		for (const look of looks) {
			const effects = look.effects
				.filter((effect) => effect.enabled)
				.map((effect) => ({ effectId: effect.effectId, params: { ...effect.params } }));
			const blob = await renderColorGradeTile(baseUrl, effects, 192);
			if (generation !== renderGeneration) return;
			if (blob) next[look.id] = URL.createObjectURL(blob);
		}
		tileUrls = next;
	}

	function onOpenChange(next: boolean): void {
		open = next;
		if (!next) {
			renderGeneration += 1;
			return;
		}
		saved = loadColorGradePresets();
		void renderTiles();
	}

	function apply(look: Look): void {
		if (targetItemIds.length === 0 || !replaceColorGradeEffects(targetItemIds, look.effects))
			return;
		onstatus(m.video_editor_color_preset_applied({ name: look.name }));
		onedit();
	}

	function saveCurrent(): void {
		const next = saveColorGradePreset(saved, saveName, currentGrade);
		if (next === saved) return;
		if (!persistColorGradePresets(next)) {
			onstatus(m.video_editor_color_preset_save_failed());
			return;
		}
		saved = next;
		onstatus(m.video_editor_color_preset_saved({ name: saveName.trim() }));
		saveName = '';
		void renderTiles();
	}

	function remove(preset: ColorGradePreset): void {
		const next = removeColorGradePreset(saved, preset.id);
		if (!persistColorGradePresets(next)) {
			onstatus(m.video_editor_color_preset_delete_failed());
			return;
		}
		saved = next;
		onstatus(m.video_editor_color_preset_deleted({ name: preset.name }));
	}

	onDestroy(() => {
		renderGeneration += 1;
		releaseTiles();
		if (baseUrl) URL.revokeObjectURL(baseUrl);
	});
</script>

<Popover.Root {open} {onOpenChange}>
	<Popover.Trigger class="dock-action" disabled={!item} data-color-looks-trigger>
		{m.video_editor_color_looks()}
		<ThemeIcon role="chevron-down" class="size-3" />
	</Popover.Trigger>
	<Popover.Content
		side="bottom"
		align="end"
		class="video-editor-theme w-[24rem] max-w-[calc(100vw-1rem)] rounded-lg border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] p-2 text-[var(--video-editor-text)]"
		data-color-looks
	>
		<div class="grid grid-cols-3 gap-2">
			{#each looks as look (look.id)}
				{@const treatment = resolveColorGradeThumbnailTreatment(asItemEffects(look.effects))}
				<div class="look">
					<Tip label={look.name}>
						{#snippet trigger(props)}
							<button
								{...props}
								type="button"
								class="look-button"
								disabled={targetItemIds.length === 0}
								onclick={() => apply(look)}
								data-color-look={look.id}
							>
								<span class="look-thumb">
									{#if tileUrls[look.id] || baseUrl}
										<img
											src={tileUrls[look.id] ?? baseUrl}
											alt=""
											style:filter={!tileUrls[look.id] && treatment.hasGrade
												? treatment.filter
												: undefined}
										/>
									{/if}
								</span>
								<span class="look-name">{look.name}</span>
							</button>
						{/snippet}
					</Tip>
					{#if look.saved}
						{@const preset = look.saved}
						<button
							type="button"
							class="look-delete"
							aria-label={m.video_editor_color_delete_look({ name: look.name })}
							onclick={() => remove(preset)}
						>
							<ThemeIcon role="close" class="size-3" />
						</button>
					{/if}
				</div>
			{/each}
		</div>
		<div class="mt-2 flex gap-1 border-t border-[var(--video-editor-border)] pt-2">
			<Input
				class="h-7 min-w-0 flex-1 rounded border border-[var(--video-editor-border)] bg-[var(--video-editor-field)] px-2 text-[12px] shadow-none"
				bind:value={saveName}
				placeholder={m.video_editor_color_preset_name()}
				aria-label={m.video_editor_color_preset_name()}
				onkeydown={(event) => {
					if (event.key === 'Enter') saveCurrent();
				}}
			/>
			<button
				type="button"
				class="dock-action"
				disabled={!saveName.trim() || currentGrade.length === 0}
				onclick={saveCurrent}
			>
				{m.video_editor_color_save_look()}
			</button>
		</div>
	</Popover.Content>
</Popover.Root>

<style>
	.look {
		position: relative;
	}
	.look-button {
		display: flex;
		width: 100%;
		flex-direction: column;
		gap: 0.25rem;
		border-radius: 0.375rem;
		padding: 0.25rem;
		text-align: start;
	}
	.look-button:hover:not(:disabled) {
		background: var(--video-editor-control-hover);
	}
	.look-button:focus-visible {
		outline: 2px solid var(--video-editor-focus);
	}
	.look-thumb {
		display: block;
		aspect-ratio: 16 / 9;
		overflow: hidden;
		border-radius: 0.25rem;
		background: var(--video-editor-scope-bg);
	}
	.look-thumb img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.look-name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12px;
	}
	.look-delete {
		position: absolute;
		inset-inline-end: 0.375rem;
		top: 0.375rem;
		display: grid;
		width: 1.25rem;
		height: 1.25rem;
		place-items: center;
		border-radius: 0.25rem;
		background: var(--video-editor-overlay);
		color: var(--video-editor-overlay-text);
		opacity: 0;
	}
	.look:hover .look-delete,
	.look-delete:focus-visible {
		opacity: 1;
	}
	/* Touch has no hover, so a saved look keeps its delete button in view. */
	@media (pointer: coarse) {
		.look-delete {
			inset-inline-end: 0;
			top: 0;
			width: 2.75rem;
			height: 2.75rem;
			opacity: 1;
			background: transparent;
			filter: drop-shadow(0 0 2px var(--video-editor-overlay));
		}
	}
</style>
