<script lang="ts">
	import { Button } from '$lib/components/ui/button';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Input } from '$lib/components/ui/input';
	import * as RadioGroup from '$lib/components/ui/radio-group';
	import { untrack } from 'svelte';
	import Disclosure from '$lib/components/disclosure.svelte';
	import { m } from '$lib/paraglide/messages';
	import { useImageEditor } from '../editor.svelte';
	import {
		resizeImageEditorDocument,
		resizeImageEditorPage,
		resizeImageEditorPagesAsCopies,
		type ImageEditorResizeMode
	} from '../resize';
	import { IMAGE_EDITOR_LIMITS, type ImageEditorDocument, type ImageEditorPage } from '../types';
	import { imageEditorPageDimensions } from '../page-dimensions';
	import TemplatePreview from './template-preview.svelte';

	interface Props {
		open: boolean;
		scope?: 'design' | 'page';
	}

	let { open = $bindable(), scope = 'design' }: Props = $props();

	const editor = useImageEditor();

	// Mirrors the server presets in apps/server/internal/api/handlers/image_editor.go.
	const formats = [
		{
			key: 'story-reel-slide',
			label: m.image_editor_preset_story_slide,
			width: 1080,
			height: 1920
		},
		{
			key: 'instagram-square',
			label: m.image_editor_preset_instagram_square,
			width: 1080,
			height: 1080
		},
		{
			key: 'instagram-portrait',
			label: m.image_editor_preset_instagram_portrait,
			width: 1080,
			height: 1350
		},
		{
			key: 'youtube-thumbnail',
			label: m.image_editor_preset_youtube_thumbnail,
			width: 1280,
			height: 720
		},
		{
			key: 'linkedin-landscape',
			label: m.image_editor_preset_linkedin_landscape,
			width: 1200,
			height: 627
		},
		{ key: 'x-landscape', label: m.image_editor_preset_x_landscape, width: 1600, height: 900 }
	] as const;

	const otherModes: Array<{
		value: ImageEditorResizeMode;
		label: () => string;
		description: () => string;
	}> = [
		{
			value: 'fit',
			label: m.image_editor_resize_fit,
			description: m.image_editor_resize_fit_description
		},
		{
			value: 'fill',
			label: m.image_editor_resize_fill,
			description: m.image_editor_resize_fill_description
		},
		{
			value: 'preserve',
			label: m.image_editor_resize_keep_size,
			description: m.image_editor_resize_keep_size_description
		},
		{
			value: 'stretch',
			label: m.image_editor_resize_stretch,
			description: m.image_editor_resize_stretch_description
		}
	];

	let format = $state<string>('story-reel-slide');
	let width = $state(1080);
	let height = $state(1920);
	let mode = $state<ImageEditorResizeMode>('smart');
	let error = $state('');
	let current = $state({ width: 1080, height: 1080 });
	let preview = $state.raw<{ document: ImageEditorDocument; page: ImageEditorPage } | null>(null);

	// Reset the choices each time the dialog opens, not on every document edit.
	$effect.pre(() => {
		if (!open) return;
		untrack(() => {
			const document = editor.document;
			if (!document) return;
			const size =
				scope === 'page' && editor.activePage
					? imageEditorPageDimensions(document, editor.activePage)
					: { width: document.width_px, height: document.height_px };
			const first = formats.find(
				(item) => item.width !== size.width || item.height !== size.height
			)!;
			current = size;
			format = first.key;
			width = first.width;
			height = first.height;
			mode = 'smart';
			error = '';
			preview = null;
		});
	});

	function chooseFormat(key: string): void {
		format = key;
		error = '';
		const chosen = formats.find((item) => item.key === key);
		if (chosen) {
			width = chosen.width;
			height = chosen.height;
		}
	}

	function validSize(nextWidth: number, nextHeight: number): boolean {
		return (
			Number.isInteger(nextWidth) &&
			Number.isInteger(nextHeight) &&
			nextWidth >= IMAGE_EDITOR_LIMITS.minDimension &&
			nextHeight >= IMAGE_EDITOR_LIMITS.minDimension &&
			nextWidth <= IMAGE_EDITOR_LIMITS.maxDimension &&
			nextHeight <= IMAGE_EDITOR_LIMITS.maxDimension &&
			nextWidth * nextHeight <= IMAGE_EDITOR_LIMITS.maxPixels
		);
	}

	function snapshot(): ImageEditorDocument | null {
		// SAFETY: the document is plain JSON data, so its snapshot has the same shape.
		return editor.document ? ($state.snapshot(editor.document) as ImageEditorDocument) : null;
	}

	$effect(() => {
		const source = editor.document;
		const pageID = editor.activePageID;
		const options = { width, height, mode };
		if (!open || !source || !validSize(width, height)) return;
		const timer = setTimeout(() => {
			const document = snapshot();
			if (!document) return;
			const page = resizeImageEditorPage(document, pageID, options).pages.find(
				(item) => item.id === pageID
			);
			if (page) preview = { document: { ...document, pages: [page] }, page };
		}, 200);
		return () => clearTimeout(timer);
	});

	function formatName(): string {
		return formats.find((item) => item.key === format)?.label() ?? `${width} × ${height}`;
	}

	function checkedSize(): boolean {
		if (validSize(width, height)) return true;
		error = m.image_editor_resize_limits();
		return false;
	}

	function resizeCopy(): void {
		const document = snapshot();
		if (!document || !checkedSize()) return;
		const pageIDs =
			scope === 'page' ? [editor.activePageID] : document.pages.map((page) => page.id);
		const result = resizeImageEditorPagesAsCopies(document, pageIDs, {
			width,
			height,
			mode,
			name: formatName()
		});
		if (!result) {
			error = m.image_editor_resize_copy_limit();
			return;
		}
		editor.clearPixelSelection();
		editor.mutate(m.image_editor_resize_copy(), (draft) => {
			draft.pages = result.document.pages;
		});
		editor.activePageID = result.firstPageID;
		editor.selectedLayerIDs = [];
		editor.fitZoom();
		open = false;
	}

	function resizeInPlace(): void {
		const document = snapshot();
		if (!document || !checkedSize()) return;
		const allPagesAlreadyMatch =
			scope === 'page' ||
			document.pages.every((page) => {
				const size = imageEditorPageDimensions(document, page);
				return size.width === width && size.height === height;
			});
		if (width === current.width && height === current.height && allPagesAlreadyMatch) {
			open = false;
			return;
		}
		editor.clearPixelSelection();
		if (scope === 'page') {
			const resized = resizeImageEditorPage(document, editor.activePageID, { width, height, mode });
			editor.mutate(m.image_editor_resize_page(), (draft) => {
				draft.pages = resized.pages;
			});
		} else {
			const resized = resizeImageEditorDocument(document, { width, height, mode });
			editor.mutate(m.image_editor_resize_design(), (draft) => {
				draft.width_px = resized.width_px;
				draft.height_px = resized.height_px;
				draft.preset_key = resized.preset_key;
				draft.pages = resized.pages;
			});
		}
		editor.fitZoom();
		open = false;
	}

	const cardClass =
		'flex min-h-16 min-w-0 cursor-pointer items-center gap-3 rounded-lg border p-2.5 text-start text-sm transition-colors hover:bg-muted has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring';
	const optionClass =
		'grid min-h-14 cursor-pointer grid-cols-[auto_1fr] items-start gap-x-2 rounded-lg border p-3 text-sm has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5';
</script>

{#snippet glyph(glyphWidth: number, glyphHeight: number)}
	<span
		class="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted p-1.5"
		aria-hidden="true"
	>
		<span
			class="max-h-full max-w-full rounded-xs border border-foreground/30 bg-background"
			style:aspect-ratio={`${glyphWidth}/${glyphHeight}`}
			style:height={glyphHeight > glyphWidth ? '100%' : 'auto'}
			style:width={glyphWidth >= glyphHeight ? '100%' : 'auto'}
		></span>
	</span>
{/snippet}

<Dialog.Root bind:open>
	<Dialog.Content class="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
		<Dialog.Header>
			<Dialog.Title>{m.image_editor_resize()}</Dialog.Title>
			<Dialog.Description>{m.image_editor_resize_body()}</Dialog.Description>
		</Dialog.Header>
		<div class="grid gap-5 md:grid-cols-[minmax(0,1fr)_13rem]">
			<div class="grid min-w-0 content-start gap-5">
				<fieldset class="grid gap-2">
					<legend class="mb-2 text-sm font-medium">{m.image_editor_resize_size()}</legend>
					<RadioGroup.Root
						value={format}
						onValueChange={chooseFormat}
						class="grid gap-2 sm:grid-cols-2"
					>
						{#each formats as item (item.key)}
							<label class={cardClass}>
								<RadioGroup.Item value={item.key} class="sr-only" />
								{@render glyph(item.width, item.height)}
								<span class="min-w-0 flex-1">
									<span class="block font-medium">{item.label()}</span>
									<span class="mt-0.5 block text-xs text-muted-foreground">
										<bdi dir="ltr">{item.width} × {item.height}</bdi>
										{#if item.width === current.width && item.height === current.height}
											· {m.image_editor_resize_current()}
										{/if}
									</span>
								</span>
							</label>
						{/each}
						<label class={cardClass}>
							<RadioGroup.Item value="custom" class="sr-only" />
							{@render glyph(
								validSize(width, height) ? width : 1,
								validSize(width, height) ? height : 1
							)}
							<span class="block min-w-0 flex-1 font-medium">{m.image_editor_custom_size()}</span>
						</label>
					</RadioGroup.Root>
					{#if format === 'custom'}
						<div class="grid grid-cols-2 gap-3 pt-1">
							<label class="grid gap-1.5 text-sm">
								<span class="font-medium">{m.image_editor_width()}</span>
								<Input type="number" min="64" max="4096" bind:value={width} />
							</label>
							<label class="grid gap-1.5 text-sm">
								<span class="font-medium">{m.image_editor_height()}</span>
								<Input type="number" min="64" max="4096" bind:value={height} />
							</label>
						</div>
					{/if}
				</fieldset>
				<fieldset class="grid gap-2">
					<legend class="mb-2 text-sm font-medium">{m.image_editor_resize_layout()}</legend>
					<RadioGroup.Root bind:value={mode} class="grid gap-2">
						<label class={optionClass}>
							<RadioGroup.Item value="smart" class="mt-0.5" />
							<span class="grid gap-0.5">
								<span class="font-medium">{m.image_editor_resize_smart()}</span>
								<span class="text-xs text-muted-foreground">
									{m.image_editor_resize_smart_description()}
								</span>
							</span>
						</label>
						<Disclosure summary={m.image_editor_resize_scale_content()} open={mode !== 'smart'}>
							<div class="grid gap-2 pt-2">
								{#each otherModes as option (option.value)}
									<label class={optionClass}>
										<RadioGroup.Item value={option.value} class="mt-0.5" />
										<span class="grid gap-0.5">
											<span class="font-medium">{option.label()}</span>
											<span class="text-xs text-muted-foreground">{option.description()}</span>
										</span>
									</label>
								{/each}
							</div>
						</Disclosure>
					</RadioGroup.Root>
				</fieldset>
			</div>
			<figure class="grid content-start gap-2">
				<figcaption class="text-sm font-medium">{m.image_editor_resize_preview()}</figcaption>
				<div class="aspect-square w-full overflow-hidden rounded-lg border">
					{#if preview}
						<TemplatePreview
							document={preview.document}
							page={preview.page}
							label={m.image_editor_resize_preview()}
						/>
					{/if}
				</div>
				<p class="text-xs text-muted-foreground">
					<bdi dir="ltr">{width} × {height}</bdi>
				</p>
			</figure>
		</div>
		{#if error}
			<p class="rounded-md bg-destructive/10 p-3 text-sm text-destructive" role="alert">
				{error}
			</p>
		{/if}
		<Dialog.Footer class="gap-2">
			<Button variant="ghost" onclick={() => (open = false)}>{m.common_cancel()}</Button>
			<Button variant="outline" onclick={resizeInPlace}>
				{scope === 'page' ? m.image_editor_resize_this_page() : m.image_editor_resize_this_design()}
			</Button>
			<Button onclick={resizeCopy}>{m.image_editor_resize_copy()}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
