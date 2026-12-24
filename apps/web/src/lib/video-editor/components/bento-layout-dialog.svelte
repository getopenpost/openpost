<script lang="ts">
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { editorCommands } from '../commands/registry.ts';
	import { demoLayout, demoLayouts, roles } from '../demo/demo-layout.ts';
	import { mediaPool } from '../media/pool.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { transitionsStore } from '#lib/video-editor/timeline/actions/transitions-store.svelte.ts';
	import {
		applyBentoLayout,
		eligibleBentoItemIds
	} from '#lib/video-editor/timeline/actions/bento-layout.ts';
	import {
		bentoSourceSize,
		buildBentoTransitionChains,
		computeBentoLayout,
		type BentoLayoutConfig,
		type BentoLayoutPreset
	} from '#lib/video-editor/timeline/bento-layout.ts';
	import {
		loadBentoPresets,
		saveBentoPresets,
		type CustomBentoPreset
	} from '#lib/video-editor/timeline/bento-presets.ts';

	interface BuiltInPreset {
		id: string;
		preset: BentoLayoutPreset;
		label: () => string;
		cols?: number;
		rows?: number;
	}

	const builtIns: BuiltInPreset[] = [
		{ id: 'auto', preset: 'auto', label: m.video_editor_bento_auto },
		{ id: 'row', preset: 'row', label: m.video_editor_bento_row },
		{ id: 'column', preset: 'column', label: m.video_editor_bento_column },
		{ id: 'pip', preset: 'pip', label: m.video_editor_bento_pip },
		{
			id: 'focus-sidebar',
			preset: 'focus-sidebar',
			label: m.video_editor_bento_focus_sidebar
		},
		{ id: 'grid-2', preset: 'grid', cols: 2, rows: 2, label: m.video_editor_bento_grid_2 },
		{ id: 'grid-3', preset: 'grid', cols: 3, rows: 3, label: m.video_editor_bento_grid_3 }
	];

	let {
		open = $bindable(false),
		itemIds,
		canvasWidth = 1920,
		canvasHeight = 1080,
		onapplied = () => {}
	}: {
		open?: boolean;
		itemIds: string[];
		canvasWidth?: number;
		canvasHeight?: number;
		onapplied?: (ids: string[]) => void;
	} = $props();

	let selectedKey = $state('builtin:auto');
	let gap = $state(0);
	let padding = $state(0);
	let chainOrder = $state<string[][]>([]);
	let customPresets = $state<CustomBentoPreset[]>([]);
	let savingPreset = $state(false);
	let presetName = $state('');
	let draggedIndex = $state<number | null>(null);
	let initializedSignature = '';

	const eligibleIds = $derived(eligibleBentoItemIds(itemIds));
	const itemsById = $derived(timelineStore.itemById);
	const config = $derived.by(resolveConfig);
	let shrink = $state(true);
	const demo = $derived(demoLayouts.find((key) => selectedKey === 'demo:' + key));
	const pair = $derived(
		roles(
			timelineStore.items.filter((i) => eligibleIds.includes(i.id)),
			(i) => (i.mediaId ? mediaPool.get(i.mediaId)?.capture?.kind : undefined)
		)
	);
	const labels = [
		m.demo_clean,
		m.demo_pad,
		m.demo_pair,
		m.demo_round,
		m.demo_split,
		m.demo_portrait
	];
	const portrait = $derived(demo?.startsWith('portrait') && canvasWidth >= canvasHeight);
	const width = $derived(portrait ? canvasHeight : canvasWidth);
	const height = $derived(portrait ? Math.round((width * 16) / 9) : canvasHeight);
	const previewTransforms = $derived.by(() => {
		if (demo && pair.screen)
			return new Map(
				demoLayout(demo, width, height, pair.screen, pair.camera, shrink).map((u) => [
					u.id,
					u.patch.transform!
				])
			);
		const representatives = chainOrder.flatMap((chain) => {
			const item = itemsById.get(chain[0] ?? '');
			return item ? [{ id: item.id, ...bentoSourceSize(item, canvasWidth, canvasHeight) }] : [];
		});
		return computeBentoLayout(representatives, canvasWidth, canvasHeight, config);
	});

	$effect(() => {
		if (!open) return;
		const signature = JSON.stringify({
			ids: eligibleIds,
			transitions: transitionsStore.list.map((transition) => [
				transition.id,
				transition.fromItemId,
				transition.toItemId
			])
		});
		if (signature === initializedSignature) return;
		initializedSignature = signature;
		chainOrder = buildBentoTransitionChains(eligibleIds, transitionsStore.list);
		selectedKey = 'builtin:auto';
		gap = 0;
		padding = 0;
		customPresets = loadBentoPresets();
		savingPreset = false;
		presetName = '';
	});

	$effect(() => {
		if (!open) initializedSignature = '';
	});

	function resolveConfig(): BentoLayoutConfig {
		const safeGap = Math.max(0, Math.min(500, Number(gap) || 0));
		const safePadding = Math.max(0, Math.min(500, Number(padding) || 0));
		if (selectedKey.startsWith('custom:')) {
			const preset = customPresets.find(
				(candidate) => candidate.id === selectedKey.slice('custom:'.length)
			);
			if (preset) return { ...preset, gap: safeGap, padding: safePadding };
		}
		const preset =
			builtIns.find((candidate) => candidate.id === selectedKey.slice('builtin:'.length)) ??
			builtIns[0]!;
		return {
			preset: preset.preset,
			cols: preset.cols,
			rows: preset.rows,
			gap: safeGap,
			padding: safePadding
		};
	}

	function selectBuiltIn(preset: BuiltInPreset): void {
		selectedKey = `builtin:${preset.id}`;
	}

	function selectCustom(preset: CustomBentoPreset): void {
		selectedKey = `custom:${preset.id}`;
		gap = preset.gap ?? 0;
		padding = preset.padding ?? 0;
	}

	function chainName(chain: readonly string[]): string {
		return chain.map((id) => itemsById.get(id)?.label ?? id.slice(0, 6)).join(' + ');
	}

	function moveChain(from: number, to: number): void {
		if (from === to || from < 0 || to < 0 || from >= chainOrder.length || to >= chainOrder.length)
			return;
		const next = [...chainOrder];
		[next[from], next[to]] = [next[to]!, next[from]!];
		chainOrder = next;
	}

	function savePreset(): void {
		const name = presetName.trim();
		if (!name) return;
		const preset: CustomBentoPreset = {
			id: crypto.randomUUID(),
			name: name.slice(0, 80),
			...config
		};
		customPresets = [...customPresets, preset];
		saveBentoPresets(customPresets);
		selectCustom(preset);
		presetName = '';
		savingPreset = false;
	}

	function deletePreset(id: string): void {
		customPresets = customPresets.filter((preset) => preset.id !== id);
		saveBentoPresets(customPresets);
		if (selectedKey === `custom:${id}`) selectedKey = 'builtin:auto';
	}

	async function applyLayout() {
		if (demo) {
			const result = await editorCommands.invoke('demo.layout', {
				preset: demo,
				itemIds: eligibleIds,
				shrink
			});
			if (result.ok) {
				onapplied(eligibleIds);
				open = false;
			}
			return;
		}
		const applied = applyBentoLayout({
			itemIds: eligibleIds,
			canvasWidth,
			canvasHeight,
			config,
			orderedChains: chainOrder
		});
		if (applied.length < 2) return;
		onapplied(applied);
		open = false;
	}

	function previewStyle(id: string): string {
		const transform = previewTransforms.get(id);
		if (!transform?.width || !transform.height) return 'display:none';
		const left = ((width / 2 + (transform.x ?? 0) - transform.width / 2) / width) * 100;
		const top = ((height / 2 + (transform.y ?? 0) - transform.height / 2) / height) * 100;
		return `left:${left}%;top:${top}%;width:${(transform.width / width) * 100}%;height:${(transform.height / height) * 100}%`;
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		class="video-editor-theme flex max-h-[min(92dvh,40rem)] w-[calc(100%-1rem)] max-w-2xl flex-col gap-0 overflow-hidden border-border bg-popover p-0 text-popover-foreground shadow-2xl sm:max-w-4xl"
		data-density="editor"
	>
		<Dialog.Header class="border-b border-border px-4 py-3 pe-12">
			<Dialog.Title class="text-base">{m.video_editor_bento_title()}</Dialog.Title>
			<Dialog.Description class="sr-only">
				{m.video_editor_bento_description({ count: eligibleIds.length })}
			</Dialog.Description>
		</Dialog.Header>

		<div
			class="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-4 md:grid-cols-[minmax(0,1fr)_19rem]"
		>
			<div class="min-w-0 self-center">
				<div
					class="editor-protected-surface relative mx-auto w-full overflow-hidden rounded-lg border border-[var(--canvas-grid)] bg-[var(--canvas-pasteboard)]"
					data-editor-protected="bento-layout-preview"
					style={`aspect-ratio:${Math.max(1, width)}/${Math.max(1, height)};max-width:min(100%,calc(24rem*${Math.max(1, width) / Math.max(1, height)}))`}
					role="group"
					aria-label={m.video_editor_bento_preview()}
				>
					{#each chainOrder as chain, index (chain[0])}
						<button
							type="button"
							draggable="true"
							class="absolute flex min-h-6 min-w-6 cursor-grab items-center justify-center overflow-hidden rounded border border-[var(--canvas-selection)] bg-[color-mix(in_oklch,var(--canvas-selection)_68%,var(--canvas-pasteboard))] px-1 text-xs font-medium text-[var(--editor-protected-glyph)] shadow-sm focus-visible:z-20 focus-visible:outline-2 focus-visible:outline-[var(--canvas-handle)] active:cursor-grabbing"
							style={previewStyle(chain[0] ?? '')}
							aria-label={`${index + 1}. ${chainName(chain)}`}
							ondragstart={() => (draggedIndex = index)}
							ondragend={() => (draggedIndex = null)}
							ondragover={(event) => event.preventDefault()}
							ondrop={(event) => {
								event.preventDefault();
								if (draggedIndex !== null) moveChain(draggedIndex, index);
								draggedIndex = null;
							}}
						>
							<span class="truncate">{chainName(chain)}</span>
						</button>
					{/each}
				</div>

				<p class="mt-2 text-xs text-[var(--video-editor-muted)]">
					{m.video_editor_bento_motion_warning()}
				</p>
			</div>
			<div class="min-w-0 space-y-3">
				{#if pair.screen}
					<h3 class="text-xs font-medium">{m.demo_layout()}</h3>
					<div class="flex flex-wrap gap-1">
						{#each demoLayouts as key, index (key)}
							{#if pair.camera || !['screen-camera', 'round-camera', 'portrait-split'].includes(key)}
								<Button
									size="sm"
									variant={demo === key ? 'secondary' : 'outline'}
									aria-pressed={demo === key}
									onclick={() => (selectedKey = 'demo:' + key)}>{labels[index]()}</Button
								>
							{/if}
						{/each}
					</div>
					{#if pair.camera && (demo === 'round-camera' || demo === 'screen-camera')}
						<label class="flex min-h-11 items-center gap-2 text-xs"
							><Checkbox bind:checked={shrink} />{m.demo_shrink()}</label
						>
					{/if}
				{/if}
				<div class="flex flex-wrap gap-1.5" role="group" aria-label={m.video_editor_bento_title()}>
					{#each builtIns as preset (preset.id)}
						<button
							type="button"
							class="h-[25px] rounded-md border border-border px-2 text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring data-[active=true]:border-selection data-[active=true]:bg-selection data-[active=true]:text-selection-foreground [@media(pointer:coarse)]:min-h-11"
							data-active={selectedKey === `builtin:${preset.id}`}
							aria-pressed={selectedKey === `builtin:${preset.id}`}
							onclick={() => selectBuiltIn(preset)}
						>
							{preset.label()}
						</button>
					{/each}
					{#each customPresets as preset (preset.id)}
						<div class="flex items-center rounded-md border border-border">
							<button
								type="button"
								class="h-[25px] rounded-s-md px-2 text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring data-[active=true]:bg-selection data-[active=true]:text-selection-foreground [@media(pointer:coarse)]:min-h-11"
								data-active={selectedKey === `custom:${preset.id}`}
								aria-pressed={selectedKey === `custom:${preset.id}`}
								onclick={() => selectCustom(preset)}
							>
								{preset.name}
							</button>
							<button
								type="button"
								class="flex size-[25px] items-center justify-center rounded-e-md text-muted-foreground hover:bg-destructive/15 hover:text-destructive focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:coarse)]:size-11"
								aria-label={m.video_editor_bento_delete_preset({ name: preset.name })}
								onclick={() => deletePreset(preset.id)}
							>
								<ThemeIcon role="delete" class="size-3.5" />
							</button>
						</div>
					{/each}
				</div>

				{#if !demo}<div class="space-y-3">
						<section aria-labelledby="bento-order-title">
							<h3 id="bento-order-title" class="text-xs font-medium">
								{m.video_editor_bento_order()}
							</h3>
							<div class="mt-1.5 grid gap-1">
								{#each chainOrder as chain, index (chain[0])}
									<div class="flex min-w-0 items-center gap-1 rounded bg-muted p-1 ps-2">
										<span class="min-w-0 flex-1 truncate text-xs"
											>{index + 1}. {chainName(chain)}</span
										>
										<button
											type="button"
											class="flex size-[22px] items-center justify-center rounded hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-30 [@media(pointer:coarse)]:size-11"
											disabled={index === 0}
											aria-label={m.video_editor_bento_move_earlier({ name: chainName(chain) })}
											onclick={() => moveChain(index, index - 1)}
										>
											<ThemeIcon role="chevron-up" class="size-3.5" />
										</button>
										<button
											type="button"
											class="flex size-[22px] items-center justify-center rounded hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-30 [@media(pointer:coarse)]:size-11"
											disabled={index === chainOrder.length - 1}
											aria-label={m.video_editor_bento_move_later({ name: chainName(chain) })}
											onclick={() => moveChain(index, index + 1)}
										>
											<ThemeIcon role="chevron-down" class="size-3.5" />
										</button>
									</div>
								{/each}
							</div>
						</section>

						<div class="grid grid-cols-2 gap-2">
							<label class="space-y-1 text-xs">
								<span class="text-[var(--video-editor-muted)]">{m.video_editor_bento_gap()}</span>
								<Input type="number" min="0" max="500" bind:value={gap} class="h-[25px]" />
							</label>
							<label class="space-y-1 text-xs">
								<span class="text-[var(--video-editor-muted)]"
									>{m.video_editor_bento_padding()}</span
								>
								<Input type="number" min="0" max="500" bind:value={padding} class="h-[25px]" />
							</label>
						</div>
					</div>
				{/if}{#if savingPreset && !demo}
					<div class="flex items-end gap-2">
						<label class="min-w-0 flex-1 space-y-1 text-xs">
							<span class="text-[var(--video-editor-muted)]">{m.common_preset_name()}</span>
							<Input
								bind:value={presetName}
								maxlength={80}
								placeholder={m.video_editor_bento_preset_name_placeholder()}
								onkeydown={(event) => {
									if (event.key === 'Enter') savePreset();
									if (event.key === 'Escape') savingPreset = false;
								}}
							/>
						</label>
						<Button
							size="sm"
							variant="secondary"
							disabled={!presetName.trim()}
							onclick={savePreset}
						>
							{m.video_editor_bento_save_preset()}
						</Button>
					</div>
				{/if}
			</div>
		</div>

		<Dialog.Footer
			class="flex-row justify-between border-t border-border px-4 py-3 sm:justify-between"
		>
			<Button
				disabled={!!demo}
				variant="ghost"
				size="sm"
				onclick={() => (savingPreset = !savingPreset)}
			>
				{m.video_editor_bento_new_preset()}
			</Button>
			<div class="flex gap-2">
				<Button variant="outline" onclick={() => (open = false)}>
					{m.common_cancel()}
				</Button>
				<Button disabled={!demo && eligibleIds.length < 2} onclick={applyLayout}>
					{m.video_editor_bento_apply()}
				</Button>
			</div>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
