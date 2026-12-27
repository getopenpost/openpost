<script lang="ts">
	import { useQueryClient } from '@tanstack/svelte-query';
	import { hostedPlanIDs, type HostedPlanID } from '@openpost/plan-catalog';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Input } from '@openpost/ui/components/input';
	import { NativeSelect } from '@openpost/ui/components/native-select';
	import { client } from '#lib/api/client.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import RemoveMark from '#lib/components/remove-mark.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { customerOptions } from '#lib/query/owner-customers.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		settleQueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { formatDateTime } from '#lib/relative-time.ts';
	import { showToast } from '#lib/toast.ts';
	import { currentReview, planName, subscriptionLabel, type Review } from './Customer.ts';

	let {
		open = $bindable(),
		review,
		onChanged
	}: {
		open: boolean;
		review: Review;
		onChanged: () => void;
	} = $props();

	const cache = useQueryClient();
	let reason = $state('');
	let plan = $state<HostedPlanID>('team');
	let busy = $state(false);
	let error = $state('');
	const destructive = $derived(
		review.action === 'revoke_sessions' || review.action === 'clear_grant'
	);
	const copy = $derived(
		{
			mark_test: {
				title: m.owner_customer_mark_test(),
				hint: m.owner_customer_test_hint(),
				done: m.owner_customer_test_added()
			},
			mark_real: {
				title: m.owner_customer_mark_real(),
				hint: m.owner_customer_real_hint(),
				done: m.owner_customer_test_removed()
			},
			revoke_sessions: {
				title: m.owner_customer_revoke(),
				hint: m.owner_customer_revoke_hint({ email: review.person.email }),
				done: m.owner_customer_signed_out()
			},
			grant: {
				title: m.owner_customer_grant(),
				hint: m.owner_customer_grant_hint({ plan: planName(plan) }),
				done: m.owner_customer_access_added()
			},
			clear_grant: {
				title: m.owner_customer_clear(),
				hint: m.owner_customer_clear_hint(),
				done: m.owner_customer_access_removed()
			}
		}[review.action]
	);

	async function save() {
		if (!reason.trim() || busy || error) return;
		const session = captureQueryMutationSession();
		const { person, action, org } = review;
		busy = true;
		try {
			const latest = await cache.fetchQuery({ ...customerOptions(person.id), staleTime: 0 });
			if (!open || !queryMutationSessionIsCurrent(session)) return;
			if (!currentReview(review, latest)) {
				error = m.owner_customer_stale();
				return;
			}
			const { response } = await client.POST('/admin/owner/customers/{user_id}/actions', {
				params: { path: { user_id: person.id } },
				body: {
					action,
					reason: reason.trim(),
					...(org && { organization_id: org.id }),
					...(action === 'grant' && { plan })
				}
			});
			if (!settleQueryMutationSession(session, response)) return;
			if (!response.ok) {
				error =
					response.status === 409 ? m.owner_customer_stale() : m.owner_customer_action_error();
			} else {
				open = false;
				showToast(copy.done, 'success');
			}
			onChanged();
		} catch {
			error = m.owner_customer_action_error();
			onChanged();
		} finally {
			busy = false;
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		class="wrap-anywhere sm:max-w-md"
		aria-busy={busy}
		showCloseButton={false}
		escapeKeydownBehavior={busy ? 'ignore' : 'close'}
		interactOutsideBehavior={busy ? 'ignore' : 'close'}
	>
		<div class="flex gap-3 max-sm:flex-col">
			{#if destructive}<RemoveMark kind="stop" armed={!!reason.trim()} pending={busy} />{/if}
			<Dialog.Header class="min-w-0 flex-1">
				<Dialog.Title>{copy.title}</Dialog.Title>
				<Dialog.Description>{copy.hint}</Dialog.Description>
			</Dialog.Header>
		</div>
		{#if error}
			<InlineNotice tone="error" message={error} />
		{:else}
			<div class="min-w-0 space-y-1 text-sm">
				<p><bdi>{review.person.name}</bdi> · <bdi>{review.person.email}</bdi></p>
				{#if review.org}
					<p class="font-medium"><bdi>{review.org.name}</bdi> · <bdi>{review.org.id}</bdi></p>
					<p class="text-muted-foreground">{subscriptionLabel(review.org)}</p>
					{#if review.org.grant_until}
						<p>
							{m.owner_customer_granted({
								plan: planName(review.org.grant_plan),
								date: formatDateTime(review.org.grant_until)
							})}
						</p>
					{/if}
				{/if}
			</div>
			{#if review.action === 'grant'}
				<label class="grid min-w-0 gap-1 text-sm">
					{m.common_plan()}
					<NativeSelect bind:value={plan} disabled={busy}>
						{#each hostedPlanIDs as value (value)}
							<option {value}>{planName(value)}</option>
						{/each}
					</NativeSelect>
				</label>
			{/if}
			<label class="grid min-w-0 gap-1 text-sm">
				{m.owner_admin_reason()}
				<Input bind:value={reason} disabled={busy} maxlength={400} required autocomplete="off" />
			</label>
		{/if}
		<Dialog.Footer class="max-sm:*:data-[slot=button]:flex-auto">
			<Button variant="outline" disabled={busy} onclick={() => (open = false)}>
				{error ? m.common_close() : m.common_cancel()}
			</Button>
			{#if !error}
				<Button
					variant={destructive ? 'destructive' : 'default'}
					multiline
					class="max-w-full"
					disabled={busy || !reason.trim()}
					onclick={save}>{copy.title}</Button
				>
			{/if}
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
