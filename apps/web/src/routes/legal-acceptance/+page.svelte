<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { externalHref } from '#lib/leave-app.ts';
	import { readQueryErrorMessage } from '#lib/query/error-message.ts';
	import { goto } from '$app/navigation';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { resolve } from '$app/paths';
	import { onDestroy } from 'svelte';
	import { get } from 'svelte/store';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Label } from '@openpost/ui/components/label';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import { client } from '#lib/api/client.ts';
	import { apiProblem, toUserMessage } from '#lib/errors.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { page } from '$app/state';
	import { safeSameOriginRedirect } from '#lib/redirects.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import { authConfigurationQueryOptions } from '@openpost/query-catalog';
	import { authQueryAPI } from '#lib/query/auth.ts';

	const legalLinkClass =
		'rounded-sm font-medium text-action-link underline-offset-4 transition-colors duration-[160ms] ease-out hover:text-action-link-hover hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none';
	let acceptedLegal = $state(false);
	let loading = $state(false);
	let error = $state('');
	let submissionSequence = 0;
	const authConfigurationQuery = createQuery(() => authConfigurationQueryOptions(authQueryAPI));
	const authConfiguration = $derived(authConfigurationQuery.data ?? null);
	const configurationLoading = $derived(authConfigurationQuery.isPending);

	onDestroy(() => {
		submissionSequence += 1;
	});

	function completionTarget() {
		const target = safeSameOriginRedirect(page.url);
		return target === '/legal-acceptance' || target.startsWith('/legal-acceptance?') ? '/' : target;
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		error = '';
		if (!acceptedLegal) {
			error = m.auth_register_legal_required();
			return;
		}
		const identity = auth.captureIdentity();
		if (!identity) return;
		const requestSequence = ++submissionSequence;
		const isCurrentRequest = () =>
			requestSequence === submissionSequence && auth.isIdentityCurrent(identity);
		loading = true;
		let data: Parameters<typeof auth.setUser>[0];
		try {
			const result = await client.POST('/auth/legal-acceptance', {
				body: { accepted_legal: true }
			});
			if (result.error || !result.data) throw apiProblem(result);
			data = result.data;
		} catch (cause) {
			if (isCurrentRequest()) {
				loading = false;
				error = toUserMessage(cause, m.auth_legal_failed());
			}
			return;
		}
		if (!auth.isIdentityCurrent(identity)) return;
		auth.setUser(data);
		if (!isCurrentRequest()) return;
		loading = false;
		await goto(resolveAppPath(completionTarget()));
	}

	async function signOut() {
		const route = `${window.location.pathname}${window.location.search}`;
		const loggedOut = await auth.logout();
		if (
			!loggedOut ||
			get(auth).user ||
			`${window.location.pathname}${window.location.search}` !== route
		) {
			return;
		}
		await goto(resolve('login'));
	}
</script>

<svelte:head>
	<title>{appBranding.title(m.auth_legal_title())}</title>
</svelte:head>

<StandaloneShell
	title={m.auth_legal_heading()}
	description={m.auth_legal_description()}
	logoHref="/"
>
	{#if error}
		<InlineNotice tone="error" message={error} class="mb-4" />
	{/if}
	{#if authConfigurationQuery.isError}
		<InlineNotice
			tone={authConfiguration ? 'warning' : 'error'}
			message={readQueryErrorMessage(authConfigurationQuery.error) ?? m.auth_config_load_failed()}
			class="mb-4"
		>
			{#snippet actions()}
				<Button
					type="button"
					variant="outline"
					size="sm"
					onclick={() => void authConfigurationQuery.refetch()}
				>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{/if}

	<form onsubmit={submit} class="space-y-4" data-replay-words>
		<Label
			for="legal-acceptance"
			class="cursor-pointer items-start gap-3 rounded-md px-2 py-3 text-sm/5 font-normal transition-colors duration-[160ms] ease-out focus-within:bg-muted hover:bg-muted/60 motion-reduce:transition-none"
		>
			<Checkbox id="legal-acceptance" bind:checked={acceptedLegal} required />
			<span class="min-w-0 flex-1 wrap-anywhere">
				{m.auth_register_legal_prefix()}
				<a
					href={externalHref(authConfiguration?.terms_url)}
					target="_blank"
					rel="noreferrer"
					class={legalLinkClass}>{m.public_home_terms()}</a
				>
				{m.auth_register_legal_join()}
				<a
					href={externalHref(authConfiguration?.privacy_url)}
					target="_blank"
					rel="noreferrer"
					class={legalLinkClass}>{m.public_home_privacy()}</a
				>.
			</span>
		</Label>

		<Button
			type="submit"
			variant="focal"
			multiline
			class="w-full"
			disabled={loading || configurationLoading || !authConfiguration?.legal_acceptance_required}
		>
			{#if loading}<ProtectedIcon
					icon="loading"
					class="size-4 animate-spin motion-reduce:animate-none"
				/>{/if}
			{loading ? m.auth_legal_loading() : m.auth_legal_submit()}
		</Button>
		<Button type="button" variant="ghost" class="w-full" disabled={loading} onclick={signOut}>
			{m.auth_legal_sign_out()}
		</Button>
	</form>
</StandaloneShell>
