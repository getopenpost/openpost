<script lang="ts">
	import CustomerAvatar from './CustomerAvatar.svelte';
	import { tick, untrack } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Label } from '@openpost/ui/components/label';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { Input } from '@openpost/ui/components/input';
	import AppSelect from '#lib/components/app-select.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import { formatDate, formatRelativeTime } from '#lib/relative-time.ts';
	import { customerDirectoryOptions, type CustomerFilter } from '#lib/query/owner-customers.ts';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ItemList from '#lib/components/item-list.svelte';
	import ItemRow from '#lib/components/item-row.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import OwnerEmail from './OwnerEmail.svelte';
	import { emailRestriction, type Recipient } from './OwnerEmail.ts';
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
	let recipients = $state.raw<Recipient[]>();
	let writing = $state(false);
	let subject = $state('');
	let message = $state('');
	let queued = $state<number>();
	const changes = getOptionalUnsavedChanges();
	const unsentEmail = $derived(
		Boolean(recipients && queued === undefined && (subject.trim() || message.trim()))
	);
	$effect(() => {
		changes?.set(id, unsentEmail, m.settings_unsaved_changes());
		return () => changes?.clear(id);
	});
	const limit = 20;
	const waiting = $derived(search.trim() !== query);
	const directory = createQuery(() => ({
		...customerDirectoryOptions(query, scope, offset),
		enabled: !selected && !waiting && !writing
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
	function pick(reset: boolean) {
		selected = '';
		writing = false;
		if (reset) recipients = [];
		void tick().then(() => input?.focus());
	}

	function remove(userId: string) {
		recipients = recipients?.filter((p) => p.id !== userId);
	}

	function toggle(person: Recipient, checked: boolean) {
		if (!checked) return remove(person.id);
		if (
			!recipients ||
			emailRestriction(person) ||
			recipients.length >= limit ||
			recipients.some((p) => p.id === person.id)
		)
			return;
		recipients = [...recipients, person];
	}

	function write(person?: Recipient) {
		if (person) recipients = [person];
		writing = true;
		void tick().then(() => document.getElementById(id + '-compose')?.focus());
	}

	async function closeEmail() {
		if (changes && !(await changes.confirmDiscard('navigation', id))) return;
		writing = false;
		recipients = undefined;
		subject = '';
		message = '';
		queued = undefined;
		void tick().then(() =>
			(document.getElementById(id + '-email') ?? document.getElementById(id))?.focus()
		);
	}
</script>

{#if writing && recipients}
	<OwnerEmail
		id={id + '-compose'}
		{recipients}
		bind:subject
		bind:message
		bind:queued
		onChoose={pick}
		onClose={closeEmail}
	/>
{:else if selected}
	<CustomerProfile
		onEmail={write}
		backId={id}
		userId={selected}
		{onMessage}
		{onFeedback}
		onBack={back}
	/>
{:else}
	<div class="min-w-0 space-y-3">
		{#if recipients}
			<div class="space-y-2 text-sm">
				<div class="flex flex-wrap items-center gap-2">
					<h3 class="font-medium">{m.owner_email_recipients()}</h3>
					<span role="status" class="grow text-muted-foreground tabular-nums"
						>{m.common_selected({ count: recipients.length })}</span
					>
					<Button variant="ghost" onclick={closeEmail}>{m.common_cancel()}</Button>
					<Button variant="focal" disabled={!recipients.length} onclick={() => write()}
						>{m.owner_email_write()}</Button
					>
				</div>
				<p class="text-xs text-muted-foreground">
					{recipients.length >= limit ? m.owner_email_limit() : m.owner_email_pick()}
				</p>
				{#if recipients.length}
					<div class="flex max-h-32 flex-wrap gap-1 overflow-y-auto p-1">
						{#each recipients as person (person.id)}
							<Button
								size="sm"
								variant="secondary"
								class="max-w-full"
								aria-label={m.owner_email_remove({ email: person.email })}
								onclick={() => remove(person.id)}
							>
								<bdi class="min-w-0 truncate">{person.email}</bdi>
								<ThemeIcon role="close" />
							</Button>
						{/each}
					</div>
				{/if}
			</div>
		{/if}
		{#if draft}<p class="text-sm">{m.owner_send_coupon()}</p>{/if}
		<div class="flex flex-wrap gap-2">
			<div class="relative min-w-0 grow basis-60">
				<ThemeIcon
					role="search"
					class="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
				/>
				<Input
					class="ps-9"
					bind:ref={input}
					type="search"
					bind:value={search}
					maxlength={160}
					aria-label={m.owner_customer_search()}
					placeholder={m.common_search()}
				/>
			</div>
			<div class="min-w-0 grow basis-48">
				<AppSelect
					bind:value={scope}
					ariaLabel={m.owner_customer_filter()}
					onValueChange={() => (offset = 0)}
					icon="filter"
					options={Object.entries(filters).map(([value, label]) => ({ value, label }))}
				/>
			</div>
			{#if !draft && !recipients}
				<Button id={id + '-email'} variant="outline" onclick={() => pick(true)}
					><ThemeIcon role="mail" />{m.owner_email_customers()}</Button
				>
			{/if}
		</div>
		{#if waiting || directory.isPending}
			<PageLoading label={m.common_loading()} />
		{:else if directory.isError}
			<InlineNotice
				tone={directory.data ? 'warning' : 'error'}
				message={m.owner_customer_directory_error()}
			>
				{#snippet actions()}
					<Button variant="outline" onclick={() => void directory.refetch()}
						>{m.common_retry()}</Button
					>
				{/snippet}
			</InlineNotice>
		{/if}
		{#if !waiting && directory.data}
			{#if directory.data.people?.length}
				<ItemList class="mx-1">
					{#each directory.data.people as person (person.id)}
						{#if recipients}
							{@const restriction = emailRestriction(person)}
							{@const checked = recipients.some((p) => p.id === person.id)}
							{@const disabled = !checked && (!!restriction || recipients.length >= limit)}
							<ItemRow selected={checked}>
								{#snippet title()}
									<Label class={['w-full gap-3 text-sm', !disabled && 'cursor-pointer']}>
										<Checkbox
											{checked}
											{disabled}
											onCheckedChange={(value) => toggle(person, value)}
										/>
										<CustomerAvatar {person} />
										<span class="min-w-0 grow space-y-0.5 wrap-anywhere">
											<span class="flex flex-wrap items-center gap-1">
												<bdi>{person.name || person.email}</bdi>
												{#if person.test}<Badge tone="warning">{m.owner_active_test()}</Badge>{/if}
											</span>
											{#if person.name && person.name !== person.email}<bdi
													class="block text-xs font-normal text-muted-foreground"
													>{person.email}</bdi
												>{/if}
											{#if restriction}<span class="block text-xs font-normal text-muted-foreground"
													>{restriction}</span
												>{/if}
										</span>
									</Label>
								{/snippet}
							</ItemRow>
						{:else}
							<ItemRow
								targetId={id + person.id}
								onclick={() => choose(person.id)}
								targetLabel={[person.name, person.email, person.test && m.owner_active_test()]
									.filter(Boolean)
									.join(' ')}
							>
								{#snippet leading()}<CustomerAvatar {person} />{/snippet}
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
								{#snippet detail()}{#if person.name && person.name !== person.email}<bdi
											dir="auto"
											class="block truncate text-ui-start">{person.email}</bdi
										>{/if}{/snippet}
							</ItemRow>
						{/if}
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
