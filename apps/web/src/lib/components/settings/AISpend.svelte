<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { aiSpendQueryOptions, OpenPostQueryError } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import * as Select from '@openpost/ui/components/select';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import { formatCount, NO_VALUE } from '#lib/format-number.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { adminQueryAPI } from '#lib/query/admin.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { formatDate } from '#lib/relative-time.ts';

	let { userID }: { userID: string } = $props();
	let days = $state('30');
	let group = $state('feature');
	let page = $state(1);
	let user = $state<{ id: string; email: string }>();
	const windows = $derived([
		{ value: '1', label: m.common_today() },
		{ value: '7', label: m.provider_health_week() },
		{ value: '30', label: m.settings_instance_last_30_days() },
		{ value: '90', label: m.ai_spend_quarter() }
	] as const);
	const groups = $derived([
		{ value: 'feature', label: m.ai_spend_feature() },
		{ value: 'user', label: m.settings_instance_user_member() },
		{ value: 'model', label: m.image_ai_model() },
		{ value: 'day', label: m.ai_spend_day() }
	] as const);
	const spend = createQuery(() =>
		aiSpendQueryOptions(adminQueryAPI, userID, {
			days: windows.find((w) => w.value === days)?.value ?? '30',
			group: groups.find((g) => g.value === group)?.value ?? 'feature',
			user_id: user?.id,
			page
		})
	);
	const denied = $derived(
		spend.error instanceof OpenPostQueryError &&
			(spend.error.status === 401 || spend.error.status === 403)
	);
	const report = $derived(denied ? null : spend.data);
	const usd = $derived(
		new Intl.NumberFormat(getLocaleTag(), {
			style: 'currency',
			currency: 'USD',
			maximumFractionDigits: 6
		})
	);
	function amount(row: { calls: number; unpriced: number; cost_microusd: number }) {
		return row.calls === row.unpriced ? NO_VALUE : usd.format(row.cost_microusd / 1_000_000);
	}
	function selectUser(id?: string, email = '') {
		user = id ? { id, email } : undefined;
		group = id ? 'feature' : 'user';
		page = 1;
	}
	function label(value: string) {
		if (!value) return m.video_editor_shortcuts_unassigned();
		if (group === 'day') return formatDate(value, 'UTC');
		if (group !== 'feature') return value;
		switch (value) {
			case 'assistant':
				return m.video_editor_agent_assistant();
			case 'image_assistant':
				return m.ai_spend_image();
			case 'video_assistant':
				return m.ai_spend_video();
			case 'find_clips':
				return m.repurpose_title();
			case 'post_builder':
				return m.ai_spend_builder();
			case 'ideate':
				return m.ideate_suggest();
			case 'post_draft':
				return m.common_drafts();
			case 'post_rewrite':
				return m.compose_rewrite_label();
			case 'meme':
				return m.compose_ai_meme_title();
			case 'alt_text':
				return m.media_alt_text();
			case 'website_start':
				return m.ai_spend_website();
			case 'media_generation':
				return m.generation_settings_title();
			case 'image_generate':
				return m.image_ai_generate();
			case 'image_edit':
				return m.media_edit_image_editor();
			case 'image_fill':
				return m.image_ai_fill();
			case 'publication_preflight':
				return m.ai_spend_preflight();
			case 'content_freshness':
				return m.ai_spend_freshness();
			case 'inbox_comment_triage':
				return m.ai_spend_triage();
			case 'ai_text':
				return m.workflows_ai_text();
			case 'ai_decision':
				return m.workflows_ai_decision();
			case 'ai_router':
				return m.workflows_router();
			default:
				return value.replaceAll('_', ' ');
		}
	}
</script>

<section id="ai-spend" aria-label={m.ai_spend_title()} class="@container min-w-0 space-y-3 text-sm">
	<SectionHeader title={m.ai_spend_title()}>
		{#snippet actions()}
			<Select.Root
				value={group}
				onValueChange={(next: string) => {
					group = next;
					page = 1;
					if (next === 'user') user = undefined;
				}}
			>
				<Select.Trigger aria-label={m.links_breakdown()}
					>{groups.find((g) => g.value === group)?.label}</Select.Trigger
				>
				<Select.Content>
					{#each groups as g (g.value)}<Select.Item value={g.value}>{g.label}</Select.Item>{/each}
				</Select.Content>
			</Select.Root>
			<Select.Root
				value={days}
				onValueChange={(next: string) => {
					days = next;
					page = 1;
				}}
			>
				<Select.Trigger aria-label={m.provider_health_window()}
					>{windows.find((w) => w.value === days)?.label}</Select.Trigger
				>
				<Select.Content>
					{#each windows as w (w.value)}<Select.Item value={w.value}>{w.label}</Select.Item>{/each}
				</Select.Content>
			</Select.Root>
		{/snippet}
	</SectionHeader>
	{#if user}
		<div class="flex flex-wrap items-center gap-2">
			<Button variant="outline" size="sm" onclick={() => selectUser()}
				>{m.ai_spend_all_users()}</Button
			><bdi class="min-w-0 wrap-anywhere">{user.email}</bdi>
		</div>
	{/if}
	{#if spend.error}
		<InlineNotice
			tone={report ? 'warning' : 'error'}
			message={toUserMessage(spend.error, m.settings_panel_load_failed())}
		>
			{#snippet actions()}
				<Button variant="outline" size="sm" onclick={() => spend.refetch()}
					>{m.common_retry()}</Button
				>
			{/snippet}
		</InlineNotice>
	{/if}
	{#if report}
		{#if report.calls}
			<dl class="flex flex-wrap gap-x-8 gap-y-2 border-b pb-3 tabular-nums">
				<div>
					<dt class="text-muted-foreground">{m.ai_spend_cost()}</dt>
					<dd class="font-semibold">{amount(report)}</dd>
				</div>
				<div>
					<dt class="text-muted-foreground">{m.ai_spend_calls()}</dt>
					<dd class="font-semibold">{formatCount(report.calls)}</dd>
				</div>
				{#if report.unpriced}<div>
						<dt class="text-muted-foreground">{m.ai_spend_unpriced()}</dt>
						<dd class="font-semibold">{formatCount(report.unpriced)}</dd>
					</div>{/if}
			</dl>
			<ul class="divide-y tabular-nums">
				{#each report.rows as row (row.user_id || row.label)}
					<li class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
						<div class="min-w-0 flex-1 basis-36 wrap-anywhere">
							{#if row.user_id}
								<Button
									variant="link"
									multiline
									class="max-w-full justify-start px-0 text-start"
									onclick={() => selectUser(row.user_id, row.label)}
									><bdi class="min-w-0 wrap-anywhere">{label(row.label)}</bdi></Button
								>
							{:else}<bdi>{label(row.label)}</bdi>{/if}
							<p class="text-xs text-muted-foreground">
								{m.ai_spend_calls()}
								{formatCount(row.calls)}{#if row.unpriced}
									· {m.ai_spend_unpriced()} {formatCount(row.unpriced)}{/if}
							</p>
						</div>
						<bdi class="font-medium">{amount(row)}</bdi>
					</li>
				{/each}
			</ul>
			{#if report.groups > 20 || page > 1}
				<div class="flex flex-wrap items-center justify-between gap-2">
					<Button size="sm" variant="outline" disabled={page === 1} onclick={() => page--}
						>{m.common_previous()}</Button
					>
					<span class="text-muted-foreground"
						>{m.common_page_of({
							current: formatCount(page),
							total: formatCount(Math.ceil(report.groups / 20))
						})}</span
					>
					<Button
						size="sm"
						variant="outline"
						disabled={page * 20 >= report.groups}
						onclick={() => page++}>{m.common_next()}</Button
					>
				</div>
			{/if}
			<p class="text-xs text-muted-foreground">{m.ai_spend_note()}</p>
		{:else}
			<p class="text-muted-foreground">{m.ai_spend_empty()}</p>
		{/if}
	{:else if spend.isPending}
		<PageLoading layout="list" label={m.common_loading()} items={3} />
	{/if}
</section>
