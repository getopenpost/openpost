<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import InboxCollectionIssues, {
		type CollectionIssue
	} from '#lib/components/inbox-collection-issues.svelte';
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { formatShortcut } from '#lib/shortcuts.ts';

	let {
		issues,
		issuesDescription,
		refreshLabel,
		refreshTestId,
		refreshing,
		refreshDisabled,
		onrefresh,
		onshortcuts,
		onmarkall,
		markingAll = false
	}: {
		issues: CollectionIssue[];
		issuesDescription: string;
		refreshLabel: string;
		refreshTestId: string;
		refreshing: boolean;
		refreshDisabled: boolean;
		onrefresh: () => void;
		onshortcuts: () => void;
		/** Omit when nothing matches. */
		onmarkall?: () => void;
		markingAll?: boolean;
	} = $props();
</script>

<div class="flex items-center gap-1 sm:gap-2">
	<InboxCollectionIssues {issues} description={issuesDescription} />
	<Button href="/grow" variant="ghost" class="max-sm:hidden" data-testid="inbox-find-people">
		<ThemeIcon role="users" class="size-4" />{m.grow_find_people()}
	</Button>
	<Button
		variant="outline"
		size="icon-sm"
		aria-label={refreshLabel}
		onclick={onrefresh}
		disabled={refreshing || refreshDisabled}
		data-testid={refreshTestId}
	>
		<ThemeIcon
			role="refresh"
			class={refreshing ? 'size-4 animate-spin motion-reduce:animate-none' : 'size-4'}
		/>
	</Button>
	<DropdownMenu.Root>
		<DropdownMenu.Trigger>
			{#snippet child({ props })}
				<Button {...props} variant="outline" size="icon-sm" aria-label={m.common_more_actions()}>
					<ThemeIcon role="more-horizontal" class="size-4" />
				</Button>
			{/snippet}
		</DropdownMenu.Trigger>
		<DropdownMenu.Content align="end" class="w-60">
			{#if onmarkall}
				<DropdownMenu.Item
					disabled={markingAll}
					reason={markingAll ? m.common_saving() : undefined}
					onSelect={onmarkall}
				>
					<ThemeIcon role="check" class="size-4" />{m.common_mark_all_read()}
				</DropdownMenu.Item>
			{/if}
			<DropdownMenu.Item onSelect={onshortcuts}>
				<ThemeIcon role="key" class="size-4" />{m.common_keyboard_shortcuts()}
				<DropdownMenu.Shortcut>{formatShortcut('?')}</DropdownMenu.Shortcut>
			</DropdownMenu.Item>
			<DropdownMenu.Item class="sm:hidden">
				{#snippet child({ props })}
					<a {...props} href="/grow">
						<ThemeIcon role="users" class="size-4" />{m.grow_find_people()}
					</a>
				{/snippet}
			</DropdownMenu.Item>
		</DropdownMenu.Content>
	</DropdownMenu.Root>
</div>
