<script lang="ts">
	import { untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Input } from '@openpost/ui/components/input';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import AppSelect from '#lib/components/app-select.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import type { SocialAccount } from '#lib/api/client.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatClicks, linksRemaining } from '#lib/tracked-links/format.ts';
	import { emptyUTM } from '#lib/tracked-links/utm.ts';
	import {
		linksAreClickable,
		taggedDestination,
		type ComposerLinkTracking,
		type LinkRow
	} from './link-tracking.svelte';
	import type { ComposerTrackedLink } from './tracked-links';

	let {
		tracking,
		accountLabel,
		disabled = false
	}: {
		tracking: ComposerLinkTracking;
		accountLabel: (account: SocialAccount) => string;
		disabled?: boolean;
	} = $props();
	const uid = $props.id();

	const target = $derived(tracking.dialog);
	const rows = $derived(target ? tracking.rows(target.postKey, target.scope) : []);
	const accounts = $derived(target ? tracking.scopeAccounts(target.postKey, target.scope) : []);
	const canTrack = (row: LinkRow) =>
		(row.eligibility === 'ready' || row.eligibility === 'quiet') &&
		(row.accounts.length === 0 || row.accounts.some(({ link }) => !link));
	const openRows = $derived(rows.filter(canTrack));

	// Only changes from the default are kept, so choices that load later still get their default.
	const toggledRows = new SvelteSet<string>();
	const toggledAccounts = new SvelteSet<string>();
	const rowKey = (row: LinkRow) => `${row.start}:${row.url}`;
	const picked = untrack(() => tracking.dialog?.picked);
	const rowDefault = (row: LinkRow) =>
		picked?.length ? picked.includes(row.start) : row.eligibility === 'ready';
	const rowChecked = (row: LinkRow) => rowDefault(row) !== toggledRows.has(rowKey(row));
	const accountChecked = (account: SocialAccount) =>
		linksAreClickable(account) !== toggledAccounts.has(account.id);
	const flip = (set: SvelteSet<string>, key: string) => {
		if (!set.delete(key)) set.add(key);
	};

	let shared = $state(false);
	let options = $state(false);
	let chosenDomain = $state('');
	let campaign = $state('');
	const utm = $state(emptyUTM());

	const domain = $derived(
		tracking.domains.includes(chosenDomain) ? chosenDomain : (tracking.domains[0] ?? '')
	);
	const chosenRows = $derived(openRows.filter(rowChecked));
	const chosenAccounts = $derived(accounts.filter(accountChecked));
	const placements = $derived(
		chosenRows.map(
			(row) => row.accounts.filter(({ account, link }) => !link && accountChecked(account)).length
		)
	);
	const count = $derived(
		placements.reduce((total, size) => total + (shared ? Math.min(size, 1) : size), 0)
	);
	const remaining = $derived(linksRemaining(tracking.library ?? undefined));
	const taggedPreview = $derived(chosenRows[0] ? taggedDestination(chosenRows[0].url, utm) : '');

	/** One entry per short URL, with every account that uses it. */
	function trackedIn(row: LinkRow) {
		const groups: { link: ComposerTrackedLink; links: ComposerTrackedLink[]; names: string[] }[] =
			[];
		for (const { account, link } of row.accounts) {
			if (!link) continue;
			const group = groups.find((item) => item.link.link_id === link.link_id);
			if (group) {
				group.links.push(link);
				group.names.push(accountLabel(account));
			} else groups.push({ link, links: [link], names: [accountLabel(account)] });
		}
		return groups;
	}

	async function track() {
		if (!target || !count) return;
		const saved = await tracking.track({
			postKey: target.postKey,
			scope: target.scope,
			ranges: chosenRows.map(({ url, start, end }) => ({ url, start, end })),
			accountIds: chosenAccounts.map((account) => account.id),
			shared,
			domain,
			campaign,
			utm: { ...utm }
		});
		if (saved) tracking.dialog = null;
	}
</script>

<Dialog.Root
	open={target !== null}
	onOpenChange={(open) => {
		if (!open) tracking.dialog = null;
	}}
>
	<Dialog.Content
		class="flex max-h-[85dvh] flex-col sm:max-w-lg"
		aria-describedby={undefined}
		data-testid="composer-links-dialog"
	>
		<Dialog.Header>
			<Dialog.Title>{m.compose_ai_context_links()}</Dialog.Title>
		</Dialog.Header>
		<div class="-mx-1 grid min-h-0 gap-5 overflow-y-auto px-1 pb-1">
			<ul class="grid gap-3">
				{#each rows as row (rowKey(row))}
					{@const groups = trackedIn(row)}
					<li class="grid gap-2">
						{#if canTrack(row) && tracking.domains.length > 0}
							<label class="flex min-h-11 items-start gap-3 py-2 text-sm md:min-h-0 md:py-0">
								<Checkbox
									class="mt-0.5"
									checked={rowChecked(row)}
									disabled={disabled || tracking.busy}
									onCheckedChange={() => flip(toggledRows, rowKey(row))}
								/>
								<span class="min-w-0 break-all" dir="ltr">{row.url}</span>
							</label>
						{:else}
							<div class="min-w-0 text-sm">
								<p class="break-all" dir="ltr">{row.url}</p>
								{#if row.eligibility === 'managed'}
									<p class="text-xs text-muted-foreground">{m.compose_links_already_short()}</p>
								{:else if row.eligibility === 'blocked'}
									<p class="text-xs text-muted-foreground">{m.compose_links_not_public()}</p>
								{/if}
							</div>
						{/if}
						{#each groups as group (group.link.link_id)}
							<div
								class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-s-2 ps-3"
							>
								<div class="min-w-0 text-xs">
									<p class="font-medium break-all" dir="ltr">
										{group.link.short_url.replace(/^https?:\/\//, '')}
									</p>
									<p class="text-muted-foreground" dir="auto">{group.names.join(', ')}</p>
								</div>
								<Button
									variant="ghost"
									size="sm"
									class="min-h-11 md:min-h-8"
									disabled={disabled || tracking.busy}
									onclick={() => target && tracking.useOriginal(target.postKey, group.links)}
									>{m.compose_links_use_original()}</Button
								>
							</div>
						{/each}
					</li>
				{/each}
			</ul>

			{#if tracking.libraryError}
				<InlineNotice tone="error" size="compact" message={tracking.libraryError}>
					{#snippet actions()}
						<Button variant="ghost" size="sm" onclick={() => void tracking.loadLibrary()}
							>{m.common_retry()}</Button
						>
					{/snippet}
				</InlineNotice>
			{:else if !tracking.library}
				<p class="text-sm text-muted-foreground" role="status">{m.common_loading()}</p>
			{:else if tracking.domains.length === 0}
				<InlineNotice
					size="compact"
					message={tracking.library.can_administer
						? m.compose_links_no_domain_admin()
						: m.compose_links_no_domain()}
				>
					{#snippet actions()}
						{#if tracking.library?.can_administer}
							<Button variant="ghost" size="sm" href={resolveAppPath('/analytics/links?domains=1')}
								>{m.compose_links_set_up_domain()}</Button
							>
						{/if}
					{/snippet}
				</InlineNotice>
			{:else if openRows.length > 0}
				{#if tracking.hasSeparateCaptions}
					<p class="text-sm text-muted-foreground">{m.compose_links_separate_caption()}</p>
				{/if}
				{#if accounts.length === 0 && !tracking.hasSeparateCaptions}
					<p class="text-sm text-muted-foreground">{m.compose_links_select_accounts()}</p>
				{:else if accounts.length}
					<fieldset class="grid gap-1">
						<legend class="mb-1 text-sm font-medium">{m.common_accounts()}</legend>
						{#each accounts as account (account.id)}
							<label class="flex min-h-11 items-center gap-3 text-sm md:min-h-8">
								<Checkbox
									checked={accountChecked(account)}
									disabled={disabled || tracking.busy}
									onCheckedChange={() => flip(toggledAccounts, account.id)}
								/>
								<span class="min-w-0">
									<span class="break-words" dir="auto">{accountLabel(account)}</span>
									{#if !linksAreClickable(account)}
										<span class="block text-xs text-muted-foreground"
											>{m.compose_links_plain_text()}</span
										>
									{/if}
								</span>
							</label>
						{/each}
					</fieldset>
					{#if chosenAccounts.length > 1}
						<label class="flex min-h-11 items-start gap-3 text-sm md:min-h-0">
							<Checkbox class="mt-0.5" bind:checked={shared} disabled={disabled || tracking.busy} />
							<span>
								{m.compose_links_share_one()}
								<span class="block text-xs text-muted-foreground"
									>{m.compose_links_share_one_hint()}</span
								>
							</span>
						</label>
					{/if}
					<div class="grid gap-1.5">
						<label class="text-sm font-medium" for="{uid}-domain">{m.settings_sso_domain()}</label>
						{#if tracking.domains.length > 1}
							<AppSelect
								id="{uid}-domain"
								value={domain}
								options={tracking.domains.map((value) => ({ value, label: value }))}
								disabled={disabled || tracking.busy}
								onValueChange={(value) => (chosenDomain = value)}
							/>
						{:else}
							<p id="{uid}-domain" class="text-sm text-muted-foreground" dir="ltr">{domain}</p>
						{/if}
					</div>
					<div class="grid gap-3">
						<Button
							variant="ghost"
							size="sm"
							class="-ms-2 min-h-11 justify-self-start md:min-h-8"
							aria-expanded={options}
							aria-controls="{uid}-options"
							onclick={() => (options = !options)}
						>
							<ThemeIcon role="chevron-down" class={['size-3.5', options && 'rotate-180']} />
							{m.compose_links_campaign_options()}
						</Button>
						{#if options}
							<div id="{uid}-options" class="grid gap-3">
								<div class="grid gap-1.5">
									<label class="text-sm font-medium" for="{uid}-campaign"
										>{m.workflows_utm_campaign()}</label
									>
									<Input id="{uid}-campaign" bind:value={campaign} maxlength={120} />
								</div>
								<div class="grid gap-3 sm:grid-cols-3">
									<div class="grid gap-1.5">
										<label class="text-sm" for="{uid}-utm-source" dir="ltr">utm_source</label>
										<Input id="{uid}-utm-source" bind:value={utm.source} maxlength={120} />
									</div>
									<div class="grid gap-1.5">
										<label class="text-sm" for="{uid}-utm-medium" dir="ltr">utm_medium</label>
										<Input id="{uid}-utm-medium" bind:value={utm.medium} maxlength={120} />
									</div>
									<div class="grid gap-1.5">
										<label class="text-sm" for="{uid}-utm-campaign" dir="ltr">utm_campaign</label>
										<Input id="{uid}-utm-campaign" bind:value={utm.campaign} maxlength={120} />
									</div>
								</div>
								{#if chosenRows[0] && taggedPreview !== chosenRows[0].url}
									<p class="text-xs break-all text-muted-foreground" dir="ltr">{taggedPreview}</p>
								{/if}
							</div>
						{/if}
					</div>
				{/if}
			{/if}

			{#if remaining !== undefined && tracking.library && openRows.length}
				<p class="text-xs text-muted-foreground" role="status">
					{remaining === 0
						? m.links_limit_reached()
						: count > remaining
							? m.links_import_over_limit({ count: formatClicks(remaining) })
							: m.links_usage({
									used: formatClicks(tracking.library.used),
									limit: formatClicks(tracking.library.limit)
								})}
				</p>
			{/if}

			{#if tracking.error}
				<InlineNotice tone="error" size="compact" message={tracking.error} />
			{/if}
		</div>
		<Dialog.Footer class="items-center gap-3 sm:justify-between">
			<label class="flex min-h-11 items-center gap-3 text-sm md:min-h-8">
				<Checkbox bind:checked={tracking.askOnPaste} />
				{m.compose_links_ask_on_paste()}
			</label>
			{#if openRows.length > 0 && tracking.domains.length > 0 && accounts.length > 0}
				<Button disabled={disabled || tracking.busy || count === 0} onclick={() => void track()}>
					{tracking.busy
						? m.common_saving()
						: count > 1
							? m.compose_links_create_many({ count })
							: m.compose_links_track()}
				</Button>
			{/if}
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
