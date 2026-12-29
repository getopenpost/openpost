<script lang="ts">
	import CustomerAvatar from './CustomerAvatar.svelte';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { customerOptions } from '#lib/query/owner-customers.ts';
	import { formatDateTime } from '#lib/relative-time.ts';
	import { formatCount } from '#lib/format-number.ts';
	import { emailRestriction, type Recipient } from './OwnerEmail.ts';
	import CustomerReview from './CustomerReview.svelte';
	import Subscription from './Subscription.svelte';
	import { planName, subscriptionLabel, type Review } from './Customer.ts';

	let {
		backId,
		userId,
		onBack,
		onMessage,
		onEmail,
		onFeedback
	}: {
		backId: string;
		userId: string;
		onBack: () => void;
		onMessage: (id: string, text?: string) => void;
		onEmail: (person: Recipient) => void;
		onFeedback: (id: string) => void;
	} = $props();

	const cache = useQueryClient();
	const profile = createQuery(() => customerOptions(userId));
	const person = $derived(profile.data?.person);
	const organizations = $derived(profile.data?.organizations ?? []);
	let billing = $state('');
	let review = $state.raw<Review>();
	let open = $state(false);

	function inspect(target: Review) {
		review = target;
		open = true;
	}

	function refresh() {
		void cache.invalidateQueries({ queryKey: ['owner'] });
	}
</script>

<div class="min-w-0 space-y-4 text-sm wrap-anywhere">
	<Button id={backId} variant="ghost" size="sm" onclick={onBack}>
		<ThemeIcon role="arrow-left" />{m.owner_customers()}
	</Button>
	{#if profile.isError}
		<InlineNotice tone={person ? 'warning' : 'error'} message={m.owner_customer_unavailable()}>
			{#snippet actions()}
				<Button variant="outline" onclick={() => void profile.refetch()}>{m.common_retry()}</Button>
			{/snippet}
		</InlineNotice>
	{:else if !person}
		<PageLoading label={m.common_loading()} />
	{/if}
	{#if person}
		<div class="flex flex-wrap items-start gap-3">
			<div class="min-w-0 grow basis-60 space-y-1">
				<div class="flex flex-wrap items-center gap-2">
					<CustomerAvatar {person} />
					<h3 dir="auto" class="min-w-0 text-ui-start text-base font-medium">
						{person.name || person.email}
					</h3>
					{#if person.test}
						<Badge tone="warning" class="max-w-full whitespace-normal"
							>{m.owner_active_test()}</Badge
						>
					{/if}
					{#if person.admin}<Badge>{m.settings_instance_user_admin()}</Badge>{/if}
				</div>
				{#if emailRestriction(person)}<p class="text-xs text-muted-foreground">
						{emailRestriction(person)}
					</p>{/if}
				{#if person.name !== person.email}<p dir="auto" class="text-ui-start">
						{person.email}
					</p>{/if}
				<div class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
					<span>{m.settings_instance_joined()} · {formatDateTime(person.joined)}</span>
					{#if person.active}<span
							>{m.settings_instance_last_active()} · {formatDateTime(person.active)}</span
						>{/if}
				</div>
			</div>
			<div class="flex flex-wrap gap-2">
				<Button variant="focal" onclick={() => onMessage(userId)}
					><ThemeIcon role="send" />{m.feedback_message()}</Button
				>
				{#if !emailRestriction(person)}
					<Button variant="outline" id={backId + '-email'} onclick={() => onEmail(person)}>
						<ThemeIcon role="mail" />{m.common_email()}
					</Button>
				{/if}
				<Button variant="outline" onclick={() => onFeedback(userId)}>{m.review_feedback()}</Button>
			</div>
		</div>
		<div class="space-y-2">
			<div class="flex flex-wrap gap-2">
				<Button
					variant="outline"
					multiline
					class="max-w-full"
					onclick={() => inspect({ person, action: person.test ? 'mark_real' : 'mark_test' })}
				>
					{person.test ? m.owner_customer_mark_real() : m.owner_customer_mark_test()}
				</Button>
				{#if !person.admin}
					<Button
						variant="ghost"
						multiline
						class="max-w-full"
						onclick={() => inspect({ person, action: 'revoke_sessions' })}
						>{m.owner_customer_revoke()}</Button
					>
				{/if}
			</div>
			{#if person.test}<p class="text-xs text-muted-foreground">
					{m.owner_customer_test_hint()}
				</p>{/if}
		</div>

		<h3 class="font-medium">{m.settings_instance_organizations()}</h3>
		{#each organizations as org (org.id)}
			{@const owned = org.role === 'owner' && org.user_id === person.id}
			<section aria-label={org.name} class="min-w-0 space-y-3 border-t pt-4">
				<div class="space-y-1">
					<div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
						<h4 dir="auto" class="text-ui-start font-medium">{org.name}</h4>
						<span class="text-xs text-muted-foreground">
							{org.role === 'owner'
								? m.settings_org_people_role_owner()
								: org.role === 'admin'
									? m.settings_role_admin()
									: m.settings_org_people_role_member()}
						</span>
						{#if org.test && !owned}<Badge tone="warning">{m.owner_active_test()}</Badge>{/if}
					</div>
					<p class="text-muted-foreground">{subscriptionLabel(org)}</p>
					{#if org.grant_until}
						<p>
							{m.owner_customer_granted({
								plan: planName(org.grant_plan),
								date: formatDateTime(org.grant_until)
							})}
						</p>
					{/if}
				</div>
				<dl class="flex flex-wrap gap-x-6 gap-y-2">
					{#each [[m.common_connected_accounts(), org.accounts], [m.settings_usage_published_posts(), org.published], [m.owner_customer_failed(), org.failed]] as [label, count] (label)}
						<div>
							<dt class="text-xs text-muted-foreground">{label}</dt>
							<dd class="font-medium tabular-nums">{formatCount(Number(count))}</dd>
						</div>
					{/each}
				</dl>
				{#if org.failed && org.last_failure}
					<p class="text-sm">{m.owner_customer_last_failure()} · <bdi>{org.last_failure}</bdi></p>
				{/if}
				{#if owned}
					<div class="flex flex-wrap gap-2">
						{#if org.provider === 'paddle'}
							<Button
								variant="outline"
								multiline
								class="max-w-full"
								aria-expanded={billing === org.id}
								onclick={() => (billing = billing === org.id ? '' : org.id)}
							>
								{m.owner_billing_subscription()}
							</Button>
							{#if org.status === 'past_due'}
								<Button
									variant="outline"
									multiline
									class="max-w-full"
									onclick={() =>
										onMessage(userId, m.owner_message_failed({ organization: org.name }))}
								>
									{m.owner_customer_reminder()}
								</Button>
							{/if}
						{/if}
						<Button
							variant="outline"
							multiline
							class="max-w-full"
							onclick={() =>
								inspect({ person, org, action: org.grant_until ? 'clear_grant' : 'grant' })}
						>
							{org.grant_until ? m.owner_customer_clear() : m.owner_customer_grant()}
						</Button>
					</div>
					{#if org.provider === 'paddle' && billing === org.id}
						<Subscription organizationId={org.id} onChanged={refresh} />
					{/if}
				{/if}
			</section>
		{:else}
			<p class="text-muted-foreground">{m.owner_customer_no_memberships()}</p>
		{/each}
	{/if}
</div>

{#if review}
	{#key review}
		<CustomerReview bind:open {review} onChanged={refresh} />
	{/key}
{/if}
