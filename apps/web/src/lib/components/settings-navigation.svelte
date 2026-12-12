<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import * as Select from '@openpost/ui/components/select';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import {
		getSettingsDestinations,
		settingsDestinationIcons,
		type SettingsAccess,
		type SettingsDestination,
		type SettingsDestinationID,
		type SettingsDestinationGroup
	} from '#lib/settings-navigation.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';

	interface Props {
		active: SettingsDestinationID;
		access: SettingsAccess;
	}

	let { active, access }: Props = $props();

	const allDestinations = $derived(getSettingsDestinations(access));
	const activeDestination = $derived(
		allDestinations.find((destination) => destination.id === active) ?? allDestinations[0]
	);
	const activeLabel = $derived(activeDestination?.label ?? m.common_general());
	const visibleGroups = $derived(
		(
			[
				{ id: 'you', label: m.settings_group_you() },
				{
					id: 'workspace',
					label: workspaceCtx.currentWorkspace?.name || m.settings_workspace()
				},
				{ id: 'organization', label: m.settings_audit_organization() },
				{ id: 'instance', label: m.settings_instance() }
			] as const
		)
			.map((group) => ({
				...group,
				destinations: destinationsInGroup(group.id)
			}))
			.filter((group) => group.destinations.length > 0)
	);

	function destinationsInGroup(group: SettingsDestinationGroup) {
		return allDestinations.filter((destination) => destination.group === group);
	}

	function destinationHref(destination: SettingsDestinationID): string {
		return `/settings?tab=${destination}`;
	}

	function openDestination(destination: SettingsDestinationID) {
		void goto(resolveAppPath(destinationHref(destination)));
	}
</script>

{#snippet destinationLink(destination: SettingsDestination)}
	<a
		href={resolveAppPath(destinationHref(destination.id))}
		data-settings-tab={destination.id}
		data-cuelume-toggle="toggle"
		class={[
			'flex min-h-9 items-center gap-2.5 rounded-md px-2.5 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11',
			active === destination.id
				? 'bg-navigation-active font-medium text-navigation-active-foreground'
				: 'text-muted-foreground hover:bg-navigation-hover/50 hover:text-foreground'
		]}
		aria-current={active === destination.id ? 'page' : undefined}
	>
		<ThemeIcon role={settingsDestinationIcons[destination.id]} class="size-4 shrink-0" />
		<span class="min-w-0 truncate">{destination.label}</span>
	</a>
{/snippet}

<div class="min-w-0" data-testid="settings-navigation">
	<div class="xl:hidden">
		<Select.Root
			type="single"
			value={active}
			onValueChange={(value) => value && openDestination(value as SettingsDestinationID)}
		>
			<Select.Trigger class="min-h-11 w-full" aria-label={m.common_settings()}>
				{activeLabel}
			</Select.Trigger>
			<Select.Content>
				{#each visibleGroups as group, index (group.id)}
					{#if index > 0}<Select.Separator />{/if}
					<Select.Group>
						<Select.GroupHeading>{group.label}</Select.GroupHeading>
						{#each group.destinations as destination (destination.id)}
							<Select.Item value={destination.id}>{destination.label}</Select.Item>
						{/each}
					</Select.Group>
				{/each}
			</Select.Content>
		</Select.Root>
	</div>

	<nav class="hidden xl:block" aria-label={m.settings_groups_label()}>
		<p class="mt-3.5 mb-4 px-2.5 text-sm font-semibold">{m.common_settings()}</p>
		{#each visibleGroups as group, index (group.id)}
			<div class={index > 0 ? 'mt-4 border-t pt-4' : ''}>
				<p class="mb-1 truncate px-2.5 text-xs font-medium text-muted-foreground/80">
					{group.label}
				</p>
				<div class="space-y-0.5">
					{#each group.destinations as destination (destination.id)}
						{@render destinationLink(destination)}
					{/each}
				</div>
			</div>
		{/each}
	</nav>
</div>
