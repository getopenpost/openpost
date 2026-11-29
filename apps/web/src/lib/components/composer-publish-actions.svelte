<script lang="ts">
	import { Tip } from '$lib/components/ui/tooltip';
	import { mergeProps } from 'bits-ui';
	import { Button } from '$lib/components/ui/button';
	import AsyncActionButton from './async-action-button.svelte';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import { ProtectedIcon, ThemeIcon } from '$lib/themes/icons';
	import { cn } from '$lib/utils';

	interface Props {
		scheduleLabel: string;
		quickScheduleLabel: string;
		publishLabel: string;
		moreLabel: string;
		deleteLabel?: string;
		busy?: boolean;
		deleting?: boolean;
		quickScheduleBusy?: boolean;
		canOpenSchedule?: boolean;
		canQuickSchedule?: boolean;
		canPublish?: boolean;
		quickScheduleDisabledReason?: string;
		scheduleDisabledReason?: string;
		publishDisabledReason?: string;
		/** Why the primary action cannot run yet. The blocked primary stays focusable and lists them. */
		blockedReasons?: string[];
		/** Keyboard shortcut for the primary action, shown in its tooltip. */
		shortcutHint?: string;
		class?: string;
		onSchedule: () => void;
		onQuickSchedule: () => void | Promise<void>;
		onPublish: () => void | Promise<void>;
		onDelete?: (event: MouseEvent) => void | Promise<void>;
		/** Runs when someone activates the blocked primary, for example to show the first issue. */
		onBlocked?: () => void;
	}

	let {
		scheduleLabel,
		quickScheduleLabel,
		publishLabel,
		moreLabel,
		deleteLabel = '',
		busy = false,
		deleting = false,
		quickScheduleBusy = false,
		canOpenSchedule = true,
		canQuickSchedule = true,
		canPublish = true,
		quickScheduleDisabledReason = '',
		scheduleDisabledReason = '',
		publishDisabledReason = '',
		blockedReasons = [],
		shortcutHint = '',
		class: className = '',
		onSchedule,
		onQuickSchedule,
		onPublish,
		onDelete,
		onBlocked
	}: Props = $props();
	const blockedDescriptionId = $props.id();
	// A disabled primary always explains itself: listed blockers, or the plain reason.
	const reasons = $derived(
		blockedReasons.length > 0
			? blockedReasons
			: quickScheduleDisabledReason
				? [quickScheduleDisabledReason]
				: []
	);
	const blocked = $derived(!canQuickSchedule && !busy && reasons.length > 0);
</script>

<div
	class={cn('flex min-w-0 items-center justify-end gap-1.5 md:gap-2', className)}
	data-testid="composer-action-controls"
>
	{#if blocked}
		<p
			class="hidden min-w-0 flex-1 truncate text-end text-xs text-muted-foreground sm:block"
			aria-hidden="true"
			data-testid="composer-primary-blocked-reason"
		>
			{reasons[0]}
		</p>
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
						onclick={() => onBlocked?.()}
						data-testid="composer-primary-delivery-action"
					>
						<ThemeIcon role="calendar" class="size-3.5" />
						<span class="truncate">{quickScheduleLabel}</span>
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
		<Tip
			label={quickScheduleLabel}
			hint={canQuickSchedule ? '' : quickScheduleDisabledReason}
			shortcut={canQuickSchedule ? shortcutHint : ''}
		>
			{#snippet trigger(tipProps)}
				<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<span
					{...tipProps}
					tabindex={!canQuickSchedule ? 0 : undefined}
					class="inline-flex min-w-0 flex-1 md:flex-none"
				>
					<AsyncActionButton
						type="button"
						size="sm"
						class="h-11 min-w-0 flex-1 gap-1.5 px-3 md:h-8 md:flex-none"
						disabled={!canQuickSchedule}
						state={busy || quickScheduleBusy ? 'pending' : 'idle'}
						onclick={onQuickSchedule}
						label={quickScheduleLabel}
						icon="calendar"
						announce={false}
						data-testid="composer-primary-delivery-action"
					/>
				</span>
			{/snippet}
		</Tip>
	{/if}
	<DropdownMenu.Root>
		<DropdownMenu.Trigger>
			{#snippet child({ props })}
				<Tip label={moreLabel}>
					{#snippet trigger(tipProps)}
						<Button
							{...mergeProps(tipProps, props)}
							type="button"
							variant="outline"
							size="icon"
							class="size-11 shrink-0 md:size-8"
							disabled={busy || deleting}
							aria-label={moreLabel}
							data-testid="composer-delivery-menu"
						>
							<ThemeIcon role="chevron-down" class="size-3.5" />
						</Button>
					{/snippet}
				</Tip>
			{/snippet}
		</DropdownMenu.Trigger>
		<DropdownMenu.Content class="w-64" align="end">
			<DropdownMenu.Item
				disabled={!canOpenSchedule}
				reason={canOpenSchedule ? undefined : scheduleDisabledReason}
				onSelect={onSchedule}
			>
				<ThemeIcon role="calendar" class="size-4" />
				{scheduleLabel}
			</DropdownMenu.Item>
			<DropdownMenu.Item
				disabled={!canPublish}
				reason={canPublish ? undefined : publishDisabledReason}
				onSelect={onPublish}
			>
				<ThemeIcon role="send" class="size-4" />
				{publishLabel}
			</DropdownMenu.Item>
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
					{deleteLabel}
				</DropdownMenu.Item>
			{/if}
		</DropdownMenu.Content>
	</DropdownMenu.Root>
</div>
