<script lang="ts">
	import { navigateTo } from '#lib/leave-app.ts';
	import { onMount } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { getPlatformName } from '#lib/utils.ts';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import ItemList from '#lib/components/item-list.svelte';
	import ItemRow from '#lib/components/item-row.svelte';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { formatDateTime } from '#lib/relative-time.ts';

	const tabKey = 'openpost:client-connection';
	let token = '',
		callbackState = '',
		browser = '';
	let preview = $state<components['schemas']['LinkPreview']>();
	let review = $state<components['schemas']['LinkReview']>();
	let busy = $state(true);
	let error = $state('');
	let message = $state('');
	let shared = $state(false);
	let canRetry = $state(false);
	const workspace = $derived(review?.workspace_name ?? preview?.workspace_name);
	const request = {
		cache: 'no-store',
		credentials: 'omit',
		referrerPolicy: 'no-referrer'
	} as const;
	onMount(() => {
		const entry = window.openPostConnection;
		delete window.openPostConnection;
		callbackState = entry?.state ?? '';
		token = entry?.token ?? '';
		void load();
	});
	// Opening a second link in this tab changes only the fragment. Start a
	// fresh review through app.html so the previous workspace can't carry over.
	function openNewLink() {
		if (location.hash.startsWith('#link=')) location.reload();
	}
	function finish(text: string) {
		preview = undefined;
		review = undefined;
		message = text;
		token = callbackState = browser = '';
		sessionStorage.removeItem(tabKey);
	}
	function failure(status: number) {
		if (status === 400 || status === 422) return m.accounts_links_invalid();
		if (status === 409) return m.accounts_links_conflict();
		return m.accounts_links_error();
	}
	async function load() {
		busy = true;
		error = '';
		canRetry = false;
		try {
			if (token) {
				const { data, response } = await client.POST('/connection-links/preview', {
					...request,
					body: { token }
				});
				if (data) preview = data;
				else {
					error = failure(response.status);
					canRetry = [424, 429].includes(response.status) || response.status >= 500;
				}
			} else if (callbackState && (browser = sessionStorage.getItem(tabKey) ?? '')) {
				const { data, response } = await client.POST('/connection-links/review', {
					...request,
					body: { state: callbackState, browser }
				});
				if (data) review = data;
				else error = response.status === 409 ? m.accounts_links_error() : failure(response.status);
			} else error = m.accounts_links_invalid();
		} catch {
			// Opening the link spends nothing, so a dropped connection can simply try again.
			canRetry = Boolean(token);
			error = canRetry ? m.error_reason_network() : m.accounts_links_error();
		} finally {
			busy = false;
		}
	}
	async function start(platform: string) {
		if (busy) return;
		busy = true;
		error = '';
		try {
			browser = crypto.randomUUID();
			sessionStorage.setItem(tabKey, browser);
			const { data, response } = await client.POST('/connection-links/start', {
				...request,
				body: { platform, token, browser }
			});
			if (data?.auth_url) {
				navigateTo(data.auth_url);
				return;
			}
			error = failure(response.status);
		} catch {
			error = m.accounts_links_error();
		}
		busy = false;
	}
	async function confirm() {
		if (!review || busy) return;
		busy = true;
		error = '';
		try {
			const { response } = await client.POST('/connection-links/confirm', {
				...request,
				body: { browser, state: callbackState, confirmation: review.confirmation }
			});
			if (response.ok) {
				shared = true;
				finish(m.accounts_links_success());
			} else error = failure(response.status);
		} catch {
			error = m.accounts_links_error();
		} finally {
			busy = false;
		}
	}
</script>

<svelte:window onhashchange={openNewLink} />
<svelte:head>
	<title>{m.common_connect_an_account()} · {m.common_openpost()}</title>
	<meta name="robots" content="noindex,nofollow" />
	<meta name="referrer" content="no-referrer" />
</svelte:head>
{#snippet successIcon()}
	<ProtectedIcon icon="success" class="size-6 text-success-foreground" />
{/snippet}

<StandaloneShell
	title={message
		? message
		: workspace
			? m.accounts_links_client({ workspace })
			: m.common_connect_an_account()}
	description={message
		? m.cli_authorize_close_tab()
		: preview
			? m.accounts_links_grant()
			: undefined}
	icon={shared ? successIcon : undefined}
	loading={busy && !preview && !review && !message}
	loadingLabel={m.common_loading()}
	class="wrap-anywhere"
>
	{#if !message}
		<div class="flex flex-col gap-4">
			{#if error}<InlineNotice tone="error" message={error} />{/if}
			{#if canRetry}
				<Button variant="focal" class="w-full" onclick={() => void load()}
					>{m.common_retry()}</Button
				>
			{/if}
			{#if preview}
				<ul class="divide-y divide-border/70">
					{#each preview.platforms ?? [] as platform (platform)}
						<li class="py-1">
							<Button
								class="w-full justify-start gap-3 text-start transition-colors duration-[160ms] ease-out focus-visible:bg-muted motion-reduce:transition-none"
								variant="ghost"
								multiline
								disabled={busy}
								onclick={() => void start(platform)}
							>
								<PlatformIcon {platform} class="size-5" />
								<span class="min-w-0 flex-1 wrap-anywhere">{getPlatformName(platform)}</span>
								<ThemeIcon role="chevron-right" class="size-4 text-muted-foreground" />
							</Button>
						</li>
					{/each}
				</ul>
				<p class="text-center text-xs text-muted-foreground tabular-nums">
					{m.settings_expires()}
					{formatDateTime(preview.expires_at)}
				</p>
			{:else if review}
				{@const platform = review.platform}
				<ItemList>
					{#each review.accounts ?? [] as account}
						<ItemRow>
							{#snippet leading()}<PlatformIcon {platform} class="size-5" />{/snippet}
							{#snippet title()}<bdi class="text-ui-start wrap-anywhere">{account}</bdi>{/snippet}
							{#snippet detail()}{getPlatformName(platform)}{/snippet}
						</ItemRow>
					{/each}
				</ItemList>
				<p class="text-sm leading-6 break-words">
					{m.accounts_links_review({ workspace: review.workspace_name })}
				</p>
				<div class="grid gap-2 sm:grid-cols-2">
					<Button
						variant="outline"
						disabled={busy}
						onclick={() => finish(m.accounts_links_cancelled())}>{m.common_cancel()}</Button
					>
					<Button
						variant="focal"
						multiline
						class="max-sm:order-first"
						disabled={busy}
						onclick={() => void confirm()}
					>
						{#if busy}<ProtectedIcon
								icon="loading"
								class="size-4 animate-spin motion-reduce:animate-none"
							/>{/if}
						{m.accounts_links_confirm()}
					</Button>
				</div>
			{/if}
		</div>
	{:else}
		<p class="sr-only" role="status">{message}</p>
	{/if}
</StandaloneShell>
