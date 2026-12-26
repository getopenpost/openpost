<script lang="ts">
	import { Tip } from '@openpost/ui/components/tooltip';
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';

	interface Props {
		hasContentOverride: boolean;
		resetTextLabel?: string;
		hasMediaOverride: boolean;
		isUnsynced: boolean;
		uploadsPending: boolean;
		multiAccount: boolean;
		restorableImages?: Array<{ id: string; number: number }>;
		restorablePending?: boolean;
		onPreview: () => void;
		onToggleSync: () => void;
		/** Absent when the network has nothing to choose for this post. */
		onSettings?: () => void;
		onResetField: (field: 'content' | 'media') => void;
		onResync: () => void;
		onDestinationAction: (action: 'copy' | 'media') => void;
		onUseOriginalImage: (mediaId: string) => void;
	}

	let {
		hasContentOverride,
		resetTextLabel,
		hasMediaOverride,
		isUnsynced,
		uploadsPending,
		multiAccount,
		restorableImages = [],
		restorablePending = false,
		onPreview,
		onToggleSync,
		onSettings,
		onResetField,
		onResync,
		onDestinationAction,
		onUseOriginalImage
	}: Props = $props();
	const syncDescriptionId = $props.id();
	const contentSynced = $derived(!hasContentOverride && !hasMediaOverride);
	const hasOverrideActions = $derived(hasContentOverride || hasMediaOverride || isUnsynced);
	const hasExtraActions = $derived(
		hasOverrideActions || restorableImages.length > 0 || multiAccount
	);
</script>

<div class="flex shrink-0 items-center gap-1" data-testid="composer-variant-toolbar">
	<Tip label={uploadsPending ? m.tip_wait_for_uploads() : ''}>
		{#snippet trigger(tipProps)}
			<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<span {...tipProps} tabindex={uploadsPending ? 0 : undefined} class="inline-flex">
				<Button
					type="button"
					variant="ghost"
					size="sm"
					class="min-w-9 gap-1.5 px-2.5 aria-pressed:bg-action-quiet-hover [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11"
					aria-label={m.compose_shared_content()}
					aria-pressed={contentSynced}
					aria-describedby={syncDescriptionId}
					disabled={uploadsPending}
					onclick={onToggleSync}
				>
					<ThemeIcon role={contentSynced ? 'link' : 'unlink'} class="size-4" />
					<span class="hidden md:inline" aria-hidden="true">{m.compose_shared_content()}</span>
				</Button>
			</span>
		{/snippet}
	</Tip>
	<span id={syncDescriptionId} class="sr-only">
		{contentSynced ? m.compose_unsync() : m.compose_sync_back()}
	</span>
	<Button
		type="button"
		variant="ghost"
		size="sm"
		class="size-8 shrink-0 p-0 [@media(pointer:coarse)]:size-11"
		aria-label={m.compose_full_preview()}
		onclick={() => onPreview()}
	>
		<ThemeIcon role="eye" class="size-4" />
	</Button>
	{#if onSettings}
		<Button
			type="button"
			variant="ghost"
			size="icon"
			class="[@media(pointer:coarse)]:size-11"
			aria-label={m.compose_platform_settings()}
			data-testid="composer-destination-settings"
			onclick={onSettings}
		>
			<ThemeIcon role="settings" class="size-4" />
		</Button>
	{/if}
	{#if hasExtraActions}
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Button
						{...props}
						type="button"
						variant="ghost"
						size="icon"
						class="[@media(pointer:coarse)]:size-11"
						aria-label={m.compose_variant_options()}
					>
						<ThemeIcon role="more-horizontal" class="size-4" />
					</Button>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content class="w-56" align="end">
				{#if hasOverrideActions}
					{#if hasContentOverride}
						<DropdownMenu.Item onSelect={() => onResetField('content')}>
							{resetTextLabel ?? m.compose_reset_field()}
						</DropdownMenu.Item>
					{/if}
					{#if hasMediaOverride}
						<DropdownMenu.Item onSelect={() => onResetField('media')}>
							{m.compose_reset_media()}
						</DropdownMenu.Item>
					{/if}
					{#if isUnsynced}
						<DropdownMenu.Item onSelect={() => onResync()}>
							{m.compose_reset_destination()}
						</DropdownMenu.Item>
					{/if}
				{/if}
				{#if restorableImages.length > 0}
					{#if hasOverrideActions}<DropdownMenu.Separator />{/if}
					{#each restorableImages as image (image.id)}
						<DropdownMenu.Item
							disabled={restorablePending}
							onSelect={() => onUseOriginalImage(image.id)}
						>
							{m.compose_image_original({ number: image.number })}
						</DropdownMenu.Item>
					{/each}
				{/if}
				{#if multiAccount}
					{#if hasOverrideActions || restorableImages.length > 0}<DropdownMenu.Separator />{/if}
					<DropdownMenu.Item
						disabled={uploadsPending}
						onSelect={() => onDestinationAction('media')}
					>
						{m.compose_apply_media()}
					</DropdownMenu.Item>
					<DropdownMenu.Item disabled={uploadsPending} onSelect={() => onDestinationAction('copy')}>
						{m.compose_copy_rendition()}
					</DropdownMenu.Item>
				{/if}
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	{/if}
</div>
