<!--
	Files can be dropped anywhere on Studio. While they are over the window it
	becomes the choice: one target for an image, Quick trim or Video Editor for
	video. `choose()` opens the same path from a button.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { onDestroy } from 'svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { ownPath } from '#lib/leave-app.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { showToast } from '#lib/toast.ts';
	import { Input } from '@openpost/ui/components/input';
	import {
		openStudioFiles,
		studioFileKind,
		type StudioFileKind,
		type StudioFileTool
	} from './open-file';
	import ToolPicture from './tool-picture.svelte';

	let { workspaceId, enabled }: { workspaceId: string; enabled: boolean } = $props();

	let dragging = $state<StudioFileKind | null>(null);
	let over = $state<StudioFileTool | null>(null);
	let opening = $state(false);
	let input = $state<HTMLInputElement | null>(null);
	let expiry: ReturnType<typeof setTimeout> | undefined;

	const targets = $derived<{ tool: StudioFileTool; title: string; hint?: string }[]>(
		dragging === 'image'
			? [{ tool: 'image', title: m.studio_drop_image() }]
			: [
					{
						tool: 'trim',
						title: m.video_editor_quick_trim_title(),
						hint: m.studio_drop_trim_hint()
					},
					{
						tool: 'video',
						title: m.editor_start_video_title(),
						hint: m.studio_drop_video_hint()
					}
				]
	);

	export function choose(): void {
		input?.click();
	}

	function end(): void {
		clearTimeout(expiry);
		dragging = null;
		over = null;
	}

	function draggedFiles(event: DragEvent): DataTransferItem[] {
		return Array.from(event.dataTransfer?.items ?? []).filter((item) => item.kind === 'file');
	}

	function targetAt(event: DragEvent): StudioFileTool | null {
		const target = event.target instanceof Element ? event.target : null;
		const tool = target?.closest<HTMLElement>('[data-drop-tool]')?.dataset.dropTool;
		return targets.find((candidate) => candidate.tool === tool)?.tool ?? null;
	}

	function onDragOver(event: DragEvent): void {
		if (!event.dataTransfer?.types.includes('Files')) return;
		event.preventDefault();
		const items = draggedFiles(event);
		const kind = enabled && !opening ? studioFileKind(items) : null;
		// Dragover hides names. Accept the drop and check the actual extensions in open().
		if (enabled && !opening && items.some((item) => !item.type)) {
			event.dataTransfer.dropEffect = 'copy';
			end();
			return;
		}
		event.dataTransfer.dropEffect = kind ? 'copy' : 'none';
		if (!kind) {
			end();
			return;
		}
		dragging = kind;
		over = targetAt(event);
		// A cancelled native drag can stop sending dragover without a final dragleave.
		clearTimeout(expiry);
		expiry = setTimeout(end, 1000);
	}

	function onDrop(event: DragEvent): void {
		if (!event.dataTransfer?.types.includes('Files')) return;
		event.preventDefault();
		const tool = targetAt(event);
		end();
		void open(Array.from(event.dataTransfer.files), tool);
	}

	/** Without a chosen target, video goes to Quick trim, which can open the full editor. */
	async function open(files: File[], chosen: StudioFileTool | null = null): Promise<void> {
		if (!enabled || opening || files.length === 0) return;
		const kind = studioFileKind(files);
		if (!kind) {
			showToast(m.studio_drop_unsupported(), 'error');
			return;
		}
		opening = true;
		const workspace = workspaceId;
		try {
			const href = await openStudioFiles(
				files,
				kind === 'image' ? 'image' : (chosen ?? 'trim'),
				workspace
			);
			if (workspace === workspaceId && !disposed) await goto(ownPath(href));
		} catch (cause) {
			if (disposed || workspace !== workspaceId) return;
			showToast(
				toUserMessage(
					cause,
					kind === 'image' ? m.image_editor_media_open_failed() : m.video_editor_create_failed()
				),
				'error'
			);
		} finally {
			opening = false;
		}
	}

	let disposed = false;
	onDestroy(() => {
		disposed = true;
		clearTimeout(expiry);
	});
</script>

<svelte:window
	onblur={end}
	ondragend={end}
	ondragover={onDragOver}
	ondragleave={(event) => {
		// Leaving the window has no element to go to; crossing elements inside it does.
		if (!event.relatedTarget) end();
	}}
	ondrop={onDrop}
/>

<Input
	bind:ref={input}
	type="file"
	class="hidden"
	accept="image/*,video/*,audio/*,.mkv,.mov"
	multiple
	aria-label={m.studio_open_file()}
	onchange={(event) => {
		const files = Array.from(event.currentTarget.files ?? []);
		event.currentTarget.value = '';
		void open(files);
	}}
/>

{#if dragging}
	<div
		class="fixed inset-0 z-50 flex gap-4 bg-background p-4 sm:gap-6 sm:p-8"
		data-testid="studio-drop"
	>
		{#each targets as target (target.tool)}
			<div
				data-drop-tool={target.tool}
				class={[
					'flex min-w-0 flex-1 flex-col items-center justify-center gap-4 rounded-2xl border-2 border-dashed p-4 text-center transition-colors',
					over === target.tool ? 'border-primary bg-primary/8' : 'border-border'
				]}
			>
				<div class="pointer-events-none w-full max-w-64 overflow-hidden rounded-lg">
					<ToolPicture tool={target.tool} />
				</div>
				<div class="pointer-events-none">
					<p class="text-base font-semibold">{target.title}</p>
					{#if target.hint}<p class="mt-0.5 text-sm text-muted-foreground">{target.hint}</p>{/if}
				</div>
			</div>
		{/each}
	</div>
{:else if opening}
	<div class="fixed inset-0 z-50 flex items-center justify-center bg-background">
		<PageLoading label={m.video_editor_quick_trim_importing()} />
	</div>
{/if}
