<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { NativeSelect } from '@openpost/ui/components/native-select';
	import { m } from '#lib/paraglide/messages.js';
	import { formatDate, formatRelativeTime } from '#lib/relative-time.ts';
	import { customerDirectoryOptions, type CustomerFilter } from '#lib/query/owner-customers.ts';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ItemList from '#lib/components/item-list.svelte';
	import ItemRow from '#lib/components/item-row.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import CustomerProfile from './CustomerProfile.svelte';

	let {
		userId,
		filter,
		draft,
		onMessage,
		onFeedback
	}: {
		userId?: string;
		filter?: string;
		draft?: string;
		onMessage: (id: string, text?: string) => void;
		onFeedback: (id: string) => void;
	} = $props();

	const filters = $derived({
		all: m.common_all(),
		real: m.owner_live(),
		test: m.owner_tests(),
		active: m.owner_active(),
		trialing: m.owner_trials(),
		canceling: m.owner_ending(),
		canceled: m.owner_ended(),
		past_due: m.settings_billing_status_past_due(),
		none: m.settings_billing_status_none()
	} satisfies Record<CustomerFilter, string>);
	let selected = $state(untrack(() => (draft ? '' : (userId ?? ''))));
	function isFilter(value?: string): value is CustomerFilter {
		return !!value && Object.hasOwn(filters, value);
	}
	let scope = $state<CustomerFilter>(untrack(() => (isFilter(filter) ? filter : 'all')));
	const id = $props.id();
	let input = $state<HTMLInputElement | null>(null);
	let search = $state('');
	let query = $state('');
	let offset = $state(0);
	const waiting = $derived(search.trim() !== query);
	const directory = createQuery(() => ({
		...customerDirectoryOptions(query, scope, offset),
		enabled: !selected && !waiting
	}));

	$effect(() => {
		const value = search.trim();
		if (value === query) return;
		const timer = setTimeout(() => {
			offset = 0;
			query = value;
		}, 200);
		return () => clearTimeout(timer);
	});

	function choose(personId: string) {
		if (draft) onMessage(personId, draft);
		else {
			selected = personId;
			void tick().then(() => document.getElementById(id)?.focus());
		}
	}

	function back() {
		const row = id + selected;
		selected = '';
		void tick().then(() => (document.getElementById(row) ?? input)?.focus());
	}

	function changePage(next: number) {
		offset = next;
		input?.focus();
	}
</script>

{#if selected}
	<CustomerProfile backId={id} userId={selected} {onMessage} {onFeedback} onBack={back} />
{:else}
	<div class="min-w-0 space-y-3">
		{#if draft}<p class="text-sm">{m.owner_send_coupon()}</p>{/if}
		<div class="flex flex-wrap gap-2">
			<div class="min-w-0 grow basis-60">
				<Input
					bind:ref={input}
					type="search"
					bind:value={search}
					maxlength={160}
					aria-label={m.owner_customer_search()}
					placeholder={m.owner_customer_search()}
				/>
			</div>
			<div class="min-w-0 grow basis-48">
				<NativeSelect
					bind:value={scope}
					aria-label={m.owner_customer_filter()}
					onchange={() => (offset = 0)}
				>
					{#each Object.entries(filters) as [value, label] (value)}
						<option {value}>{label}</option>
					{/each}
				</NativeSelect>
			</div>
		</div>
		{#if waiting || directory.isPending}
			<PageLoading label={m.common_loading()} />
		{:else if directory.isError}
			<InlineNotice tone="error" message={m.owner_customer_directory_error()}>
				{#snippet actions()}
					<Button variant="outline" onclick={() => void directory.refetch()}
						>{m.common_retry()}</Button
					>
				{/snippet}
			</InlineNotice>
		{:else if directory.data}
			{#if directory.data.people?.length}
				<ItemList class="mx-1">
					{#each directory.data.people as person (person.id)}
						<ItemRow
							targetId={id + person.id}
							onclick={() => choose(person.id)}
							targetLabel={[person.name, person.email, person.test && m.owner_active_test()]
								.filter(Boolean)
								.join(' ')}
						>
							{#snippet title()}
								<span class="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
									<span dir="auto" class="min-w-0 grow basis-36 truncate text-ui-start"
										>{person.name || person.email}</span
									>
									{#if person.test}
										<Badge tone="warning" class="max-w-full whitespace-normal"
											>{m.owner_active_test()}</Badge
										>
									{/if}
									<span class="text-xs font-normal text-muted-foreground">
										{#if person.active}
											{m.settings_instance_last_active()} · {formatRelativeTime(person.active)}
										{:else}
											{m.public_profile_joined({ date: formatDate(person.joined) })}
										{/if}
									</span>
								</span>
							{/snippet}
							{#snippet detail()}<bdi>{person.email}</bdi>{/snippet}
						</ItemRow>
					{/each}
				</ItemList>
			{:else}
				<EmptyState
					size="sm"
					themeIconRole="search"
					title={query || scope !== 'all' || offset
						? m.owner_customer_no_results()
						: m.owner_customer_empty()}
				/>
			{/if}
			{#if offset || directory.data.more}
				<div class="flex flex-wrap justify-end gap-2">
					{#if offset}
						<Button variant="outline" onclick={() => changePage(Math.max(0, offset - 30))}
							>{m.common_previous()}</Button
						>
					{/if}
					{#if directory.data.more}
						<Button variant="outline" onclick={() => changePage(offset + 30)}
							>{m.common_next()}</Button
						>
					{/if}
				</div>
			{/if}
		{/if}
	</div>
{/if}
