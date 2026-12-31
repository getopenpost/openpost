<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { auth } from '#lib/stores/auth.ts';
	import {
		imageGenerationConfigQuery,
		type ImageGenerationRequest
	} from '#lib/query/image-generation.ts';
	import { mediaGenerationConnectionQuery } from '#lib/query/media-generation.ts';
	import { useImageEditor } from '../editor.svelte';
	import { onFirstOpen } from '../on-first-open.svelte';
	import IconTooltip from './icon-tooltip.svelte';

	let {
		open = $bindable(false),
		guestMode = false,
		onSaveToOpenPost
	}: { open?: boolean; guestMode?: boolean; onSaveToOpenPost?: () => Promise<void> } = $props();
	const editor = useImageEditor();
	let operation = $state<ImageGenerationRequest['operation']>('generate');
	const actorId = $derived($auth.user?.id ?? '');
	const selectedLayer = $derived(
		editor.selectedLayers.length === 1 ? editor.selectedLayers[0] : undefined
	);
	const canEditImage = $derived(
		Boolean(selectedLayer?.image && !editor.isLayerLocked(selectedLayer.id))
	);
	const hasSelection = $derived(Boolean(editor.pixelSelection?.data.some(Boolean)));
	const config = createQuery(() => ({
		...imageGenerationConfigQuery(actorId),
		enabled: !guestMode && Boolean(actorId)
	}));
	const connection = createQuery(() => ({
		...mediaGenerationConnectionQuery(editor.workspaceID),
		enabled: !guestMode && Boolean(editor.workspaceID)
	}));
	const unavailable = $derived(
		!guestMode &&
			Boolean(config.data) &&
			!config.data?.available &&
			// The panel can try again when the connection could not be read.
			!connection.isError &&
			!connection.data?.configured &&
			!connection.data?.can_manage
	);
	const studio = onFirstOpen(
		() => import('./image-ai-studio.svelte'),
		() => open,
		() => (open = false)
	);

	export function openFor(next: ImageGenerationRequest['operation']) {
		operation = next;
		open = true;
	}
	export function openStudio() {
		const canFill = hasSelection && config.data?.available !== false;
		openFor(canFill ? 'fill' : canEditImage ? 'edit' : 'generate');
	}
</script>

<IconTooltip label={unavailable ? m.image_ai_unconfigured() : m.image_ai_title()}>
	{#snippet trigger(props)}
		{#if unavailable}
			<span {...props} class="hidden sm:inline-flex">
				<Button
					variant="ghost"
					size="sm"
					disabled
					class="shrink-0 px-2 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
					aria-label={`${m.image_ai_title()}: ${m.image_ai_unconfigured()}`}
				>
					<ThemeIcon role="image-add" /><span class="hidden 2xl:inline">{m.image_ai_title()}</span>
				</Button>
			</span>
		{:else}
			<Button
				{...props}
				variant={open ? 'secondary' : 'ghost'}
				size="sm"
				class="hidden shrink-0 px-2 sm:inline-flex [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
				onclick={openStudio}
				aria-label={m.image_ai_title()}
			>
				<ThemeIcon role="image-add" /><span class="hidden 2xl:inline">{m.image_ai_title()}</span>
			</Button>
		{/if}
	{/snippet}
</IconTooltip>
{#if studio.component}
	<studio.component bind:open bind:operation {config} {guestMode} {onSaveToOpenPost} />
{/if}
