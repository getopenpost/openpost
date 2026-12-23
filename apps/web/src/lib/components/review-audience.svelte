<!-- Who approves: a client in the workspace, or whoever holds a link. -->
<script lang="ts">
	import type { ReviewLink, WorkspaceTeam } from '@openpost/query-catalog';
	import * as Tabs from '@openpost/ui/components/tabs';
	import { Button } from '@openpost/ui/components/button';
	import AppSelect from './app-select.svelte';
	import {
		reviewLinkDay,
		reviewLinkDays,
		reviewLinkExpiry,
		reviewLinkPromise
	} from '#lib/review-links.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		clients,
		linksAllowed,
		posts,
		by = $bindable(),
		reviewerId = $bindable(),
		days = $bindable(),
		disabled = false,
		existing,
		onNewLink
	}: {
		clients: NonNullable<WorkspaceTeam['members']>;
		linksAllowed: boolean;
		/** How many posts the link would cover. */
		posts: number;
		by: 'person' | 'link';
		reviewerId: string;
		days: number;
		disabled?: boolean;
		/** The open link these posts already went through, which can carry the new version. */
		existing?: ReviewLink;
		onNewLink?: () => void;
	} = $props();
	const reviewer = $derived(clients.find((member) => member.user_id === reviewerId));
</script>

{#if linksAllowed && clients.length}
	<Tabs.Root bind:value={() => by, (value) => (by = value === 'link' ? 'link' : 'person')}>
		<Tabs.List aria-label={m.review_send_how()}>
			<Tabs.Trigger value="person" {disabled}>{m.review_by_person()}</Tabs.Trigger>
			<Tabs.Trigger value="link" {disabled}>{m.review_by_link()}</Tabs.Trigger>
		</Tabs.List>
	</Tabs.Root>
{/if}
{#if by === 'link' && existing}
	<div class="grid min-w-0 justify-items-start gap-1">
		<p class="text-sm text-pretty">
			{m.review_link_same({ date: reviewLinkDay(existing.expires_at) })}
		</p>
		<Button variant="link" size="sm" class="px-0" onclick={onNewLink} {disabled}
			>{m.review_link_new()}</Button
		>
	</div>
{:else if by === 'link'}
	<div class="grid min-w-0 gap-2">
		<p class="text-sm text-pretty">{reviewLinkPromise(reviewLinkExpiry(days), posts)}</p>
		<div class="flex flex-wrap items-center justify-between gap-2">
			<AppSelect
				class="w-36"
				value={String(days)}
				options={reviewLinkDays.map((count) => ({
					value: String(count),
					label: m.public_profile_days_many({ count })
				}))}
				onValueChange={(value) => (days = Number(value))}
				ariaLabel={m.accounts_links_expires()}
				{disabled}
			/>
			<Button variant="link" size="sm" href={resolveAppPath('/review')}
				>{m.review_links_title()}</Button
			>
		</div>
	</div>
{:else if clients.length === 1 && reviewer}
	<div class="grid min-w-0 text-sm">
		{#if reviewer.display_name}<bdi class="font-medium wrap-anywhere">{reviewer.display_name}</bdi
			>{/if}
		<bdi class="wrap-anywhere text-muted-foreground">{reviewer.email}</bdi>
	</div>
{:else if clients.length}
	<AppSelect
		value={reviewerId}
		options={clients.map((member) => ({
			value: member.user_id,
			label: member.display_name ? `${member.display_name} · ${member.email}` : member.email
		}))}
		onValueChange={(value) => (reviewerId = value)}
		ariaLabel={m.review_client()}
		placeholder={m.review_client()}
		{disabled}
	/>
{/if}
