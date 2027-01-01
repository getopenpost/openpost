<script lang="ts">
	import { navigateTo } from '#lib/leave-app.ts';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { onMount } from 'svelte';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { resolve } from '$app/paths';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import { client } from '#lib/api/client.ts';
	import { apiProblem, toUserMessage } from '#lib/errors.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { m } from '#lib/paraglide/messages.js';

	let authState = $derived($auth);
	let loading = $state(true);
	let error = $state('');

	onMount(() => {
		const params = new URLSearchParams(window.location.hash.slice(1));
		const code = params.get('code')?.trim() ?? '';
		window.history.replaceState(window.history.state, '', resolve('impersonate'));
		const controller = new AbortController();
		void consumeImpersonationLink(code, controller.signal);
		return () => controller.abort();
	});

	async function consumeImpersonationLink(code: string, signal: AbortSignal) {
		try {
			if (authState.isLoading) await auth.initialize({ optional: true });
			if (signal.aborted) return;
			if (authState.isAuthenticated) {
				error = m.impersonation_private_window_required();
				return;
			}
			if (!code) {
				error = m.impersonation_link_missing();
				return;
			}
			const result = await client.POST('/auth/impersonation', { body: { code }, signal });
			if (signal.aborted) return;
			if (result.error || !result.data) {
				// The link works once, so a refusal always means asking for a new one.
				const refused = result.response.status === 400 || result.response.status === 422;
				error = refused
					? m.impersonation_link_invalid()
					: toUserMessage(apiProblem(result), m.impersonation_failed());
				return;
			}
			navigateTo(resolve('/'), { replace: true });
		} catch (cause) {
			if (!signal.aborted) error = toUserMessage(cause, m.impersonation_failed());
		} finally {
			if (error) loading = false;
		}
	}
</script>

<svelte:head>
	<title>{appBranding.title(m.impersonation_page_title())}</title>
</svelte:head>

{#snippet impersonationIcon()}
	<ThemeIcon role="security" class="size-6" />
{/snippet}

<StandaloneShell
	title={error ? m.impersonation_failed() : m.impersonation_heading()}
	description={error ? undefined : m.impersonation_description()}
	icon={impersonationIcon}
	{loading}
	loadingLabel={m.impersonation_signing_in()}
>
	{#if error}
		<div class="space-y-4">
			<InlineNotice tone="error" message={error} />
			<Button variant="outline" multiline class="w-full" href={resolve('/')}>
				{m.auth_account_deleted_home()}
			</Button>
		</div>
	{/if}
</StandaloneShell>
