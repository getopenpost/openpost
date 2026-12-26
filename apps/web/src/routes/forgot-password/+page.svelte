<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { readQueryErrorMessage } from '#lib/query/error-message.ts';
	import { resolve } from '$app/paths';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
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
	const configurationFailedWithoutData = $derived(
		authConfigurationQuery.isError && authConfiguration === null
	);
	const canShowForm = $derived(
		!configurationLoading && !resetUnavailable && !configurationFailedWithoutData
	);

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (loading || !authConfiguration?.password_reset_enabled) return;
		const trimmedEmail = email.trim();
		if (!trimmedEmail) return;
		error = '';
		loading = true;
		try {
			const { error: responseError, response } = await client.POST('/auth/password-reset/request', {
				body: { email: trimmedEmail }
			});
			if (responseError) {
				error =
					responseError.detail ??
					(response.status === 429 ? m.error_reason_rate_limited() : m.error_reason_server());
				return;
			}
			email = '';
			submitted = true;
		} catch {
			error = m.error_reason_network();
		} finally {
			loading = false;
		}
	}
</script>

<svelte:head>
	<title>{appBranding.title(m.auth_forgot_title())}</title>
</svelte:head>

{#if configurationLoading && !authConfiguration}
	<StandaloneShell
		title={m.auth_forgot_heading()}
		description={m.auth_forgot_description()}
		logoHref="/"
		loading
		loadingLabel={m.common_loading()}
	/>
{:else if submitted}
	{#snippet successIcon()}
		<ProtectedIcon icon="success" class="size-6 text-success-foreground" />
	{/snippet}
	<StandaloneShell
		title={m.auth_forgot_success_title()}
		description={m.auth_forgot_success_description()}
		icon={successIcon}
		logoHref="/"
	>
		<Button variant="outline" href={resolve('login')} class="w-full">
			{m.auth_verify_email_back_to_login()}
		</Button>
	</StandaloneShell>
{:else}
	<StandaloneShell
		title={m.auth_forgot_heading()}
		description={canShowForm ? m.auth_forgot_description() : undefined}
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

		{#if resetUnavailable}
			<InlineNotice tone="info" class="mb-4 wrap-anywhere">
				<p>{m.auth_forgot_unavailable()}</p>
				{#if authConfiguration?.support_email}
					{@const supportEmail = authConfiguration.support_email}
					<p class="mt-1">
						<a
							class="rounded-sm font-medium break-words underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
							href={`mailto:${supportEmail}`}
						>
							{m.auth_forgot_contact_support({ email: supportEmail })}
						</a>
					</p>
				{/if}
			</InlineNotice>
		{/if}

		<!-- Without email delivery or loaded auth setup there is nothing to submit; the notice is the next step. -->
		{#if canShowForm}
			<form onsubmit={submit} class="space-y-4" aria-busy={loading}>
				<div class="space-y-2">
					<Label for="email">{m.common_email()}</Label>
					<Input
						id="email"
						type="email"
						bind:value={email}
						autocomplete="email"
						placeholder={m.auth_email_placeholder()}
						disabled={loading}
						oninput={() => {
							if (error) error = '';
						}}
						required
					/>
				</div>
				<Button
					type="submit"
					variant="focal"
					multiline
					class="min-h-[var(--theme-control-height)] w-full gap-2 py-2 [@media(pointer:coarse)]:min-h-11"
					disabled={loading}
				>
					{#if loading}<ProtectedIcon
							icon="loading"
							class="size-4 animate-spin motion-reduce:animate-none"
						/>{/if}
					{loading ? m.auth_forgot_loading() : m.auth_forgot_submit()}
				</Button>
			</form>
		{/if}

		<Button
			variant={canShowForm ? 'ghost' : 'outline'}
			href={resolve('login')}
			class={canShowForm ? 'mt-2 w-full' : 'w-full'}
		>
			{m.auth_verify_email_back_to_login()}
		</Button>
	</StandaloneShell>
{/if}
