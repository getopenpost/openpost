<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { mergeProps } from 'bits-ui';
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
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
		onSettings: () => void;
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
	// Platform settings is always there; the menu only earns its place when something else joins it.
	const hasExtraActions = $derived(
		hasOverrideActions || restorableImages.length > 0 || multiAccount
	);
</script>

<div class="flex shrink-0 items-center gap-1" data-testid="composer-variant-toolbar">
	<Tip
		label={contentSynced ? m.compose_unsync() : m.compose_sync_back()}
		hint={uploadsPending ? m.tip_wait_for_uploads() : contentSynced ? m.compose_all_synced() : ''}
	>
		{#snippet trigger(tipProps)}
			<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<span {...tipProps} tabindex={uploadsPending ? 0 : undefined} class="inline-flex">
				<Button
					type="button"
					variant="ghost"
					size="sm"
					class="h-11 min-w-11 gap-1.5 px-2.5 aria-pressed:bg-action-quiet-hover md:h-9 md:min-w-9"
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
	<Tip label={m.compose_full_preview()}>
		{#snippet trigger(tipProps)}
			<Button
				{...tipProps}
				type="button"
				variant="ghost"
				size="sm"
				class="size-11 shrink-0 p-0 md:size-9"
				aria-label={m.compose_full_preview()}
				onclick={() => onPreview()}
			>
				<ThemeIcon role="eye" class="size-4" />
			</Button>
		{/snippet}
	</Tip>
	{#if hasExtraActions}
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Tip label={m.compose_variant_options()}>
						{#snippet trigger(tipProps)}
							<Button
								{...mergeProps(tipProps, props)}
								type="button"
								variant="ghost"
								size="icon"
								class="size-11 md:size-9"
								aria-label={m.compose_variant_options()}
							>
								<ThemeIcon role="more-horizontal" class="size-4" />
							</Button>
						{/snippet}
					</Tip>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content class="w-56" align="end">
				<DropdownMenu.Item onSelect={onSettings}>{m.compose_platform_settings()}</DropdownMenu.Item>
				{#if hasOverrideActions}
					<DropdownMenu.Separator />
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
					<DropdownMenu.Separator />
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
					<DropdownMenu.Separator />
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
	{:else}
		<Tip label={m.compose_platform_settings()}>
			{#snippet trigger(tipProps)}
				<Button
					{...tipProps}
					type="button"
					variant="ghost"
					size="icon"
					class="size-11 md:size-9"
					aria-label={m.compose_platform_settings()}
					onclick={onSettings}
				>
					<ThemeIcon role="settings" class="size-4" />
				</Button>
			{/snippet}
		</Tip>
	{/if}
</div>
