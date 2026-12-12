<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import AsyncActionButton from './async-action-button.svelte';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import * as Tooltip from '#lib/components/ui/tooltip/index.ts';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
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
		onPublish,
		onDelete
	}: Props = $props();
	const blockedDescriptionId = $props.id();
</script>

<div
	class={cn('flex min-w-0 items-center justify-end gap-1.5 md:gap-2', className)}
	data-testid={primary.kind === 'edit' ? 'composer-edit-actions' : 'composer-action-controls'}
>
	{#if primary.kind === 'edit'}
		<Button
			type="button"
			variant="outline"
			size="sm"
			class="h-11 min-w-0 gap-1.5 px-3 md:h-8"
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
			size="sm"
			class="h-11 shrink-0 gap-1.5 px-3 md:h-8"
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
	{:else}
		{@const schedule = primary}
		{@const reasons =
			schedule.blockedReasons.length > 0
				? schedule.blockedReasons
				: schedule.disabledReason
					? [schedule.disabledReason]
					: []}
		{#if !schedule.enabled && !busy && reasons.length > 0}
			<Tooltip.Root>
				<Tooltip.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							type="button"
							size="sm"
							class="h-11 min-w-0 flex-1 cursor-not-allowed gap-1.5 border-transparent bg-disabled px-3 text-disabled-foreground shadow-none hover:bg-disabled active:transform-none md:h-8 md:flex-none"
							aria-disabled="true"
							aria-describedby={blockedDescriptionId}
							onclick={schedule.onBlocked}
							data-testid="composer-primary-delivery-action"
						>
							<ThemeIcon role="calendar" class="size-3.5" />
							<span class="truncate">{schedule.label}</span>
						</Button>
					{/snippet}
				</Tooltip.Trigger>
				<Tooltip.Content class="max-w-xs">
					<ul class="space-y-1 text-sm">
						{#each reasons as reason (reason)}<li>{reason}</li>{/each}
					</ul>
				</Tooltip.Content>
			</Tooltip.Root>
			<span id={blockedDescriptionId} class="sr-only">{reasons.join(' ')}</span>
		{:else}
			<Tip label={schedule.enabled ? '' : schedule.disabledReason}>
				{#snippet trigger(tipProps)}
					<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
					<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
					<span
						{...tipProps}
						tabindex={!schedule.enabled ? 0 : undefined}
						class="inline-flex min-w-0 flex-1 md:flex-none"
					>
						<AsyncActionButton
							type="button"
							size="sm"
							class="h-11 min-w-0 flex-1 gap-1.5 px-3 md:h-8 md:flex-none"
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
			</Tip>
		{/if}
	{/if}
	<DropdownMenu.Root>
		<DropdownMenu.Trigger>
			{#snippet child({ props })}
				<Button
					{...props}
					type="button"
					variant="outline"
					size="icon"
					class="size-11 shrink-0 md:size-8"
					disabled={busy || deleting}
					aria-label={m.compose_other_ways_to_publish()}
					data-testid={primary.kind === 'edit' ? 'composer-edit-menu' : 'composer-delivery-menu'}
				>
					<ThemeIcon role="chevron-down" class="size-3.5" />
				</Button>
			{/snippet}
		</DropdownMenu.Trigger>
		<DropdownMenu.Content class={primary.kind === 'edit' ? 'w-60' : 'w-64'} align="end">
			{#if primary.kind === 'schedule'}
				<DropdownMenu.Item
					disabled={!canOpenSchedule}
					reason={canOpenSchedule ? undefined : primary.disabledReason}
					onSelect={onSchedule}
				>
					<ThemeIcon role="calendar" class="size-4" />
					{scheduleLabel}
				</DropdownMenu.Item>
			{/if}
			<DropdownMenu.Item
				disabled={!canPublish}
				reason={canPublish ? undefined : publishDisabledReason}
				onSelect={onPublish}
			>
				<ThemeIcon role="send" class="size-4" />
				{m.compose_publish_now()}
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
</div>
