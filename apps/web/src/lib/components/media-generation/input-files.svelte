<!-- The files for one input of a mode, chosen from Media. -->
<script lang="ts">
	import type { MediaGenerationInput } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { isAbortError, toUserMessage } from '#lib/errors.ts';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { fieldLabel, inputLimits } from '#lib/media-generation/form.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		workspaceId,
		input,
		files,
		compact = false,
		captureFrame,
		onchange
	}: {
		workspaceId: string;
		input: MediaGenerationInput;
		files: readonly string[];
		compact?: boolean;
		/** Saves the frame under the playhead to Media and returns its ID. */
		captureFrame?: () => Promise<string>;
		onchange: (files: string[]) => void;
	} = $props();

	let picking = $state(false);
	let capturing = $state(false);
	let error = $state('');
	const label = $derived(fieldLabel(input.name, input.type));
	const limits = $derived(inputLimits(input));
	const room = $derived(input.list ? Math.max(0, (input.max ?? 20) - files.length) : 1);
	const size = $derived(compact ? 'xs' : 'sm');

	function add(ids: string[]) {
		onchange(input.list ? [...new Set([...files, ...ids])] : ids.slice(0, 1));
	}

	async function useFrame() {
		if (!captureFrame || capturing) return;
		capturing = true;
		error = '';
		try {
			add([await captureFrame()]);
		} catch (cause) {
			if (!isAbortError(cause)) error = toUserMessage(cause, m.media_picker_upload_failed());
		} finally {
			capturing = false;
		}
	}
</script>

<div class="space-y-1.5" role="group" aria-label={label}>
	<p class={['flex items-baseline gap-2 font-medium', compact ? 'text-xs' : 'text-sm']}>
		<span>{label}</span>
		<span class="text-xs font-normal text-muted-foreground">
			{[input.required ? '' : m.common_optional(), limits].filter(Boolean).join(' · ')}
		</span>
	</p>
	<div class="flex flex-wrap items-center gap-2">
		{#each files as id, index (id)}
			<div class="relative size-14 overflow-hidden rounded-md border bg-muted">
				{#if input.type === 'audio'}
					<div class="flex size-full items-center justify-center">
						<ProtectedIcon icon="media-audio" class="size-5 text-muted-foreground" />
					</div>
				{:else}
					<img
						src={getAuthenticatedMediaURL(
							input.type === 'video' ? `/media/${id}/poster` : `/media/${id}/thumb/sm`
						)}
						alt=""
						class="size-full object-cover"
					/>
				{/if}
				<Button
					variant="secondary"
					size="icon-xs"
					class="absolute end-0.5 top-0.5"
					aria-label={m.generation_remove_file({ name: label, number: index + 1 })}
					onclick={() => onchange(files.filter((file) => file !== id))}
				>
					<ThemeIcon role="close" />
				</Button>
			</div>
		{/each}
		{#if room > 0}
			<Button variant="outline" {size} disabled={capturing} onclick={() => (picking = true)}>
				<ThemeIcon role="media" />
				{files.length > 0 && !input.list ? m.common_replace() : m.generation_choose()}
			</Button>
			{#if captureFrame && input.type === 'image'}
				<Button variant="outline" {size} disabled={capturing} onclick={useFrame}>
					<ThemeIcon role="camera" />
					{m.generation_use_frame()}
				</Button>
			{/if}
		{/if}
	</div>
	{#if error}<p class="text-xs text-destructive" role="alert">{error}</p>{/if}
</div>

{#if picking}
	{#await import('#lib/components/media-picker.svelte') then { default: MediaPicker }}
		<MediaPicker
			bind:open={picking}
			{workspaceId}
			accept={[`${input.type}/*`]}
			multiple={input.list}
			maxSelection={room}
			title={label}
			showCreate={false}
			autoConfirmUploads
			onConfirm={(ids) => {
				add(ids);
			}}
		/>
	{/await}
{/if}
