<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { activityOptions } from '#lib/query/owner.ts';
	import { formatDateTime } from '#lib/relative-time.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import ItemList from '#lib/components/item-list.svelte';
	import ItemRow from '#lib/components/item-row.svelte';
	const activity = createQuery(activityOptions);
	function actionLabel(value: string) {
		switch (value) {
			case 'mark_test':
				return m.owner_customer_mark_test();
			case 'mark_real':
				return m.owner_customer_mark_real();
			case 'revoke_sessions':
				return m.owner_customer_revoke();
			case 'grant':
				return m.owner_customer_grant();
			case 'clear_grant':
				return m.owner_customer_clear();
			case 'email':
				return m.common_email();
			case 'reply':
				return m.engagement_reply();
			case 'note':
				return m.owner_inbox_note();
			case 'triage':
				return m.owner_issues_saved();
			case 'create_coupon':
				return m.owner_billing_create();
			case 'archive_coupon':
				return m.owner_billing_archive();
			case 'extend_trial':
				return m.owner_billing_extend();
			case 'cancel':
				return m.owner_billing_cancel();
			case 'undo_cancel':
				return m.owner_billing_undo();
			default:
				return value;
		}
	}
	function statusLabel(value: string) {
		switch (value) {
			case 'queued':
				return m.common_queued();
			case 'accepted':
				return m.owner_email_accepted();
			case 'skipped':
				return m.activity_destination_skipped();
			case 'pending':
				return m.common_pending();
			case 'failed':
				return m.activity_status_failed();
			case 'confirmed':
				return m.common_completed();
			default:
				return value;
		}
	}
</script>

<p class="text-sm text-muted-foreground">{m.owner_audit_hint()}</p>
{#if activity.isError}
	<InlineNotice tone={activity.data ? 'warning' : 'error'} message={m.owner_error()}
		>{#snippet actions()}<Button variant="outline" onclick={() => activity.refetch()}
				>{m.common_retry()}</Button
			>{/snippet}</InlineNotice
	>
{:else if !activity.data}<PageLoading label={m.common_loading()} />{/if}
{#if activity.data}
	<ItemList>
		{#each activity.data.events as item, i (i)}
			<ItemRow>
				{#snippet title()}{actionLabel(item.action)} · {statusLabel(item.status)}{/snippet}
				{#snippet detail()}<span class="block wrap-anywhere whitespace-normal"
						>{formatDateTime(item.at)} · <bdi>{item.target}</bdi></span
					>{#if item.reason}<bdi class="block wrap-anywhere whitespace-normal">{item.reason}</bdi
						>{/if}{/snippet}
			</ItemRow>
		{:else}<li class="py-3 text-sm text-muted-foreground">{m.owner_no_activity()}</li>{/each}
	</ItemList>
{/if}
