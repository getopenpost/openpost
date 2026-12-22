<script lang="ts">
	import { downloadBlob } from '@openpost/editor-shared/download-blob';
	import AsyncActionButton from '#lib/components/async-action-button.svelte';
	import SocialAccountIdentity from '#lib/components/social-account-identity.svelte';
	import AccountPickerList from '#lib/components/account-picker/list.svelte';
	import AccountPickerRow from '#lib/components/account-picker/row.svelte';
	import { client } from '#lib/api/client.ts';
	import type { paths } from '#lib/api/types.js';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Label } from '@openpost/ui/components/label';
	import * as Select from '@openpost/ui/components/select';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import FileSheet from '#lib/components/file-sheet.svelte';
	import TimezoneSelect from '#lib/components/timezone-select.svelte';
	import { analyticsMetricLabel } from '#lib/analytics-metric-label.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatSocialAccountName, getPlatformName } from '#lib/utils.ts';

	type ExportFormat = 'csv' | 'xlsx' | 'json';
	type GroupBy = 'post' | 'day' | 'week' | 'month' | 'platform' | 'account';
	type Dataset = 'report' | 'posts' | 'daily' | 'accounts';

	type ExportQuery = NonNullable<paths['/analytics/export']['get']['parameters']['query']>;
	type ExportResult = { data?: unknown; error?: unknown; response: Response };

	interface Props {
		open?: boolean;
		workspaceId: string;
		days: number;
		from?: string;
		to?: string;
		rangeLabel?: string;
		accountId?: string;
		accountIds?: string[];
		/** Connected account identities, including multiple accounts per platform. */
		accounts: { id: string; username: string; platform: string; avatar_url?: string | null }[];
		/** Metric keys measured across the full filtered population. */
		metrics: string[];
		onExported?: () => void;
		/** Fetches the file. Defaults to the API client; tests inject a fake. */
		requestExport?: (query: ExportQuery) => Promise<ExportResult>;
	}

	function fetchExport(query: ExportQuery): Promise<ExportResult> {
		return client.GET('/analytics/export', { params: { query }, parseAs: 'blob' });
	}

	let {
		open = $bindable(false),
		workspaceId,
		days,
		from = '',
		to = '',
		rangeLabel,
		accountId = '',
		accountIds = [],
		accounts,
		metrics,
		onExported,
		requestExport = fetchExport
	}: Props = $props();

	const browserTimezone = (() => {
		try {
			return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
		} catch {
			return 'UTC';
		}
	})();
	const triggerClass =
		'min-h-fit w-full min-w-0 text-start leading-tight whitespace-normal wrap-anywhere';
	const groupOptions: GroupBy[] = ['post', 'day', 'week', 'month', 'platform', 'account'];
	const datasetOptions: Dataset[] = ['report', 'posts', 'daily', 'accounts'];

	let format = $state<ExportFormat>('csv');
	let timezone = $state(browserTimezone);
	let groupBy = $state<GroupBy>('day');
	let dataset = $state<Dataset>('report');
	const hasReport = $derived(format === 'xlsx' || dataset === 'report');
	const hasMetrics = $derived(hasReport || dataset === 'posts');
	// An omitted filter exports every account. An explicit empty selection must not.
	let selectedAccounts = $state<string[]>();
	const noneSelected = $derived(selectedAccounts?.length === 0);
	const allSelected = $derived(accounts.every(({ id }) => accountSelected(id)));
	let selectedMetrics = $state<string[]>([]);
	const includesYouTube = $derived(
		accounts.some((account) => account.platform === 'youtube' && accountSelected(account.id))
	);
	let exporting = $state(false);
	let error = $state('');

	$effect(() => {
		if (open) {
			const ids = [...new Set([...accountIds, ...(accountId ? [accountId] : [])])];
			selectedAccounts = ids.length ? ids : undefined;
			error = '';
			selectedMetrics = [];
		}
	});

	const formatOptions = $derived([
		{ value: 'csv' as const, label: m.analytics_export_format_csv() },
		{ value: 'xlsx' as const, label: m.analytics_export_format_xlsx() },
		{ value: 'json' as const, label: m.common_json() }
	]);

	function groupLabel(value: GroupBy) {
		switch (value) {
			case 'post':
				return m.analytics_export_group_post();
			case 'day':
				return m.analytics_export_group_day();
			case 'week':
				return m.analytics_export_group_week();
			case 'month':
				return m.analytics_export_group_month();
			case 'platform':
				return m.analytics_export_group_platform();
			default:
				return m.common_account();
		}
	}

	function datasetLabel(value: Dataset) {
		switch (value) {
			case 'report':
				return m.analytics_export_table_report();
			case 'posts':
				return m.common_posts();
			case 'daily':
				return m.analytics_export_table_daily();
			default:
				return m.common_accounts();
		}
	}

	function accountSelected(id: string) {
		return selectedAccounts?.includes(id) ?? true;
	}

	function toggleAccount(id: string) {
		const all = accounts.map((account) => account.id);
		const current = selectedAccounts ?? all;
		const next = toggle(current, id, !current.includes(id));
		selectedAccounts =
			next.length === all.length && all.every((item) => next.includes(item)) ? undefined : next;
	}

	function toggle(list: string[], value: string, checked: boolean) {
		return checked ? [...list, value] : list.filter((item) => item !== value);
	}

	function filenameFrom(response: Response) {
		const match = /filename="?([^";]+)"?/i.exec(response.headers.get('content-disposition') ?? '');
		const range = from && to ? `${from}_${to}` : days === 0 ? 'all-time' : `last-${days}-days`;
		return match?.[1] ?? `openpost-analytics-${range}.${format}`;
	}

	async function download() {
		if (exporting || !workspaceId || noneSelected) return;
		exporting = true;
		error = '';
		try {
			const result = await requestExport({
				workspace_id: workspaceId,
				days,
				from: from || undefined,
				to: to || undefined,
				account_ids: selectedAccounts?.join(','),
				format,
				timezone,
				group_by: groupBy,
				dataset,
				metrics: hasMetrics ? selectedMetrics.join(',') || undefined : undefined
			});
			if (result.error || !(result.data instanceof Blob))
				throw new Error('analytics export failed');
			downloadBlob(result.data, filenameFrom(result.response));
			open = false;
			onExported?.();
		} catch {
			error = m.analytics_export_failed();
		} finally {
			exporting = false;
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="flex flex-col overflow-hidden sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>{m.analytics_export_title()}</Dialog.Title>
			<Dialog.Description
				>{rangeLabel
					? m.analytics_range_export_description({ range: rangeLabel })
					: m.analytics_export_description({ days })}</Dialog.Description
			>
		</Dialog.Header>
		<div
			class="-mx-1 min-h-0 flex-1 space-y-4 overflow-y-auto p-1"
			data-testid="analytics-export-form"
		>
			<div class="space-y-2">
				<Label id="analytics-export-format-label">{m.video_editor_export_container()}</Label>
				<div
					class="grid grid-cols-3 gap-2"
					role="group"
					aria-labelledby="analytics-export-format-label"
				>
					{#each formatOptions as option (option.value)}
						<button
							type="button"
							class="format"
							aria-pressed={format === option.value}
							onclick={() => (format = option.value)}
						>
							<FileSheet kind={option.value} />
							<span class="text-center text-xs leading-4 font-medium wrap-anywhere">
								{option.label}
							</span>
						</button>
					{/each}
				</div>
			</div>

			<div class="grid gap-4 sm:grid-cols-2">
				{#if format !== 'xlsx'}
					<div class="space-y-2">
						<Label for="analytics-export-table">{m.analytics_export_table()}</Label>
						<Select.Root
							type="single"
							value={dataset}
							onValueChange={(value) => (dataset = value as Dataset)}
						>
							<Select.Trigger id="analytics-export-table" class={triggerClass}>
								{datasetLabel(dataset)}
							</Select.Trigger>
							<Select.Content>
								{#each datasetOptions as option (option)}
									<Select.Item value={option}>{datasetLabel(option)}</Select.Item>
								{/each}
							</Select.Content>
						</Select.Root>
					</div>
				{/if}

				{#if hasReport}
					<div class="space-y-2">
						<Label for="analytics-export-group">{m.analytics_export_group_by()}</Label>
						<Select.Root
							type="single"
							value={groupBy}
							onValueChange={(value) => (groupBy = value as GroupBy)}
						>
							<Select.Trigger id="analytics-export-group" class={triggerClass}>
								{groupLabel(groupBy)}
							</Select.Trigger>
							<Select.Content>
								{#each groupOptions as option (option)}
									<Select.Item value={option}>{groupLabel(option)}</Select.Item>
								{/each}
							</Select.Content>
						</Select.Root>
					</div>
				{/if}
				<div class={format !== 'xlsx' && hasReport ? 'space-y-2 sm:col-span-2' : 'space-y-2'}>
					<Label for="analytics-export-timezone">{m.common_timezone()}</Label>
					<TimezoneSelect id="analytics-export-timezone" bind:value={timezone} {triggerClass} />
				</div>
			</div>
			{#if accounts.length === 1 && allSelected}
				{@const account = accounts[0]}
				<SocialAccountIdentity
					name={formatSocialAccountName(account.username, account.platform) || account.platform}
					platform={account.platform}
					avatarUrl={account.avatar_url}
				/>
			{:else if accounts.length > 0}
				<fieldset class="min-w-0 space-y-2">
					<legend class="text-sm font-medium">{m.common_accounts()}</legend>
					<label class="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
						<Checkbox
							checked={allSelected}
							indeterminate={!allSelected && !noneSelected}
							onCheckedChange={() => (selectedAccounts = allSelected ? [] : undefined)}
						/>
						<span>{m.common_all_accounts()}</span>
					</label>
					<AccountPickerList
						{accounts}
						searchText={(account) =>
							`${formatSocialAccountName(account.username, account.platform)} ${account.username} ${getPlatformName(account.platform)}`}
					>
						{#snippet children(account)}
							<AccountPickerRow
								name={formatSocialAccountName(account.username, account.platform) ||
									account.platform}
								platform={account.platform}
								avatarUrl={account.avatar_url}
								selected={accountSelected(account.id)}
								onToggle={() => toggleAccount(account.id)}
							/>
						{/snippet}
					</AccountPickerList>
				</fieldset>
			{/if}

			{#if metrics.length > 0 && hasMetrics}
				<fieldset class="min-w-0 space-y-2">
					<legend class="text-sm font-medium">{m.analytics_export_metrics()}</legend>
					<p class="text-xs text-muted-foreground">{m.analytics_export_all_if_empty()}</p>
					<div class="grid gap-x-4 sm:grid-cols-2">
						{#each metrics as metric (metric)}
							<label class="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
								<Checkbox
									checked={selectedMetrics.includes(metric)}
									onCheckedChange={(checked) =>
										(selectedMetrics = toggle(selectedMetrics, metric, checked === true))}
								/>
								<span>
									{analyticsMetricLabel(metric)}
								</span></label
							>
						{/each}
					</div>
				</fieldset>
			{/if}

			{#if includesYouTube}
				<p class="text-xs leading-5 text-muted-foreground">
					{m.analytics_youtube_separate()}
					{m.analytics_export_youtube_retention()}
					<a
						href="https://openpo.st/terms#youtube-data-exports"
						target="_blank"
						rel="noopener noreferrer"
						class="underline underline-offset-2">{m.analytics_export_youtube_terms()}</a
					>
				</p>
			{/if}
		</div>
		{#if noneSelected}
			<p role="status" class="text-sm text-muted-foreground">{m.compose_select_account()}</p>
		{:else if error}
			<InlineNotice tone="error" message={error} />
		{/if}
		<Dialog.Footer class="flex-row flex-wrap justify-end">
			<Button type="button" variant="ghost" onclick={() => (open = false)}>
				{m.common_cancel()}
			</Button>
			<AsyncActionButton
				label={m.common_download()}
				icon="download"
				class="grow sm:grow-0"
				disabled={!workspaceId || noneSelected}
				onclick={download}
			/>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<style>
	.format {
		display: grid;
		justify-items: center;
		align-content: start;
		gap: 0.625rem;
		padding: 0.875rem 0.5rem 0.75rem;
		border: 1px solid var(--border);
		border-radius: 0.75rem;
		color: var(--muted-foreground);
		transition:
			border-color 160ms,
			background-color 160ms,
			color 160ms;
	}
	.format:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.format[aria-pressed='true'] {
		border-color: var(--foreground);
		background: var(--muted);
		color: var(--foreground);
	}
	@media (hover: hover) {
		.format:hover {
			color: var(--foreground);
		}
	}
</style>
