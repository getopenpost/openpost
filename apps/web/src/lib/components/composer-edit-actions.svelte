<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { mergeProps } from 'bits-ui';
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { cn } from '#lib/utils.ts';

	interface Props {
		/** When the post goes out, for example "Tomorrow 17:00"; empty when it has no time. */
		scheduleLabel: string;
		saving?: boolean;
		busy?: boolean;
		deleting?: boolean;
		canSave?: boolean;
		canOpenSchedule?: boolean;
		canPublish?: boolean;
		publishDisabledReason?: string;
		class?: string;
		onSchedule: () => void;
		onSave: () => void | Promise<void>;
		onPublish: () => void | Promise<void>;
		onMoveToDrafts?: () => void | Promise<void>;
		onDelete: (event: MouseEvent) => void;
	}

	let {
		scheduleLabel,
		saving = false,
		busy = false,
		deleting = false,
		canSave = true,
		canOpenSchedule = true,
		canPublish = true,
		publishDisabledReason = '',
		class: className = '',
		onSchedule,
		onSave,
		onPublish,
		onMoveToDrafts,
		onDelete
	}: Props = $props();
</script>

<div
	class={cn('flex min-w-0 items-center justify-end gap-1.5 md:gap-2', className)}
	data-testid="composer-edit-actions"
>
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
		onclick={() => onSave()}
		disabled={busy || !canSave}
		data-testid="composer-save-changes"
	>
		{#if saving}<ProtectedIcon
				icon="loading"
				class="size-3.5 animate-spin motion-reduce:animate-none"
			/>{/if}
		<span>{saving ? m.compose_saving_changes() : m.compose_save_changes()}</span>
	</Button>
	<DropdownMenu.Root>
		<DropdownMenu.Trigger>
			{#snippet child({ props })}
				<Tip label={m.compose_other_ways_to_publish()}>
					{#snippet trigger(tipProps)}
						<Button
							{...mergeProps(tipProps, props)}
							type="button"
							variant="outline"
							size="icon"
							class="size-11 shrink-0 md:size-8"
							disabled={busy || deleting}
							aria-label={m.compose_other_ways_to_publish()}
							data-testid="composer-edit-menu"
						>
							<ThemeIcon role="chevron-down" class="size-3.5" />
						</Button>
					{/snippet}
				</Tip>
			{/snippet}
		</DropdownMenu.Trigger>
		<DropdownMenu.Content class="w-60" align="end">
			<DropdownMenu.Item
				disabled={!canPublish}
				reason={canPublish ? undefined : publishDisabledReason}
				onSelect={() => onPublish()}
			>
				<ThemeIcon role="send" class="size-4" />
				{m.compose_publish_now()}
			</DropdownMenu.Item>
			{#if onMoveToDrafts}
				<DropdownMenu.Item onclick={() => onMoveToDrafts?.()} data-testid="composer-move-to-drafts">
					<ThemeIcon role="file" class="size-4" />
					{m.compose_move_to_drafts()}
				</DropdownMenu.Item>
			{/if}
			<DropdownMenu.Separator />
			<DropdownMenu.Item
				class="text-destructive focus:text-destructive"
				disabled={deleting}
				onclick={(event) => onDelete(event as MouseEvent)}
				data-testid="composer-delete"
			>
				{#if deleting}
					<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
				{:else}
					<ThemeIcon role="delete" class="size-4" />
				{/if}
				{m.common_delete()}
			</DropdownMenu.Item>
		</DropdownMenu.Content>
	</DropdownMenu.Root>
</div>
