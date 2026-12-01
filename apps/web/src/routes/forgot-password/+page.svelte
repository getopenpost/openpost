<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { readQueryErrorMessage } from '#lib/query/error-message.ts';
	import { resolve } from '$app/paths';
	import { ProtectedIcon } from '#lib/themes/icons/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import { client } from '#lib/api/client.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { createQuery } from '@tanstack/svelte-query';
	import { authConfigurationQueryOptions } from '@openpost/query-catalog';
	import { authQueryAPI } from '#lib/query/auth.ts';

	let email = $state('');
	let error = $state('');
	let loading = $state(false);
	let submitted = $state(false);
	const authConfigurationQuery = createQuery(() => authConfigurationQueryOptions(authQueryAPI));
	const authConfiguration = $derived(authConfigurationQuery.data ?? null);
	const configurationLoading = $derived(authConfigurationQuery.isPending);
	const resetUnavailable = $derived(
		!configurationLoading && authConfiguration !== null && !authConfiguration.password_reset_enabled
	);

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		error = '';
		loading = true;
		const { error: responseError } = await client.POST('/auth/password-reset/request', {
			body: { email }
		});
		loading = false;
		if (responseError) {
			error = responseError.detail ?? m.auth_login_failed();
			return;
		}
		submitted = true;
	}
</script>

<svelte:head>
	<title>{appBranding.title(m.auth_forgot_title())}</title>
</svelte:head>

{#if submitted}
	{#snippet successIcon()}
		<ProtectedIcon icon="success" class="size-6 text-emerald-600 dark:text-emerald-400" />
	{/snippet}
	<StandaloneShell
		title={m.auth_forgot_success_title()}
		description={m.auth_forgot_success_description()}
		icon={successIcon}
	>
		<a
			href={resolve('login')}
			class="inline-flex min-h-11 w-full items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
		>
			{m.auth_login_submit()}
		</a>
	</StandaloneShell>
{:else}
	<StandaloneShell
		title={m.auth_forgot_heading()}
		description={m.auth_forgot_description()}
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
						class="mb-4"
						onclick={() => void authConfigurationQuery.refetch()}
					>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{/if}

		{#if resetUnavailable}
			<InlineNotice tone="info" class="mb-4">
				<p>{m.auth_forgot_unavailable()}</p>
				{#if authConfiguration?.support_email}
					{@const supportEmail = authConfiguration.support_email}
					<p class="mt-1">
						<a class="font-medium underline" href={`mailto:${supportEmail}`}>
							{m.auth_forgot_contact_support({ email: supportEmail })}
						</a>
					</p>
				{/if}
			</InlineNotice>
		{/if}

		<!-- Without email delivery there is nothing to submit; the notice is the next step. -->
		{#if !resetUnavailable}
			<form onsubmit={submit} class="space-y-4">
				<div class="space-y-2">
					<Label for="email">{m.common_email()}</Label>
					<Input
						id="email"
						type="email"
						bind:value={email}
						autocomplete="email"
						placeholder={m.auth_email_placeholder()}
						required
					/>
				</div>
				<Button
					type="submit"
					class="w-full gap-2"
					disabled={loading || configurationLoading || !authConfiguration?.password_reset_enabled}
				>
					{#if loading}<ProtectedIcon
							icon="loading"
							class="size-4 animate-spin motion-reduce:animate-none"
						/>{/if}
					{loading ? m.auth_forgot_loading() : m.auth_forgot_submit()}
				</Button>
			</form>
		{/if}

		<p class="mt-6 text-center text-sm">
			<a
				href={resolve('login')}
				class="inline-flex min-h-11 items-center font-medium text-primary hover:underline"
				>{m.auth_login_submit()}</a
			>
		</p>
	</StandaloneShell>
{/if}
