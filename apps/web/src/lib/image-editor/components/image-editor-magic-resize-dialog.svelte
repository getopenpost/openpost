<!--
	Resize into copies: pick social formats and get one new design per format, laid out with
	the same resize rules as Resize design. The open design stays as it is.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import AppSelect from '#lib/components/app-select.svelte';
	import ActionToast from '#lib/components/action-toast.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { showCustomToast } from '#lib/toast.ts';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { createQuery } from '@tanstack/svelte-query';
	import { imageEditorConfigQueryOptions } from '@openpost/query-catalog';
	import { imageEditorQueryAPI } from '#lib/query/image-editor.ts';
	import { createImageEditorDesign, saveImageEditorDesign } from '../api';
	import { cloneImageEditorDocument, cloneImageEditorPage } from '../document';
	import { useImageEditor } from '../editor.svelte';
	import { imageEditorPresetName } from '../preset-name';
	import { resizeImageEditorDocument, type ImageEditorResizeMode } from '../resize';
	import type { ImageEditorPreset } from '../types';

	let {
		open = $bindable(false),
		saveNow
	}: {
		open?: boolean;
		saveNow: () => Promise<boolean>;
	} = $props();

	const editor = useImageEditor();
	const config = createQuery(() => ({
		...imageEditorConfigQueryOptions(imageEditorQueryAPI),
		enabled: open
	}));
	const presets = $derived<ImageEditorPreset[]>(
		(config.data?.presets ?? []).filter((preset) => preset.key !== 'custom')
	);
	let selected = $state.raw<string[]>([]);
	let mode = $state<ImageEditorResizeMode>('smart');
	let busy = $state(false);
	let progress = $state('');
	let error = $state('');

	function toggle(key: string, checked: boolean): void {
		selected = checked ? [...selected, key] : selected.filter((item) => item !== key);
	}

	async function createCopies(): Promise<void> {
		const source = editor.document;
		if (!source || busy || selected.length === 0) return;
		busy = true;
		error = '';
		const workspaceID = editor.workspaceID;
		const created: { id: string; title: string }[] = [];
		try {
			await saveNow();
			const chosen = presets.filter((preset) => selected.includes(preset.key));
			for (const [index, preset] of chosen.entries()) {
				progress = m.image_editor_magic_resize_progress({
					done: index + 1,
					total: chosen.length
				});
				const title = `${source.title} · ${imageEditorPresetName(preset)}`;
				const resized = resizeImageEditorDocument(cloneImageEditorDocument(source), {
					width: preset.width_px,
					height: preset.height_px,
					mode
				});
				const design = await createImageEditorDesign(workspaceID, {
					title,
					preset_key: preset.key,
					width_px: preset.width_px,
					height_px: preset.height_px
				});
				// A copy needs its own page and layer IDs; page IDs are unique across designs.
				await saveImageEditorDesign(workspaceID, design.id, design.revision, {
					...resized,
					title,
					preset_key: preset.key,
					pages: resized.pages.map((page) => cloneImageEditorPage(page, page.name))
				});
				created.push({ id: design.id, title });
			}
			open = false;
			selected = [];
			showCustomToast(
				ActionToast,
				{
					toastId: crypto.randomUUID(),
					title:
						created.length === 1
							? m.image_editor_magic_resize_done_one()
							: m.image_editor_magic_resize_done_other({ count: created.length }),
					actions: created.slice(0, 3).map((copy) => ({
						label: copy.title,
						onclick: () => void goto(resolveAppPath(`/image-editor/${copy.id}`))
					}))
				},
				{ duration: 12_000 }
			);
		} catch (cause) {
			error = toUserMessage(cause, m.image_editor_magic_resize_failed());
		} finally {
			busy = false;
			progress = '';
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="flex flex-col overflow-hidden sm:max-w-lg">
		<Dialog.Header class="shrink-0">
			<Dialog.Title>{m.image_editor_magic_resize_title()}</Dialog.Title>
		</Dialog.Header>
		<div class="-mx-1 min-h-0 flex-1 space-y-4 overflow-y-auto px-1 pb-1">
			<fieldset class="grid gap-2 sm:grid-cols-2" disabled={busy}>
				<legend class="sr-only">{m.common_choose_a_format()}</legend>
				{#each presets as preset (preset.key)}
					<label
						class="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5"
					>
						<Checkbox
							checked={selected.includes(preset.key)}
							onCheckedChange={(checked) => toggle(preset.key, checked === true)}
						/>
						<span class="grid min-w-0">
							<span class="truncate text-sm font-medium">{imageEditorPresetName(preset)}</span>
							<span class="text-xs text-muted-foreground tabular-nums"
								>{preset.width_px} × {preset.height_px}</span
							>
						</span>
					</label>
				{/each}
			</fieldset>
			<label class="grid gap-1.5 text-sm">
				<span class="font-medium">{m.image_editor_magic_resize_layout()}</span>
				<AppSelect
					value={mode}
					ariaLabel={m.image_editor_magic_resize_layout()}
					disabled={busy}
					onValueChange={(value) => (mode = value as ImageEditorResizeMode)}
					options={[
						{ value: 'smart', label: m.image_editor_resize_smart() },
						{ value: 'fit', label: m.video_editor_frame_fit() },
						{ value: 'fill', label: m.video_editor_frame_fill() }
					]}
					class="h-10 w-full"
				/>
			</label>
			{#if error || config.isError}
				<p class="rounded-md bg-destructive/10 p-3 text-sm text-destructive" role="alert">
					{error || toUserMessage(config.error, m.image_editor_magic_resize_failed())}
				</p>
			{/if}
		</div>
		<Dialog.Footer class="shrink-0">
			{#if progress}
				<p class="text-sm text-muted-foreground tabular-nums sm:me-auto" aria-live="polite">
					{progress}
				</p>
			{/if}
			<Button variant="outline" disabled={busy} onclick={() => (open = false)}>
				{m.common_cancel()}
			</Button>
			<Button disabled={busy || selected.length === 0} onclick={createCopies}>
				{#if busy}<ProtectedIcon
						icon="loading"
						class="animate-spin motion-reduce:animate-none"
					/>{/if}
				{selected.length > 1
					? m.image_editor_magic_resize_create_other({ count: selected.length })
					: m.image_editor_magic_resize_create_one()}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
