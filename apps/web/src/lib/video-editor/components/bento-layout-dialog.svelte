<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import type { MediaMetadata } from '@openpost/editor-shared/media';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import ColorPicker from '@openpost/ui/components/color-picker';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Input } from '@openpost/ui/components/input';
	import * as Select from '@openpost/ui/components/select';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { editorCommands } from '../commands/registry.ts';
	import {
		parseCommandReceiptIds,
		type LayoutApplyCommandArgs
	} from '../commands/layout-commands.ts';
	import { demoLayout, demoLayouts, roles } from '../demo/demo-layout.ts';
	import { loadMediaThumbnail } from '../media/media-thumbnail-source.ts';
	import { mediaPool } from '../media/pool.svelte.ts';
	import { ThumbnailUrlCache } from '../media/thumbnail-url-cache.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { transitionsStore } from '#lib/video-editor/timeline/actions/transitions-store.svelte.ts';
	import {
		eligibleBentoItemIds,
		isVisualMedia,
		splitScreenDurationFrames
	} from '#lib/video-editor/timeline/actions/bento-layout.ts';
	import {
		bentoSourceSize,
		buildBentoTransitionChains,
		computeLayoutCells,
		isSideFillPreset,
		hasCanvasAspectMismatch,
		type BentoLayoutConfig,
		type BentoLayoutPreset,
		type LayoutCellOption,
		type LayoutFitMode,
		type LayoutFocusPoint
	} from '#lib/video-editor/timeline/bento-layout.ts';
	import {
		loadBentoPresets,
		saveBentoPresets,
		type CustomBentoPreset
	} from '#lib/video-editor/timeline/bento-presets.ts';
	import { focusPointFromCrop } from '#lib/video-editor/preview/on-canvas-tools.ts';
	import LayoutPresetIcon from './layout-preset-icon.svelte';

	interface BuiltInPreset {
		id: string;
		preset: BentoLayoutPreset;
		label: () => string;
		wideOnly?: boolean;
	}

	interface SlotEntry {
		id: string;
		mediaId?: string;
		label: string;
		sourceWidth: number;
		sourceHeight: number;
		hasAudio: boolean;
		chain?: string[];
	}

	const MAIN_PRESETS: BuiltInPreset[] = [
		{ id: 'side-by-side', preset: 'side-by-side', label: m.video_editor_bento_row },
		{ id: 'stacked', preset: 'stacked', label: m.video_editor_bento_column },
		{ id: 'three-row', preset: 'three-row', label: m.video_editor_layout_three_row },
		{
			id: 'one-big-two-small',
			preset: 'one-big-two-small',
			label: m.video_editor_layout_one_big_two_small
		},
		{ id: 'grid-4', preset: 'grid-4', label: m.video_editor_layout_grid_4 },
		{
			id: 'vertical-beside-wide',
			preset: 'vertical-beside-wide',
			label: m.video_editor_layout_vertical_beside_wide
		},
		{
			id: 'two-vertical',
			preset: 'two-vertical',
			label: m.video_editor_layout_two_vertical,
			wideOnly: true
		},
		{
			id: 'three-vertical',
			preset: 'three-vertical',
			label: m.video_editor_layout_three_vertical,
			wideOnly: true
		}
	];

	const PIP_PRESETS: BuiltInPreset[] = [
		{ id: 'pip-tl', preset: 'pip-tl', label: m.video_editor_corner_pin_top_left },
		{ id: 'pip-tr', preset: 'pip-tr', label: m.video_editor_corner_pin_top_right },
		{ id: 'pip-bl', preset: 'pip-bl', label: m.video_editor_corner_pin_bottom_left },
		{ id: 'pip-br', preset: 'pip-br', label: m.video_editor_corner_pin_bottom_right }
	];

	const SIDE_FILL_PRESETS: BuiltInPreset[] = [
		{
			id: 'side-fill-blur',
			preset: 'side-fill-blur',
			label: m.video_editor_layout_fill_sides_blur
		},
		{
			id: 'side-fill-color',
			preset: 'side-fill-color',
			label: m.video_editor_layout_fill_sides_color
		},
		{ id: 'side-fill-clip', preset: 'side-fill-clip', label: m.video_editor_layout_fill_sides_clip }
	];

	let {
		open = $bindable(false),
		itemIds = [],
		mediaIds = [],
		canvasWidth = 1920,
		canvasHeight = 1080,
		onapplied = () => {}
	}: {
		open?: boolean;
		itemIds?: string[];
		mediaIds?: string[];
		canvasWidth?: number;
		canvasHeight?: number;
		onapplied?: (ids: string[]) => void;
	} = $props();

	let selectedKey = $state('builtin:side-by-side');
	let gap = $state(0);
	let padding = $state(0);
	let cornerRadius = $state(0);
	let defaultFit = $state<LayoutFitMode>('fill');
	let cellOptions = $state<Record<string, LayoutCellOption>>({});
	let slots = $state<SlotEntry[]>([]);
	let activeSlotId = $state<string | null>(null);
	let customPresets = $state<CustomBentoPreset[]>([]);
	let savingPreset = $state(false);
	let presetName = $state('');
	let durationMode = $state<'shortest' | 'custom'>('shortest');
	let customSeconds = $state(5);
	let soundFrom = $state<string>('__auto__');
	let backgroundColor = $state('#111111');
	let sideMediaId = $state('');
	let shrink = $state(true);
	let initializedSignature = '';

	const placingMedia = $derived(mediaIds.length > 0);
	const eligibleIds = $derived(placingMedia ? [] : eligibleBentoItemIds(itemIds));
	const itemsById = $derived(timelineStore.itemById);
	const isVerticalCanvas = $derived(canvasHeight > canvasWidth);
	const visibleMainPresets = $derived(
		MAIN_PRESETS.filter((entry) => !entry.wideOnly || !isVerticalCanvas)
	);
	const sideClipChoices = $derived(
		mediaPool.mediaList.filter(
			(media) => isVisualMedia(media) && !slots.some((slot) => slot.id === media.id)
		)
	);
	const showSideFill = $derived(
		slots.length === 1 &&
			hasCanvasAspectMismatch(
				slots[0]!.sourceWidth,
				slots[0]!.sourceHeight,
				canvasWidth,
				canvasHeight
			)
	);
	const demo = $derived(
		placingMedia ? undefined : demoLayouts.find((key) => selectedKey === 'demo:' + key)
	);
	const pair = $derived(
		placingMedia
			? { screen: undefined, camera: undefined }
			: roles(
					timelineStore.items.filter((i) => eligibleIds.includes(i.id)),
					(i) => (i.mediaId ? mediaPool.get(i.mediaId)?.capture?.kind : undefined)
				)
	);
	const demoLabels = [
		m.demo_clean,
		m.demo_pad,
		m.demo_pair,
		m.demo_round,
		m.demo_split,
		m.demo_portrait
	];
	const portraitDemo = $derived(demo?.startsWith('portrait') && canvasWidth >= canvasHeight);
	const width = $derived(portraitDemo ? canvasHeight : canvasWidth);
	const height = $derived(portraitDemo ? Math.round((width * 16) / 9) : canvasHeight);
	const config = $derived.by(resolveConfig);

	const previewSlots = $derived.by((): SlotEntry[] => {
		if (config.preset === 'side-fill-clip' && slots.length === 1 && sideMediaId) {
			const side = mediaPool.get(sideMediaId);
			if (side) {
				return [
					...slots,
					{
						id: side.id,
						mediaId: side.id,
						label: side.fileName,
						sourceWidth: side.width || canvasWidth,
						sourceHeight: side.height || canvasHeight,
						hasAudio: Boolean(side.hasAudio || side.audioCodec)
					}
				];
			}
		}
		return slots;
	});

	let thumbnailUrls = $state<Record<string, string>>({});
	const thumbnails = new ThumbnailUrlCache(loadMediaThumbnail, (id, url) => {
		if (url) thumbnailUrls[id] = url;
		else delete thumbnailUrls[id];
	});
	$effect(() => {
		const revision = mediaPool.thumbnailRevision;
		const ids = open ? previewSlots.flatMap((slot) => slot.mediaId ?? []) : [];
		untrack(() => thumbnails.sync(ids, revision));
	});
	onDestroy(() => thumbnails.dispose());

	const previewCells = $derived.by(() => {
		if (demo && pair.screen) {
			const map = new Map<
				string,
				{
					cell: { x: number; y: number; width: number; height: number };
					fit: LayoutFitMode;
					focus: LayoutFocusPoint;
					cropped: boolean;
					cornerRadius: number;
				}
			>();
			for (const entry of demoLayout(demo, width, height, pair.screen, pair.camera, shrink)) {
				const t = entry.patch.transform;
				if (!t?.width || !t.height) continue;
				map.set(entry.id, {
					cell: {
						x: width / 2 + (t.x ?? 0) - t.width / 2,
						y: height / 2 + (t.y ?? 0) - t.height / 2,
						width: t.width,
						height: t.height
					},
					fit: 'fill',
					focus: { x: 0.5, y: 0.5 },
					cropped: false,
					cornerRadius: t.cornerRadius ?? 0
				});
			}
			return map;
		}
		const cells = computeLayoutCells(
			previewSlots.map((slot) => ({
				id: slot.id,
				sourceWidth: slot.sourceWidth,
				sourceHeight: slot.sourceHeight
			})),
			width,
			height,
			config
		);
		const map = new Map<
			string,
			{
				cell: { x: number; y: number; width: number; height: number };
				fit: LayoutFitMode;
				focus: LayoutFocusPoint;
				cropped: boolean;
				cornerRadius: number;
			}
		>();
		for (const [id, result] of cells) {
			const t = result.transform;
			const drawW = t.width ?? result.cell.width;
			const drawH = t.height ?? result.cell.height;
			map.set(id, {
				cell: {
					x: width / 2 + (t.x ?? 0) - drawW / 2,
					y: height / 2 + (t.y ?? 0) - drawH / 2,
					width: drawW,
					height: drawH
				},
				fit: result.fit,
				focus: result.focus,
				cropped: Boolean(
					result.crop &&
					(result.crop.left + result.crop.right > 0.001 ||
						result.crop.top + result.crop.bottom > 0.001)
				),
				cornerRadius: t.cornerRadius ?? 0
			});
		}
		return map;
	});

	const shortestSeconds = $derived.by(() => {
		if (!placingMedia) return 0;
		const mediaList = slots
			.map((slot) => mediaPool.get(slot.id))
			.filter((entry): entry is MediaMetadata => entry !== undefined);
		const frames = splitScreenDurationFrames(mediaList, timelineStore.fps);
		return Math.round((frames / timelineStore.fps) * 10) / 10;
	});

	const audioSlots = $derived(slots.filter((slot) => slot.hasAudio));

	const canApply = $derived.by(() => {
		if (demo) return true;
		if (config.preset === 'side-fill-blur' || config.preset === 'side-fill-color') {
			return slots.length >= 1;
		}
		if (config.preset === 'side-fill-clip') {
			return slots.length >= 2 || (slots.length === 1 && sideMediaId.length > 0);
		}
		return slots.length >= 2;
	});

	function buildInitialSlots(): SlotEntry[] {
		if (placingMedia) {
			return mediaIds
				.map((id) => mediaPool.get(id))
				.filter((media): media is MediaMetadata => media !== undefined && isVisualMedia(media))
				.map((media) => ({
					id: media.id,
					mediaId: media.id,
					label: media.fileName,
					sourceWidth: media.width || canvasWidth,
					sourceHeight: media.height || canvasHeight,
					hasAudio: Boolean(media.hasAudio || media.audioCodec)
				}));
		}
		const chains = buildBentoTransitionChains(eligibleIds, transitionsStore.list);
		return chains.flatMap((chain) => {
			const rep = itemsById.get(chain[0] ?? '');
			if (!rep) return [];
			const media = rep.mediaId ? mediaPool.get(rep.mediaId) : undefined;
			const size = bentoSourceSize(rep, canvasWidth, canvasHeight, media);
			return [
				{
					id: rep.id,
					mediaId: rep.mediaId,
					label: chain.map((id) => itemsById.get(id)?.label ?? id.slice(0, 6)).join(' + '),
					sourceWidth: size.sourceWidth,
					sourceHeight: size.sourceHeight,
					hasAudio: Boolean(
						rep.type === 'video' &&
						!rep.audioDetached &&
						(!media || media.hasAudio || media.audioCodec)
					),
					chain
				}
			];
		});
	}

	function pickInitialPreset(initial: SlotEntry[]): string {
		if (initial.length === 1) {
			const only = initial[0]!;
			if (hasCanvasAspectMismatch(only.sourceWidth, only.sourceHeight, canvasWidth, canvasHeight)) {
				return 'builtin:side-fill-blur';
			}
			return 'builtin:side-by-side';
		}
		if (initial.length === 2) {
			const aspects = initial.map((slot) => slot.sourceWidth / Math.max(1, slot.sourceHeight));
			const hasPortrait = aspects.some((a) => a < 0.95);
			const hasWide = aspects.some((a) => a >= 0.95);
			if (hasPortrait && hasWide) return 'builtin:vertical-beside-wide';
			return 'builtin:side-by-side';
		}
		if (initial.length === 3) return 'builtin:three-row';
		return 'builtin:grid-4';
	}

	$effect(() => {
		if (!open) {
			initializedSignature = '';
			return;
		}
		const signature = JSON.stringify({
			placingMedia,
			ids: placingMedia ? mediaIds : eligibleIds,
			transitions: placingMedia
				? []
				: transitionsStore.list.map((t) => [t.id, t.fromItemId, t.toItemId])
		});
		if (signature === initializedSignature) return;
		initializedSignature = signature;

		const initialSlots = buildInitialSlots();
		slots = initialSlots;
		activeSlotId = initialSlots[0]?.id ?? null;
		selectedKey = pickInitialPreset(initialSlots);
		gap = 0;
		padding = 0;
		cornerRadius = 0;
		defaultFit = 'fill';
		const initialCells: Record<string, LayoutCellOption> = {};
		if (!placingMedia) {
			for (const slot of initialSlots) {
				const item = itemsById.get(slot.id);
				if (item?.crop?.refit) {
					initialCells[slot.id] = { fit: 'fill', focus: focusPointFromCrop(item.crop) };
				}
			}
		}
		cellOptions = initialCells;
		customPresets = loadBentoPresets();
		savingPreset = false;
		presetName = '';
		durationMode = 'shortest';
		customSeconds = 5;
		soundFrom = placingMedia ? (initialSlots.find((slot) => slot.hasAudio)?.id ?? 'none') : 'keep';
		backgroundColor = '#111111';
		sideMediaId =
			mediaPool.mediaList.find(
				(media) => isVisualMedia(media) && !initialSlots.some((slot) => slot.id === media.id)
			)?.id ?? '';
	});

	function resolveConfig(): BentoLayoutConfig {
		const safeGap = Math.max(0, Math.min(500, Number(gap) || 0));
		const safePadding = Math.max(0, Math.min(500, Number(padding) || 0));
		const safeRadius = Math.max(0, Math.min(500, Number(cornerRadius) || 0));
		const cells: LayoutCellOption[] = slots.map((slot) => {
			const override = cellOptions[slot.id];
			return {
				fit: override?.fit ?? defaultFit,
				focus: override?.focus ?? { x: 0.5, y: 0.5 }
			};
		});
		if (selectedKey.startsWith('custom:')) {
			const preset = customPresets.find(
				(candidate) => candidate.id === selectedKey.slice('custom:'.length)
			);
			if (preset) {
				return {
					...preset,
					gap: safeGap,
					padding: safePadding,
					cornerRadius: safeRadius,
					fit: defaultFit,
					cells
				};
			}
		}
		const key = selectedKey.slice('builtin:'.length);
		const preset =
			[...MAIN_PRESETS, ...PIP_PRESETS, ...SIDE_FILL_PRESETS].find(
				(candidate) => candidate.id === key
			)?.preset ?? 'side-by-side';
		return {
			preset,
			gap: safeGap,
			padding: safePadding,
			cornerRadius: safeRadius,
			fit: defaultFit,
			cells
		};
	}

	function selectBuiltIn(id: string): void {
		selectedKey = `builtin:${id}`;
	}

	function selectCustom(preset: CustomBentoPreset): void {
		selectedKey = `custom:${preset.id}`;
		gap = preset.gap ?? 0;
		padding = preset.padding ?? 0;
		cornerRadius = preset.cornerRadius ?? 0;
		if (preset.fit) defaultFit = preset.fit;
	}

	function moveSlot(from: number, to: number): void {
		if (from === to || from < 0 || to < 0 || from >= slots.length || to >= slots.length) return;
		const next = [...slots];
		[next[from], next[to]] = [next[to]!, next[from]!];
		slots = next;
	}

	function toggleSlotFit(slotId: string): void {
		const current = cellOptions[slotId]?.fit ?? defaultFit;
		const nextFit: LayoutFitMode = current === 'fill' ? 'fit' : 'fill';
		cellOptions = {
			...cellOptions,
			[slotId]: { ...cellOptions[slotId], fit: nextFit }
		};
	}

	function updateSlotFocus(slotId: string, focus: LayoutFocusPoint): void {
		const clamped = {
			x: Math.min(1, Math.max(0, focus.x)),
			y: Math.min(1, Math.max(0, focus.y))
		};
		cellOptions = {
			...cellOptions,
			[slotId]: {
				...cellOptions[slotId],
				fit: cellOptions[slotId]?.fit ?? defaultFit,
				focus: clamped
			}
		};
	}

	function startFocusDrag(event: PointerEvent, slotId: string): void {
		activeSlotId = slotId;
		const info = previewCells.get(slotId);
		if (!info || info.fit !== 'fill' || !info.cropped) return;
		const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
		if (!target) return;
		const rect = target.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return;
		event.preventDefault();
		const startX = event.clientX;
		const startY = event.clientY;
		const startFocus = { ...info.focus };
		const move = (next: PointerEvent) => {
			const dx = (next.clientX - startX) / rect.width;
			const dy = (next.clientY - startY) / rect.height;
			// Dragging the picture right/down moves the focus point toward the left/top edge.
			updateSlotFocus(slotId, { x: startFocus.x - dx, y: startFocus.y - dy });
		};
		const end = () => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', end);
			window.removeEventListener('pointercancel', end);
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', end);
		window.addEventListener('pointercancel', end);
	}

	function cellKeydown(event: KeyboardEvent, slotId: string): void {
		const info = previewCells.get(slotId);
		if (!info || info.fit !== 'fill' || !info.cropped) return;
		if (event.key === 'Home') {
			event.preventDefault();
			updateSlotFocus(slotId, { x: 0.5, y: 0.5 });
			return;
		}
		const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
		const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
		if (!dx && !dy) return;
		event.preventDefault();
		const step = event.shiftKey ? 0.1 : 0.04;
		updateSlotFocus(slotId, {
			x: info.focus.x - dx * step,
			y: info.focus.y - dy * step
		});
	}

	function savePreset(): void {
		const name = presetName.trim();
		if (!name) return;
		const preset: CustomBentoPreset = {
			id: crypto.randomUUID(),
			name: name.slice(0, 80),
			preset: config.preset,
			gap: config.gap,
			padding: config.padding,
			cornerRadius: config.cornerRadius,
			fit: config.fit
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
		if (selectedKey === `custom:${id}`) selectedKey = 'builtin:side-by-side';
	}

	async function applyLayout(): Promise<void> {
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

		const resolvedSound =
			soundFrom === '__auto__'
				? placingMedia
					? 0
					: 'keep'
				: soundFrom === 'none' || soundFrom === 'keep'
					? soundFrom
					: soundFrom;

		const payload: LayoutApplyCommandArgs = {
			layout: config.preset,
			gap: config.gap ?? 0,
			padding: config.padding ?? 0,
			cornerRadius: config.cornerRadius ?? 0,
			fit: config.fit ?? 'fill',
			cells: config.cells ? [...config.cells] : undefined,
			soundFrom: resolvedSound
		};
		if (placingMedia) {
			payload.media = slots.map((slot) => slot.id);
			if (durationMode === 'custom') {
				payload.seconds = Math.max(0.2, Number(customSeconds) || 5);
			}
		} else {
			payload.itemIds = eligibleIds;
			payload.orderedChains = slots.map((slot) => slot.chain ?? [slot.id]);
		}
		if (config.preset === 'side-fill-color') {
			payload.backgroundColor = backgroundColor;
		}
		if (config.preset === 'side-fill-clip' && slots.length === 1 && sideMediaId) {
			payload.sideMedia = sideMediaId;
		}

		const result = await editorCommands.invoke('layout.apply', payload);
		if (result.ok) {
			onapplied(parseCommandReceiptIds(result));
			open = false;
		}
	}

	function previewStyle(slotId: string): string {
		const info = previewCells.get(slotId);
		if (!info) return 'display:none';
		const { cell, cornerRadius: radius } = info;
		const left = (cell.x / width) * 100;
		const top = (cell.y / height) * 100;
		const w = (cell.width / width) * 100;
		const h = (cell.height / height) * 100;
		const radiusPct =
			radius > 0
				? Math.min(50, (radius / Math.max(1, Math.min(cell.width, cell.height))) * 100)
				: 0;
		return `left:${left}%;top:${top}%;width:${w}%;height:${h}%;border-radius:${radiusPct}%`;
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		class="video-editor-theme flex max-h-[min(92dvh,42rem)] w-[calc(100%-1rem)] max-w-2xl flex-col gap-0 overflow-hidden border-border bg-popover p-0 text-popover-foreground shadow-2xl sm:max-w-4xl"
		data-density="editor"
	>
		<Dialog.Header class="border-b border-border px-4 py-3 pe-12">
			<Dialog.Title class="text-base">
				{placingMedia ? m.video_editor_layout_add_split_screen() : m.video_editor_bento_title()}
			</Dialog.Title>
			<Dialog.Description class="sr-only">
				{m.video_editor_bento_description({ count: slots.length })}
			</Dialog.Description>
		</Dialog.Header>

		<div
			class="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-4 md:grid-cols-[minmax(0,1fr)_22.5rem]"
		>
			<div class="min-w-0 space-y-2.5 self-start">
				<div
					class="editor-protected-surface relative mx-auto w-full overflow-hidden rounded-lg border border-[var(--canvas-grid)] bg-[var(--canvas-pasteboard)]"
					data-editor-protected="bento-layout-preview"
					style={`aspect-ratio:${Math.max(1, width)}/${Math.max(1, height)};max-width:min(100%,calc(22rem*${Math.max(1, width) / Math.max(1, height)}))`}
					role="group"
					aria-label={m.video_editor_bento_preview()}
				>
					{#if config.preset === 'side-fill-color'}
						<div
							class="pointer-events-none absolute inset-0"
							style:background-color={backgroundColor}
						></div>
					{:else if config.preset === 'side-fill-blur'}
						{@const backdrop = thumbnailUrls[previewSlots[0]?.mediaId ?? '']}
						<div
							class="pointer-events-none absolute inset-0 overflow-hidden bg-[color-mix(in_oklch,var(--canvas-selection)_24%,var(--canvas-pasteboard))]"
						>
							{#if backdrop}
								<img src={backdrop} alt="" class="size-full scale-110 object-cover blur-md" />
							{/if}
						</div>
					{/if}
					{#each previewSlots as slot, index (slot.id)}
						{@const info = previewCells.get(slot.id)}
						{@const picture = thumbnailUrls[slot.mediaId ?? '']}
						<button
							type="button"
							class="absolute flex min-h-6 min-w-6 items-start justify-start overflow-hidden border border-[var(--canvas-selection)] bg-[color-mix(in_oklch,var(--canvas-selection)_68%,var(--canvas-pasteboard))] p-1.5 text-xs font-medium text-[var(--editor-protected-glyph)] shadow-sm focus-visible:z-20 focus-visible:outline-2 focus-visible:outline-[var(--canvas-handle)] {info?.cropped &&
							info.fit === 'fill'
								? 'cursor-grab active:cursor-grabbing'
								: 'cursor-pointer'} {activeSlotId === slot.id ? 'z-10 ring-1 ring-white/70' : ''}"
							style={previewStyle(slot.id)}
							aria-label={`${index + 1}. ${slot.label}`}
							onpointerdown={(event) => startFocusDrag(event, slot.id)}
							onkeydown={(event) => cellKeydown(event, slot.id)}
						>
							{#if picture}
								<img
									src={picture}
									alt=""
									draggable="false"
									class="pointer-events-none absolute inset-0 size-full {info?.fit === 'fit'
										? 'object-contain'
										: 'object-cover'}"
									style:object-position={info
										? `${info.focus.x * 100}% ${info.focus.y * 100}%`
										: undefined}
								/>
							{/if}
							<span
								class="relative max-w-full truncate rounded bg-black/60 px-1 py-0.5 text-[11px] leading-none text-white"
								>{index + 1}. {slot.label}</span
							>
						</button>
					{/each}
				</div>

				{#if !demo && !isSideFillPreset(config.preset)}
					<div class="flex flex-wrap items-center justify-between gap-2 text-xs">
						<span class="text-muted-foreground">{m.video_editor_layout_focus_hint()}</span>
						<div
							class="inline-flex rounded-md border border-border bg-muted p-0.5"
							role="group"
							aria-label={m.video_editor_layout_cell_sizing()}
						>
							<button
								type="button"
								class="h-6 rounded px-2 text-xs focus-visible:outline-2 focus-visible:outline-ring data-[active=true]:bg-selection data-[active=true]:text-selection-foreground [@media(pointer:coarse)]:min-h-11"
								data-active={defaultFit === 'fill'}
								aria-pressed={defaultFit === 'fill'}
								onclick={() => {
									defaultFit = 'fill';
									cellOptions = {};
								}}
							>
								{m.video_editor_frame_fill()}
							</button>
							<button
								type="button"
								class="h-6 rounded px-2 text-xs focus-visible:outline-2 focus-visible:outline-ring data-[active=true]:bg-selection data-[active=true]:text-selection-foreground [@media(pointer:coarse)]:min-h-11"
								data-active={defaultFit === 'fit'}
								aria-pressed={defaultFit === 'fit'}
								onclick={() => {
									defaultFit = 'fit';
									cellOptions = {};
								}}
							>
								{m.video_editor_frame_fit()}
							</button>
						</div>
					</div>
				{/if}

				{#if !placingMedia && !demo}
					<p class="text-xs text-muted-foreground">
						{m.video_editor_bento_motion_warning()}
					</p>
				{/if}
			</div>

			<div class="min-w-0 space-y-3">
				{#if pair.screen}
					<div class="space-y-1.5">
						<h3 class="text-xs font-medium">{m.demo_layout()}</h3>
						<div class="flex flex-wrap gap-1">
							{#each demoLayouts as key, index (key)}
								{#if pair.camera || !['screen-camera', 'round-camera', 'portrait-split'].includes(key)}
									<Button
										size="sm"
										variant={demo === key ? 'secondary' : 'outline'}
										aria-pressed={demo === key}
										onclick={() => (selectedKey = 'demo:' + key)}>{demoLabels[index]!()}</Button
									>
								{/if}
							{/each}
						</div>
						{#if pair.camera && (demo === 'round-camera' || demo === 'screen-camera')}
							<label
								class="flex min-h-9 items-center gap-2 text-xs [@media(pointer:coarse)]:min-h-11"
								><Checkbox bind:checked={shrink} />{m.demo_shrink()}</label
							>
						{/if}
					</div>
				{/if}

				{#if showSideFill}
					<section class="space-y-1.5" aria-label={m.video_editor_layout_fill_sides()}>
						<h3 class="text-xs font-medium">{m.video_editor_layout_fill_sides()}</h3>
						<div class="grid grid-cols-3 gap-1.5">
							{#each SIDE_FILL_PRESETS as preset (preset.id)}
								<button
									type="button"
									class="flex flex-col items-center gap-1 rounded-md border border-border px-1.5 py-2 text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring data-[active=true]:border-selection data-[active=true]:bg-selection data-[active=true]:text-selection-foreground [@media(pointer:coarse)]:min-h-11"
									data-active={selectedKey === `builtin:${preset.id}`}
									aria-pressed={selectedKey === `builtin:${preset.id}`}
									onclick={() => selectBuiltIn(preset.id)}
								>
									<LayoutPresetIcon preset={preset.preset} vertical={isVerticalCanvas} />
									<span class="truncate">{preset.label()}</span>
								</button>
							{/each}
						</div>
						{#if config.preset === 'side-fill-color'}
							<div class="flex items-center justify-between gap-2 text-xs">
								<span class="text-muted-foreground">{m.video_editor_layout_side_color()}</span>
								<ColorPicker
									label={m.video_editor_layout_side_color()}
									value={backgroundColor}
									variant="swatch"
									onChange={(value: string) => (backgroundColor = value)}
								/>
							</div>
						{:else if config.preset === 'side-fill-clip'}
							<div class="space-y-1 text-xs">
								<span class="block text-muted-foreground">{m.video_editor_layout_side_clip()}</span>
								<Select.Root
									type="single"
									value={sideMediaId}
									onValueChange={(value) => {
										if (value) sideMediaId = value;
									}}
								>
									<Select.Trigger
										aria-label={m.video_editor_layout_side_clip()}
										class="h-7! w-full! rounded-md! border-field-border! bg-field! px-2! text-xs! text-field-foreground!"
									>
										{mediaPool.get(sideMediaId)?.fileName ?? m.common_none()}
									</Select.Trigger>
									<Select.Content class="video-editor-theme">
										{#each sideClipChoices as media (media.id)}
											<Select.Item value={media.id}>{media.fileName}</Select.Item>
										{/each}
									</Select.Content>
								</Select.Root>
							</div>
						{/if}
					</section>
				{/if}

				{#if slots.length >= 2}
					<div
						class="grid grid-cols-2 gap-1.5"
						role="group"
						aria-label={m.video_editor_bento_title()}
					>
						{#each visibleMainPresets as preset (preset.id)}
							<button
								type="button"
								class="flex items-center gap-2 rounded-md border border-border px-2 py-1.5 text-start text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring data-[active=true]:border-selection data-[active=true]:bg-selection data-[active=true]:text-selection-foreground [@media(pointer:coarse)]:min-h-11"
								data-active={selectedKey === `builtin:${preset.id}`}
								aria-pressed={selectedKey === `builtin:${preset.id}`}
								onclick={() => selectBuiltIn(preset.id)}
							>
								<LayoutPresetIcon preset={preset.preset} vertical={isVerticalCanvas} />
								<span class="min-w-0 flex-1 truncate">{preset.label()}</span>
							</button>
						{/each}
					</div>

					<div class="space-y-1">
						<span class="block text-xs text-muted-foreground">{m.video_editor_bento_pip()}</span>
						<div
							class="grid grid-cols-4 gap-1.5"
							role="group"
							aria-label={m.video_editor_bento_pip()}
						>
							{#each PIP_PRESETS as preset (preset.id)}
								<button
									type="button"
									class="flex flex-col items-center gap-1 rounded-md border border-border px-1 py-1.5 text-[11px] hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring data-[active=true]:border-selection data-[active=true]:bg-selection data-[active=true]:text-selection-foreground [@media(pointer:coarse)]:min-h-11"
									data-active={selectedKey === `builtin:${preset.id}`}
									aria-pressed={selectedKey === `builtin:${preset.id}`}
									aria-label={`${m.video_editor_bento_pip()}: ${preset.label()}`}
									onclick={() => selectBuiltIn(preset.id)}
								>
									<LayoutPresetIcon preset={preset.preset} vertical={isVerticalCanvas} />
								</button>
							{/each}
						</div>
					</div>
				{/if}

				{#if customPresets.length > 0 && !demo}
					<div class="flex flex-wrap gap-1.5">
						{#each customPresets as preset (preset.id)}
							<div class="flex items-center rounded-md border border-border">
								<button
									type="button"
									class="h-6 rounded-s-md px-2 text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring data-[active=true]:bg-selection data-[active=true]:text-selection-foreground [@media(pointer:coarse)]:min-h-11"
									data-active={selectedKey === `custom:${preset.id}`}
									aria-pressed={selectedKey === `custom:${preset.id}`}
									onclick={() => selectCustom(preset)}
								>
									{preset.name}
								</button>
								<button
									type="button"
									class="flex size-6 items-center justify-center rounded-e-md text-muted-foreground hover:bg-destructive/15 hover:text-destructive focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:coarse)]:size-11"
									aria-label={m.video_editor_bento_delete_preset({ name: preset.name })}
									onclick={() => deletePreset(preset.id)}
								>
									<ThemeIcon role="delete" class="size-3.5" />
								</button>
							</div>
						{/each}
					</div>
				{/if}

				{#if !demo}
					{#if slots.length >= 2}
						<section aria-labelledby="bento-order-title">
							<h3 id="bento-order-title" class="text-xs font-medium">
								{m.video_editor_bento_order()}
							</h3>
							<div class="mt-1 grid gap-1">
								{#each slots as slot, index (slot.id)}
									{@const slotFit = cellOptions[slot.id]?.fit ?? defaultFit}
									<div class="flex min-w-0 items-center gap-1 rounded bg-muted p-1 ps-2">
										<span class="min-w-0 flex-1 truncate text-xs">{index + 1}. {slot.label}</span>
										<button
											type="button"
											class="h-5 rounded border border-border bg-background px-1.5 text-[11px] hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:coarse)]:min-h-11"
											onclick={() => toggleSlotFit(slot.id)}
										>
											{slotFit === 'fill'
												? m.video_editor_frame_fill()
												: m.video_editor_frame_fit()}
										</button>
										<button
											type="button"
											class="flex size-[22px] items-center justify-center rounded hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-30 [@media(pointer:coarse)]:size-11"
											disabled={index === 0}
											aria-label={m.video_editor_bento_move_earlier({ name: slot.label })}
											onclick={() => moveSlot(index, index - 1)}
										>
											<ThemeIcon role="chevron-up" class="size-3.5" />
										</button>
										<button
											type="button"
											class="flex size-[22px] items-center justify-center rounded hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-30 [@media(pointer:coarse)]:size-11"
											disabled={index === slots.length - 1}
											aria-label={m.video_editor_bento_move_later({ name: slot.label })}
											onclick={() => moveSlot(index, index + 1)}
										>
											<ThemeIcon role="chevron-down" class="size-3.5" />
										</button>
									</div>
								{/each}
							</div>
						</section>
					{/if}

					{#if placingMedia}
						<div class="grid grid-cols-2 gap-2">
							<div class="space-y-1 text-xs">
								<span class="block text-muted-foreground">{m.common_duration()}</span>
								<Select.Root
									type="single"
									value={durationMode}
									onValueChange={(value) => {
										if (value === 'shortest' || value === 'custom') durationMode = value;
									}}
								>
									<Select.Trigger
										aria-label={m.common_duration()}
										class="h-7! w-full! rounded-md! border-field-border! bg-field! px-2! text-xs! text-field-foreground!"
									>
										{durationMode === 'shortest'
											? `${m.video_editor_layout_duration_shortest()} (${shortestSeconds}s)`
											: m.video_editor_layout_duration_custom()}
									</Select.Trigger>
									<Select.Content class="video-editor-theme">
										<Select.Item value="shortest">
											{m.video_editor_layout_duration_shortest()} ({shortestSeconds}s)
										</Select.Item>
										<Select.Item value="custom">
											{m.video_editor_layout_duration_custom()}
										</Select.Item>
									</Select.Content>
								</Select.Root>
							</div>
							{#if durationMode === 'custom'}
								<label class="space-y-1 text-xs">
									<span class="text-muted-foreground">{m.video_editor_timer_seconds()}</span>
									<Input
										type="number"
										min="0.5"
										max="3600"
										step="0.5"
										bind:value={customSeconds}
										class="h-7 tabular-nums"
									/>
								</label>
							{/if}
						</div>
					{/if}

					{#if audioSlots.length > 0 && slots.length >= 2}
						<div class="space-y-1 text-xs">
							<span class="block text-muted-foreground">{m.video_editor_layout_sound_from()}</span>
							<Select.Root
								type="single"
								value={soundFrom}
								onValueChange={(value) => {
									if (value) soundFrom = value;
								}}
							>
								<Select.Trigger
									aria-label={m.video_editor_layout_sound_from()}
									class="h-7! w-full! rounded-md! border-field-border! bg-field! px-2! text-xs! text-field-foreground!"
								>
									{soundFrom === 'keep'
										? m.video_editor_layout_sound_keep()
										: soundFrom === 'none'
											? m.video_editor_layout_sound_mute_all()
											: (slots.find((slot) => slot.id === soundFrom)?.label ??
												audioSlots[0]?.label ??
												m.video_editor_layout_sound_mute_all())}
								</Select.Trigger>
								<Select.Content class="video-editor-theme">
									{#if !placingMedia}
										<Select.Item value="keep">{m.video_editor_layout_sound_keep()}</Select.Item>
									{/if}
									{#each audioSlots as slot (slot.id)}
										<Select.Item value={slot.id}>{slot.label}</Select.Item>
									{/each}
									<Select.Item value="none">{m.video_editor_layout_sound_mute_all()}</Select.Item>
								</Select.Content>
							</Select.Root>
						</div>
					{/if}

					<div class="grid grid-cols-3 gap-2">
						<label class="space-y-1 text-xs">
							<span class="text-muted-foreground">{m.video_editor_bento_gap()}</span>
							<Input type="number" min="0" max="500" bind:value={gap} class="h-7 tabular-nums" />
						</label>
						<label class="space-y-1 text-xs">
							<span class="text-muted-foreground">{m.video_editor_bento_padding()}</span>
							<Input
								type="number"
								min="0"
								max="500"
								bind:value={padding}
								class="h-7 tabular-nums"
							/>
						</label>
						<label class="space-y-1 text-xs">
							<span class="text-muted-foreground">{m.common_corner_radius()}</span>
							<Input
								type="number"
								min="0"
								max="500"
								bind:value={cornerRadius}
								class="h-7 tabular-nums"
							/>
						</label>
					</div>
				{/if}

				{#if savingPreset && !demo}
					<div class="flex items-end gap-2">
						<label class="min-w-0 flex-1 space-y-1 text-xs">
							<span class="text-muted-foreground">{m.common_preset_name()}</span>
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
			class="flex-row flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 sm:justify-between"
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
				<Button disabled={!canApply} onclick={applyLayout}>
					{m.video_editor_bento_apply()}
				</Button>
			</div>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
