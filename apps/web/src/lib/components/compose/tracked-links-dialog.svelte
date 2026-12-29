<script lang="ts">
	import { onDestroy, tick } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import * as Panel from '@openpost/ui/components/panel';
	import { Input } from '@openpost/ui/components/input';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import AppSelect from '#lib/components/app-select.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import type { SocialAccount } from '#lib/api/client.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatClicks, linksRemaining } from '#lib/tracked-links/format.ts';
	import { emptyUTM } from '#lib/tracked-links/utm.ts';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import {
		linksAreClickable,
		taggedDestination,
		type ComposerLinkTracking,
		type LinkRow
	} from './link-tracking.svelte';
	import type { ComposerTrackedLink } from './tracked-links';
	import SectionLoading from '#lib/components/section-loading.svelte';
	import SettingSwitch from '#lib/components/setting-switch.svelte';

	let {
		tracking,
		accountLabel,
		disabled
	}: {
		tracking: ComposerLinkTracking;
		accountLabel: (account: SocialAccount) => string;
		disabled: boolean;
	} = $props();
	const uid = $props.id();

	const target = $derived(tracking.dialog);
	const rows = $derived(target ? tracking.rows(target.postKey, target.scope) : []);
	const accounts = $derived(target ? tracking.scopeAccounts(target.postKey, target.scope) : []);
	const canTrack = (row: LinkRow) =>
		(row.eligibility === 'ready' || row.eligibility === 'quiet') &&
		(row.accounts.length === 0 || row.accounts.some(({ link }) => !link));
	const openRows = $derived(rows.filter(canTrack));

	const trackedRows = $derived(rows.filter((row) => row.accounts.some(({ link }) => link)));
	const otherRows = $derived(
		rows.filter((row) => !openRows.includes(row) && !trackedRows.includes(row))
	);
	const rowKey = (row: LinkRow) => `${row.start}:${row.url}`;
	const rowChecked = (row: LinkRow) =>
		target !== null && tracking.rowChosen(rows, row, target.postKey, target.scope);
	const accountChecked = (account: SocialAccount) =>
		target !== null && tracking.accountChosen(account, target.postKey, target.scope);
	const chooseRow = (row: LinkRow, chosen: boolean) =>
		target && tracking.chooseRow(rows, row, target.postKey, target.scope, chosen);

	let restored = $state(false);
	let doneButton = $state<HTMLElement | null>(null);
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

	// The composer keeps the ticked links and accounts. What someone typed here lives only in this panel.
	const changes = getOptionalUnsavedChanges();
	const changesKey = `composer-links-${uid}`;
	const dirty = $derived([campaign, ...Object.values(utm)].some((value) => value.trim()));
	$effect(() => changes?.set(changesKey, dirty, m.links_unsaved_new()));
	onDestroy(() => changes?.clear(changesKey));
	function mayClose() {
		if (tracking.busy) return false;
		return dirty && changes ? changes.confirmDiscard('navigation', changesKey) : true;
	}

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

	async function useOriginal(links: ComposerTrackedLink[]) {
		if (!target) return;
		tracking.useOriginal(target.postKey, target.scope, links);
		restored = true;
		// The pressed button is gone, so focus moves to the way out.
		await tick();
		doneButton?.focus();
	}

	async function track() {
		if (disabled || tracking.busy || !target || !count) return;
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

<Panel.Root
	open={target !== null}
	onBeforeClose={mayClose}
	onOpenChange={(open) => {
		if (!open) tracking.dialog = null;
	}}
>
	<!-- As tall as the post's links need, up to the window. -->
	<Panel.Content
		class="sm:bottom-auto sm:max-h-[calc(100dvh-1.5rem)]"
		aria-describedby={undefined}
		data-testid="composer-links-dialog"
	>
		<Panel.Header title={m.compose_links_title()} />
		<p
			class={['px-(--panel-padding) pb-2 text-sm font-medium', !restored && 'sr-only']}
			role="status"
		>
			{restored ? m.compose_links_original_restored() : ''}
		</p>
		<Panel.Body class="gap-5">
			{#if trackedRows.length}
				<section class="grid gap-3" aria-labelledby="{uid}-tracked">
					<h3 id="{uid}-tracked" class="text-sm font-medium">
						{m.compose_links_tracked_heading()}
					</h3>
					<ul class="grid gap-3">
						{#each trackedRows as row (rowKey(row))}
							<li class="grid gap-2">
								<p class="text-sm break-all" dir="ltr">{row.url}</p>
								{#each trackedIn(row) as group (group.link.link_id)}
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
											class="min-h-8 [@media(pointer:coarse)]:min-h-11"
											disabled={disabled || tracking.busy}
											onclick={() => void useOriginal(group.links)}
											>{m.compose_links_use_original()}</Button
										>
									</div>
								{/each}
							</li>
						{/each}
					</ul>
				</section>
			{/if}
			{#if openRows.length}
				<section class="grid gap-3" aria-labelledby="{uid}-untracked">
					<div class="flex min-h-8 items-center justify-between gap-3">
						<h3 id="{uid}-untracked" class="text-sm font-medium">
							{m.compose_links_untracked_heading()}
						</h3>
						{#if tracking.domains.length && openRows.length > 1 && chosenRows.length < openRows.length}
							<Button
								variant="ghost"
								size="sm"
								class="min-h-8 [@media(pointer:coarse)]:min-h-11"
								disabled={disabled || tracking.busy}
								onclick={() => openRows.forEach((row) => chooseRow(row, true))}
								>{m.common_select_all()}</Button
							>
						{/if}
					</div>
					<ul class="grid gap-3">
						{#each openRows as row (rowKey(row))}
							<li class="text-sm">
								{#if tracking.domains.length}
									<label
										class="flex items-start gap-3 py-2 md:py-0 [@media(pointer:coarse)]:min-h-11"
									>
										<Checkbox
											class="mt-0.5"
											checked={rowChecked(row)}
											disabled={disabled || tracking.busy}
											onCheckedChange={(checked) => chooseRow(row, checked === true)}
										/>
										<span class="min-w-0">
											<span class="break-all" dir="ltr">{row.url}</span>
											{#if trackedRows.includes(row)}
												<span class="block text-xs text-muted-foreground" dir="auto"
													>{row.accounts
														.filter(({ link }) => !link)
														.map(({ account }) => accountLabel(account))
														.join(', ')}</span
												>
											{/if}
										</span>
									</label>
								{:else}
									<p class="break-all" dir="ltr">{row.url}</p>
								{/if}
							</li>
						{/each}
					</ul>
				</section>
			{/if}
			{#if otherRows.length}
				<ul class="grid gap-3">
					{#each otherRows as row (rowKey(row))}
						<li class="min-w-0 text-sm">
							<p class="break-all" dir="ltr">{row.url}</p>
							<p class="text-xs text-muted-foreground">
								{row.eligibility === 'managed'
									? m.compose_links_already_short()
									: m.compose_links_not_public()}
							</p>
						</li>
					{/each}
				</ul>
			{/if}

			{#if tracking.libraryError}
				<InlineNotice tone="error" size="compact" message={tracking.libraryError}>
					{#snippet actions()}
						<Button variant="ghost" size="sm" onclick={() => void tracking.loadLibrary()}
							>{m.common_retry()}</Button
						>
					{/snippet}
				</InlineNotice>
			{:else if !tracking.library}
				<SectionLoading rows={2} />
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
				{:else if accounts.length && chosenRows.length}
					<fieldset class="grid gap-1">
						<legend class="mb-1 text-sm font-medium">{m.common_accounts()}</legend>
						{#each accounts as account (account.id)}
							<label
								class="flex min-h-8 items-center gap-3 text-sm [@media(pointer:coarse)]:min-h-11"
							>
								<Checkbox
									checked={accountChecked(account)}
									disabled={disabled || tracking.busy}
									onCheckedChange={(checked) =>
										target &&
										tracking.chooseAccount(account, target.postKey, target.scope, checked === true)}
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
						<label class="flex items-start gap-3 text-sm [@media(pointer:coarse)]:min-h-11">
							<Checkbox class="mt-0.5" bind:checked={shared} disabled={disabled || tracking.busy} />
							<span>
								{m.compose_links_share_one()}
								<span class="block text-xs text-muted-foreground"
									>{m.compose_links_share_one_hint()}</span
								>
							</span>
						</label>
					{/if}
					{#if count > chosenRows.length}
						<p class="text-xs text-muted-foreground">{m.compose_links_per_account({ count })}</p>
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
							class="-ms-2 min-h-8 justify-self-start [@media(pointer:coarse)]:min-h-11"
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

			<SettingSwitch
				id="{uid}-ask"
				class="border-t pt-3 pb-0"
				label={m.compose_links_ask_on_paste()}
				bind:checked={tracking.askOnPaste}
			/>
		</Panel.Body>
		<Panel.Footer>
			{#if tracking.error}
				<InlineNotice class="basis-full" tone="error" size="compact" message={tracking.error} />
			{/if}
			{#if restored}
				<Panel.Close>
					{#snippet child({ props })}
						<Button {...props} bind:ref={doneButton} variant={count ? 'outline' : 'default'}
							>{m.common_done()}</Button
						>
					{/snippet}
				</Panel.Close>
			{/if}
			{#if openRows.length > 0 && tracking.domains.length > 0 && accounts.length > 0 && (count > 0 || !restored)}
				<Button disabled={disabled || tracking.busy || count === 0} onclick={() => void track()}>
					{tracking.busy
						? m.common_saving()
						: chosenRows.length > 1
							? m.compose_links_track_many({ count: chosenRows.length })
							: m.compose_links_track()}
				</Button>
			{/if}
		</Panel.Footer>
	</Panel.Content>
</Panel.Root>
