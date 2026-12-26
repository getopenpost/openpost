<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import AsyncActionButton from './async-action-button.svelte';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Tooltip from '@openpost/ui/components/tooltip';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { cn } from '#lib/utils.ts';

	interface Props {
		primary:
			| {
					kind: 'edit';
					saving: boolean;
					enabled: boolean;
					onSave: () => Promise<boolean>;
					onMoveToDrafts?: () => Promise<void>;
			  }
			| {
					kind: 'schedule';
					label: string;
					/** The draft keeps a date it cannot be queued for yet. */
					plannedLabel?: string;
					busy: boolean;
					enabled: boolean;
					disabledReason: string;
					blockedReasons: string[];
					onBlocked: () => void;
					onQuickSchedule: () => Promise<void>;
			  };
		scheduleLabel: string;
		busy: boolean;
		deleting: boolean;
		canOpenSchedule: boolean;
		canPublish: boolean;
		publishDisabledReason: string;
		class?: string;
		onSchedule: () => void;
		/** The menu opened; load what its items open. */
		onMenuOpen?: () => void;
		onPublish: () => Promise<void>;
		onDelete?: (event: MouseEvent) => void;
	}

	let {
		primary,
		scheduleLabel,
		busy,
		deleting,
		canOpenSchedule,
		canPublish,
		publishDisabledReason,
		class: className = '',
		onSchedule,
		onMenuOpen,
		onPublish,
		onDelete
	}: Props = $props();
	const blockedDescriptionId = $props.id();
	const editing = $derived(primary.kind === 'edit');
	const blockedReasons = $derived.by(() => {
		if (primary.kind === 'edit' || primary.enabled || busy) return [];
		if (primary.blockedReasons.length) return primary.blockedReasons;
		return primary.disabledReason ? [primary.disabledReason] : [];
	});
</script>

<div
	class={cn(
		'flex min-w-0 items-center justify-end gap-1.5 md:gap-2',
		// The date takes its own line on a phone rather than losing its end.
		editing && 'max-md:flex-wrap',
		className
	)}
	data-testid={editing ? 'composer-edit-actions' : 'composer-action-controls'}
>
	{#if primary.kind === 'edit'}
		<Button
			type="button"
			variant="outline"
			size="sm"
			class="max-w-full min-w-0 shrink gap-1.5 px-3 max-md:grow [@media(pointer:coarse)]:h-11"
			disabled={busy || !canOpenSchedule}
			onclick={onSchedule}
			aria-label={scheduleLabel
				? m.compose_change_schedule({ schedule: scheduleLabel })
				: m.compose_schedule()}
			data-testid="composer-edit-schedule"
		>
			<ThemeIcon role="calendar" class="size-3.5" />
			<span class="truncate">{scheduleLabel || m.compose_schedule()}</span>
		</Button>
		<Button
			variant="focal"
			size="sm"
			class="shrink-0 gap-1.5 px-3 max-md:grow [@media(pointer:coarse)]:h-11"
			onclick={primary.onSave}
			disabled={busy || !primary.enabled}
			data-testid="composer-save-changes"
		>
			{#if primary.saving}<ProtectedIcon
					icon="loading"
					class="size-3.5 animate-spin motion-reduce:animate-none"
				/>{/if}
			<span>{primary.saving ? m.common_saving() : m.common_save_changes()}</span>
		</Button>
	{:else if primary.plannedLabel}
		<Tooltip.Root>
			<Tooltip.Trigger>
				{#snippet child({ props })}
					<Button
						{...props}
						type="button"
						variant="outline"
						size="sm"
						class="min-w-0 flex-1 gap-1.5 px-3 md:flex-none [@media(pointer:coarse)]:h-11"
						disabled={primary.busy || deleting || !canOpenSchedule}
						aria-describedby={blockedReasons.length ? blockedDescriptionId : undefined}
						onclick={onSchedule}
						data-testid="composer-planned-date"
					>
						<ThemeIcon role="calendar" class="size-3.5" />
						<span class="truncate">{primary.plannedLabel}</span>
					</Button>
				{/snippet}
			</Tooltip.Trigger>
			{@render blockedTooltip()}
		</Tooltip.Root>
		{@render blockedDescription()}
	{:else if blockedReasons.length}
		{@const { label, onBlocked } = primary}
		<Tooltip.Root>
			<Tooltip.Trigger>
				{#snippet child({ props })}
					<Button
						{...props}
						type="button"
						size="sm"
						class="min-w-0 flex-1 cursor-not-allowed gap-1.5 border-transparent bg-disabled px-3 text-disabled-foreground shadow-none hover:bg-disabled active:transform-none active:bg-disabled md:flex-none [@media(pointer:coarse)]:h-11"
						aria-disabled="true"
						aria-describedby={blockedDescriptionId}
						onclick={onBlocked}
						data-testid="composer-primary-delivery-action"
					>
						<ThemeIcon role="calendar" class="size-3.5" />
						<span class="truncate">{label}</span>
					</Button>
				{/snippet}
			</Tooltip.Trigger>
			{@render blockedTooltip()}
		</Tooltip.Root>
		{@render blockedDescription()}
	{:else}
		{@const schedule = primary}
		<Tooltip.Tip label={schedule.enabled ? '' : schedule.disabledReason}>
			{#snippet trigger(tipProps)}
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<span
					{...tipProps}
					tabindex={!schedule.enabled ? 0 : undefined}
					class="inline-flex min-w-0 flex-1 md:flex-none"
				>
					<AsyncActionButton
						type="button"
						variant="focal"
						size="sm"
						class="h-8 min-w-0 flex-1 gap-1.5 px-3 md:flex-none [@media(pointer:coarse)]:h-11"
						disabled={!schedule.enabled}
						state={busy || schedule.busy ? 'pending' : 'idle'}
						onclick={schedule.onQuickSchedule}
						label={schedule.label}
						icon="calendar"
						announce={false}
						data-testid="composer-primary-delivery-action"
					/>
				</span>
			{/snippet}
		</Tooltip.Tip>
	{/if}
	{@render deliveryMenu()}
</div>

{#snippet blockedTooltip()}
	{#if blockedReasons.length}
		<Tooltip.Content class="max-w-xs">
			<ul class="space-y-1 text-sm">
				{#each blockedReasons as reason (reason)}<li>{reason}</li>{/each}
			</ul>
		</Tooltip.Content>
	{/if}
{/snippet}

{#snippet blockedDescription()}
	<span id={blockedDescriptionId} class="sr-only">{blockedReasons.join(' ')}</span>
{/snippet}

{#snippet deliveryMenu()}
	<DropdownMenu.Root onOpenChange={(opened) => opened && onMenuOpen?.()}>
		<DropdownMenu.Trigger>
			{#snippet child({ props })}
				<Button
					{...props}
					type="button"
					variant="outline"
					size="icon"
					class="size-8 shrink-0 [@media(pointer:coarse)]:size-11"
					disabled={busy || deleting}
					aria-label={m.compose_other_ways_to_publish()}
					data-testid={editing ? 'composer-edit-menu' : 'composer-delivery-menu'}
				>
					<ThemeIcon role="chevron-down" class="size-3.5" />
				</Button>
			{/snippet}
		</DropdownMenu.Trigger>
		<DropdownMenu.Content class={editing ? 'w-60' : 'w-64'} align="end">
			{#if primary.kind === 'schedule'}
				<DropdownMenu.Item
					disabled={!canOpenSchedule}
					reason={primary.disabledReason}
					onSelect={onSchedule}
				>
					<ThemeIcon role="calendar" class="size-4" />
					{scheduleLabel}
				</DropdownMenu.Item>
			{/if}
			<DropdownMenu.Item disabled={!canPublish} reason={publishDisabledReason} onSelect={onPublish}>
				<ThemeIcon role="send" class="size-4" />
				<span class="min-w-0">
					{m.compose_publish_now()}
					<!-- Menus explain a disabled row on hover, which touch does not have. -->
					{#if !canPublish && publishDisabledReason}<span
							aria-hidden="true"
							class="hidden text-xs text-balance text-foreground pointer-coarse:block"
							>{publishDisabledReason}</span
						>{/if}
				</span>
			</DropdownMenu.Item>
			{#if primary.kind === 'edit' && primary.onMoveToDrafts}
				<DropdownMenu.Item onclick={primary.onMoveToDrafts} data-testid="composer-move-to-drafts">
					<ThemeIcon role="file" class="size-4" />
					{m.compose_move_to_drafts()}
				</DropdownMenu.Item>
			{/if}
			{#if onDelete}
				<DropdownMenu.Separator />
				<DropdownMenu.Item
					class="text-destructive focus:text-destructive"
					disabled={deleting}
					onclick={(event) => onDelete?.(event as MouseEvent)}
					data-testid="composer-delete"
				>
					{#if deleting}
						<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
					{:else}
						<ThemeIcon role="delete" class="size-4" />
					{/if}
					{m.common_delete()}
				</DropdownMenu.Item>
			{/if}
		</DropdownMenu.Content>
	</DropdownMenu.Root>
{/snippet}
