<script lang="ts">
	import IconTooltip from './icon-tooltip.svelte';
	import { Button } from '@openpost/ui/components/button';
	import {
		ControlRow,
		SelectRow,
		SliderRow,
		SwitchRow
	} from '#lib/components/editor-density/index.ts';
	import MediaPreviewImage from '#lib/components/media-preview-image.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { defaultImageEditorPageGradient, imageEditorPageBackground } from '../document';
	import {
		gradientColorAt,
		normalizedGradientStops,
		orientImageEditorGradient,
		retargetImageEditorGradient
	} from '../gradient';
	import { normalizeHex } from '@openpost/ui/color';
	import { useImageEditor } from '../editor.svelte';
	import { imageEditorPageDimensions } from '../page-dimensions';
	import type {
		ImageEditorGradientType,
		ImageEditorGradientValue,
		ImageEditorPageBackground
	} from '../types';
	import ColorPicker from '@openpost/ui/components/color-picker';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { formatPercent } from '#lib/i18n.ts';

	let { onOpenMedia = () => undefined }: { onOpenMedia?: () => void } = $props();

	const editor = useImageEditor();
	let page = $derived(editor.activePage);
	let background = $derived(
		page
			? imageEditorPageBackground(page)
			: ({ type: 'solid', color: '#ffffff', opacity: 1 } as const)
	);
	let brandColors = $derived(editor.brandKit?.colors ?? []);
	let brandBackgrounds = $derived(editor.brandKit?.backgrounds ?? []);
	let backgroundImageMissing = $state(false);
	let gradientStops = $derived(
		background.type === 'gradient' && background.gradient
			? normalizedGradientStops(background.gradient.stops, background.gradient.reverse)
			: []
	);
	let gradientPreview = $derived(
		gradientStops.length
			? `linear-gradient(90deg, ${gradientStops
					.map((stop) => `${stop.color} ${Math.round(stop.offset * 100)}%`)
					.join(', ')})`
			: 'linear-gradient(90deg, #f97316, #7c3aed)'
	);

	function updateBackground(next: ImageEditorPageBackground, coalesceKey?: string): void {
		editor.mutate(
			'Change page background',
			(document) => {
				const target = document.pages.find((item) => item.id === editor.activePageID);
				if (!target) return;
				target.background = structuredClone(next);
				if (next.type === 'solid' && next.color) target.background_color = next.color;
			},
			coalesceKey
		);
	}

	/** Copies this page's background to every page, refitting gradients to each page's size. */
	function applyBackgroundToAllPages(): void {
		const document = editor.document;
		if (!document) return;
		const source = background;
		editor.mutate(m.image_editor_apply_background_all_pages(), (draft) => {
			for (const target of draft.pages) {
				const next = structuredClone(source);
				if (next.type === 'gradient' && next.gradient) {
					const size = imageEditorPageDimensions(draft, target);
					next.gradient = retargetImageEditorGradient(
						next.gradient,
						next.gradient.type,
						size.width,
						size.height
					);
				}
				target.background = next;
				if (next.type === 'solid' && next.color) target.background_color = next.color;
			}
		});
	}

	function setBackgroundType(type: ImageEditorPageBackground['type']): void {
		if (!editor.document) return;
		if (type === 'transparent') {
			updateBackground({ type: 'transparent', opacity: 0 });
			return;
		}
		if (type === 'solid') {
			updateBackground({
				type: 'solid',
				color: background.type === 'solid' ? background.color : page?.background_color || '#ffffff',
				opacity: background.type === 'solid' ? background.opacity : 1
			});
			return;
		}
		if (type === 'gradient') {
			updateBackground({
				type: 'gradient',
				opacity: background.type === 'gradient' ? background.opacity : 1,
				gradient:
					background.type === 'gradient' && background.gradient
						? background.gradient
						: defaultImageEditorPageGradient(
								editor.activePageDimensions.width,
								editor.activePageDimensions.height
							)
			});
			return;
		}
		editor.backgroundImagePickerActive = true;
		onOpenMedia();
	}

	function updateGradient(
		mutation: (gradient: ImageEditorGradientValue) => void,
		coalesceKey?: string
	): void {
		if (background.type !== 'gradient' || !background.gradient) return;
		const gradient = structuredClone(background.gradient);
		mutation(gradient);
		updateBackground({ ...background, gradient }, coalesceKey);
	}

	function gradientAngle(gradient: ImageEditorGradientValue): number {
		return Math.round(
			(Math.atan2(gradient.end.y - gradient.start.y, gradient.end.x - gradient.start.x) * 180) /
				Math.PI
		);
	}

	function setGradientAngle(angle: number): void {
		const document = editor.document;
		if (!document) return;
		const radians = (angle * Math.PI) / 180;
		updateGradient((gradient) => {
			Object.assign(
				gradient,
				orientImageEditorGradient(
					gradient,
					editor.activePageDimensions.width,
					editor.activePageDimensions.height,
					radians
				)
			);
		}, 'page-background-angle');
	}

	function setGradientType(type: ImageEditorGradientType): void {
		const document = editor.document;
		if (!document) return;
		updateGradient((gradient) => {
			Object.assign(
				gradient,
				retargetImageEditorGradient(
					gradient,
					type,
					editor.activePageDimensions.width,
					editor.activePageDimensions.height
				)
			);
		}, 'page-background-gradient-type');
	}

	function addGradientStop(): void {
		if (background.type !== 'gradient' || !background.gradient) return;
		const stops = normalizedGradientStops(background.gradient.stops);
		let left = stops[0];
		let right = stops[1];
		for (let index = 1; index < stops.length; index++) {
			const candidateLeft = stops[index - 1];
			const candidateRight = stops[index];
			if (candidateRight.offset - candidateLeft.offset > right.offset - left.offset) {
				left = candidateLeft;
				right = candidateRight;
			}
		}
		const offset = (left.offset + right.offset) / 2;
		const point = {
			x:
				background.gradient.start.x +
				(background.gradient.end.x - background.gradient.start.x) * offset,
			y:
				background.gradient.start.y +
				(background.gradient.end.y - background.gradient.start.y) * offset
		};
		const interpolatedColor = gradientColorAt(background.gradient, point);
		updateGradient((gradient) => {
			gradient.stops.push({
				offset,
				color: normalizeHex(interpolatedColor, interpolatedColor)
			});
			gradient.stops.sort((first, second) => first.offset - second.offset);
		});
	}

	function updateGradientStop(
		index: number,
		updates: Partial<ImageEditorGradientValue['stops'][number]>,
		coalesceKey?: string
	): void {
		updateGradient((gradient) => {
			gradient.stops[index] = { ...gradient.stops[index], ...updates };
		}, coalesceKey);
	}

	function setStopPosition(index: number, percent: number): void {
		updateGradientStop(index, { offset: percent / 100 }, `page-background-stop-position:${index}`);
	}

	function removeGradientStop(index: number): void {
		updateGradient((gradient) => {
			if (gradient.stops.length > 2) gradient.stops.splice(index, 1);
		});
	}

	function setOpacity(opacity: number): void {
		if (background.type === 'transparent') return;
		updateBackground({ ...background, opacity }, 'page-background-opacity');
	}
</script>

<section class="space-y-3.5">
	<h3 class="text-xs font-semibold text-foreground">{m.image_editor_page_background()}</h3>

	{#if brandBackgrounds.length > 0}
		<div class="space-y-2">
			<p class="text-xs font-medium text-muted-foreground">{m.brand_page_backgrounds()}</p>
			<div class="grid grid-cols-6 gap-2">
				{#each brandBackgrounds as color (color)}
					<IconTooltip label={m.image_editor_apply_brand_background({ color })}>
						{#snippet trigger(props)}
							<Button
								{...props}
								variant="outline"
								size="icon-sm"
								class="p-1"
								aria-label={m.image_editor_apply_brand_background({ color })}
								disabled={!editor.canEdit}
								onclick={() => updateBackground({ type: 'solid', color, opacity: 1 })}
							>
								<span class="size-full rounded border" style:background-color={color}></span>
							</Button>
						{/snippet}
					</IconTooltip>
				{/each}
			</div>
		</div>
	{/if}

	<div class="grid grid-cols-2 gap-2">
		<Button
			variant={background.type === 'transparent' ? 'secondary' : 'outline'}
			class="justify-start"
			aria-pressed={background.type === 'transparent'}
			disabled={!editor.canEdit}
			onclick={() => setBackgroundType('transparent')}
		>
			<span class="background-checker size-4 rounded-sm border"></span>
			{m.common_transparent()}
		</Button>
		<Button
			variant={background.type === 'solid' ? 'secondary' : 'outline'}
			class="justify-start"
			aria-pressed={background.type === 'solid'}
			disabled={!editor.canEdit}
			onclick={() => setBackgroundType('solid')}
		>
			<span
				class="size-4 rounded-sm border"
				style:background-color={background.type === 'solid'
					? background.color
					: page?.background_color}
			></span>
			{m.image_editor_solid_color()}
		</Button>
		<Button
			variant={background.type === 'gradient' ? 'secondary' : 'outline'}
			class="justify-start"
			aria-pressed={background.type === 'gradient'}
			disabled={!editor.canEdit}
			onclick={() => setBackgroundType('gradient')}
		>
			<span class="size-4 rounded-sm border" style:background={gradientPreview}></span>
			{m.common_gradient()}
		</Button>
		<Button
			variant={background.type === 'image' ? 'secondary' : 'outline'}
			class="justify-start"
			aria-pressed={background.type === 'image'}
			disabled={!editor.canEdit}
			onclick={() => setBackgroundType('image')}
		>
			<ThemeIcon role="image" />
			{m.common_image()}
		</Button>
	</div>

	{#if background.type === 'solid'}
		<ControlRow label={m.image_editor_color()} disabled={!editor.canEdit}>
			<ColorPicker
				size="xs"
				triggerClass="flex-1"
				label={m.common_background_color()}
				value={background.color ?? '#ffffff'}
				disabled={!editor.canEdit}
				{brandColors}
				recentColors={editor.recentColors}
				onChange={(color) => updateBackground({ ...background, color }, 'page-background-color')}
				onCommit={(color) => editor.rememberColor(color)}
			/>
		</ControlRow>
	{:else if background.type === 'gradient' && background.gradient}
		<div class="space-y-3 rounded-lg border p-3">
			<div class="h-8 rounded-md border shadow-inner" style:background={gradientPreview}></div>
			<div class="flex flex-col">
				<SelectRow
					label={m.image_editor_gradient_style()}
					value={background.gradient.type}
					disabled={!editor.canEdit}
					onchange={(value) => setGradientType(value as ImageEditorGradientType)}
					options={[
						{ value: 'linear', label: m.image_editor_gradient_linear() },
						{ value: 'radial', label: m.common_radial() },
						{ value: 'angle', label: m.image_editor_gradient_angle() },
						{ value: 'reflected', label: m.image_editor_gradient_reflected() },
						{ value: 'diamond', label: m.common_diamond() }
					]}
				/>
				<SwitchRow
					label={m.image_editor_gradient_reverse()}
					checked={Boolean(background.gradient.reverse)}
					disabled={!editor.canEdit}
					onchange={(reverse) => updateGradient((gradient) => (gradient.reverse = reverse))}
				/>
				<ControlRow label={m.video_editor_shape_direction()} disabled={!editor.canEdit}>
					<SliderRow
						showLabel={false}
						class="min-w-0 flex-1"
						valueWidth="calc(4rem - 1ch)"
						label={m.image_editor_gradient_direction({ value: gradientAngle(background.gradient) })}
						value={gradientAngle(background.gradient)}
						min={-180}
						max={180}
						precision={0}
						suffix="°"
						disabled={!editor.canEdit}
						onValueChange={setGradientAngle}
						onValueCommit={setGradientAngle}
					/>
				</ControlRow>
			</div>
			<div class="space-y-3">
				{#each background.gradient.stops as stop, index (index)}
					<div class="rounded-md border px-2 py-1">
						<div class="flex min-h-7 items-center gap-2">
							<span class="min-w-0 flex-1 text-xs font-medium">
								{m.image_editor_gradient_stop({ number: index + 1 })}
							</span>
							<Button
								variant="ghost"
								size="icon-xs"
								disabled={!editor.canEdit || (background.gradient?.stops.length ?? 0) <= 2}
								aria-label={m.image_editor_remove_gradient_stop({ number: index + 1 })}
								onclick={() => removeGradientStop(index)}
							>
								<ThemeIcon role="delete" />
							</Button>
						</div>
						<ControlRow label={m.image_editor_color()} disabled={!editor.canEdit}>
							<ColorPicker
								size="xs"
								triggerClass="flex-1"
								label={m.image_editor_gradient_stop_color({ number: index + 1 })}
								value={stop.color}
								disabled={!editor.canEdit}
								{brandColors}
								recentColors={editor.recentColors}
								onChange={(color) =>
									updateGradientStop(index, { color }, `page-background-stop-color:${index}`)}
								onCommit={(color) => editor.rememberColor(color)}
							/>
						</ControlRow>
						<ControlRow label={m.video_editor_property_position()} disabled={!editor.canEdit}>
							<SliderRow
								showLabel={false}
								class="min-w-0 flex-1"
								valueWidth="calc(4rem - 1ch)"
								label={m.image_editor_gradient_stop_position({
									value: Math.round(stop.offset * 100)
								})}
								value={stop.offset * 100}
								precision={0}
								suffix="%"
								disabled={!editor.canEdit}
								onValueChange={(value) => setStopPosition(index, value)}
								onValueCommit={(value) => setStopPosition(index, value)}
							/>
						</ControlRow>
					</div>
				{/each}
			</div>
			<Button
				variant="outline"
				class="w-full"
				disabled={!editor.canEdit || background.gradient.stops.length >= 32}
				onclick={addGradientStop}
			>
				<ThemeIcon role="add" />
				{m.image_editor_add_gradient_stop()}
			</Button>
		</div>
	{:else if background.type === 'image'}
		<div class="space-y-3 rounded-lg border p-3">
			{#if background.image?.media_id}
				<MediaPreviewImage
					mediaId={background.image.media_id}
					alt={m.image_editor_page_background()}
					class="aspect-video w-full rounded-md border object-cover"
					onMissing={() => (backgroundImageMissing = true)}
				/>
				{#if backgroundImageMissing}
					<div
						class="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs"
						role="alert"
					>
						<p>{m.image_editor_background_image_missing()}</p>
						<Button
							variant="outline"
							size="xs"
							class="mt-2"
							onclick={() => {
								backgroundImageMissing = false;
								setBackgroundType('solid');
							}}
						>
							{m.image_editor_use_solid_background()}
						</Button>
					</div>
				{/if}
				<SelectRow
					label={m.image_editor_fit()}
					value={background.image.fit}
					disabled={!editor.canEdit}
					onchange={(fit) =>
						updateBackground({
							...background,
							image: {
								...background.image!,
								fit: fit as 'cover' | 'contain' | 'stretch'
							}
						})}
					options={[
						{ value: 'cover', label: m.image_editor_cover() },
						{ value: 'contain', label: m.image_editor_contain() },
						{ value: 'stretch', label: m.image_editor_stretch() }
					]}
				/>
			{/if}
			<Button
				variant="outline"
				class="w-full"
				disabled={!editor.canEdit}
				onclick={() => {
					backgroundImageMissing = false;
					editor.backgroundImagePickerActive = true;
					onOpenMedia();
				}}
			>
				{background.image?.media_id
					? m.image_editor_replace_background_image()
					: m.image_editor_choose_background_image()}
			</Button>
		</div>
	{/if}

	{#if background.type !== 'transparent'}
		<ControlRow label={m.common_opacity()} disabled={!editor.canEdit}>
			<SliderRow
				showLabel={false}
				class="min-w-0 flex-1"
				valueWidth="calc(4rem - 1ch)"
				label={m.image_editor_background_opacity({ value: formatPercent(background.opacity) })}
				value={background.opacity}
				max={1}
				step={0.01}
				displayScale={100}
				precision={0}
				suffix="%"
				disabled={!editor.canEdit}
				onValueChange={setOpacity}
				onValueCommit={setOpacity}
			/>
		</ControlRow>
	{/if}
	{#if (editor.document?.pages.length ?? 0) > 1}
		<Button
			variant="ghost"
			size="sm"
			class="w-full justify-start [@media(pointer:coarse)]:h-11"
			disabled={!editor.canEdit}
			onclick={applyBackgroundToAllPages}
		>
			<ThemeIcon role="copy" />
			{m.image_editor_apply_background_all_pages()}
		</Button>
	{/if}
</section>

<style>
	.background-checker {
		background-color: color-mix(in oklch, var(--background) 78%, var(--foreground));
		background-image: conic-gradient(
			color-mix(in oklch, var(--background) 55%, var(--foreground)) 25%,
			transparent 0 50%,
			color-mix(in oklch, var(--background) 55%, var(--foreground)) 0 75%,
			transparent 0
		);
		background-size: 6px 6px;
	}
</style>
