<script lang="ts">
	import { onMount } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { getPlatformName } from '#lib/utils.ts';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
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
					canRetry = response.status === 429 || response.status >= 500;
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
			if (data?.auth_url && new URL(data.auth_url).protocol === 'https:') {
				location.assign(data.auth_url);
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
	<title>{m.common_connect_an_account()} · OpenPost</title>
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
				<div class="grid gap-2">
					{#each preview.platforms ?? [] as platform (platform)}
						<Button
							class="h-auto min-h-11 justify-start"
							variant="outline"
							disabled={busy}
							onclick={() => void start(platform)}
							><PlatformIcon {platform} class="size-5" />{getPlatformName(platform)}</Button
						>
					{/each}
				</div>
				<p class="text-center text-sm text-muted-foreground">
					{m.settings_expires()}
					{formatDateTime(preview.expires_at)}
				</p>
			{:else if review}
				<ul class="divide-y rounded-lg border px-3">
					{#each review.accounts ?? [] as account}
						<li class="flex items-center gap-3 py-3">
							<PlatformIcon platform={review.platform} class="size-5 shrink-0" />
							<div class="min-w-0">
								<strong class="block text-sm break-words" dir="auto">{account}</strong><span
									class="text-sm text-muted-foreground">{getPlatformName(review.platform)}</span
								>
							</div>
						</li>
					{/each}
				</ul>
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
						class="gap-2 max-sm:order-first"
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
