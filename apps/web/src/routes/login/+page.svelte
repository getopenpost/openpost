<script lang="ts">
	import { navigateTo } from '#lib/leave-app.ts';
	import { isHostedEdition } from '#lib/edition.ts';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { readQueryErrorMessage } from '#lib/query/error-message.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { ThemeIcon, ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import PasswordField from '#lib/components/password-field.svelte';
	import Disclosure from '#lib/components/disclosure.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { safeSameOriginRedirect } from '#lib/redirects.ts';
	import { getAbortSignal, tick, untrack } from 'svelte';
	import { apiProblem, toUserMessage } from '#lib/errors.ts';
	import { client } from '#lib/api/client.ts';
	import type { OIDCProvider } from '#lib/api/client.ts';
	import AuthProviderButtons from '#lib/components/auth-provider-buttons.svelte';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		authConfigurationQueryOptions,
		oidcProvidersQueryOptions
	} from '@openpost/query-catalog';
	import { authQueryAPI } from '#lib/query/auth.ts';
	import {
		invitationTokenFromRedirect,
		loadInvitationPreview,
		type InvitationPreview
	} from '#lib/invitations.ts';

	let email = $state('');
	let password = $state('');
	let totpCode = $state('');
	let recoveryCode = $state('');
	let mfaMode = $state<'totp' | 'recovery'>('totp');
	let error = $state('');
	type Method = 'password' | 'totp' | 'recovery' | 'passkey';
	let pending = $state<Method | 'discover' | 'provider' | ''>('');
	const isLoading = $derived(Boolean(pending));
	let routeSignal: AbortSignal;
	let mfaToken = $state('');
	let mfaMethods = $state<string[]>([]);
	let discoveryEmail = $state('');
	const authConfigurationQuery = createQuery(() => authConfigurationQueryOptions(authQueryAPI));
	const oidcProvidersQuery = createQuery(() => oidcProvidersQueryOptions(authQueryAPI));
	const authConfiguration = $derived(authConfigurationQuery.data ?? null);
	const oidcProviders = $derived(oidcProvidersQuery.data ?? []);
	const queryLoadError = $derived(
		readQueryErrorMessage(authConfigurationQuery.error) ??
			readQueryErrorMessage(oidcProvidersQuery.error) ??
			''
	);
	const hostedEdition = isHostedEdition();

	const hostedLinks = $derived([
		{ path: 'pricing', label: m.public_home_full_pricing() },
		{ path: 'terms', label: m.public_home_terms() },
		{ path: 'privacy', label: m.public_home_privacy() },
		{ path: 'refunds', label: m.public_home_refunds() }
	]);
	const needsMfa = $derived(mfaToken.length > 0);

	let invitation = $state.raw<InvitationPreview | null>(null);

	$effect(() => {
		const url = page.url;
		routeSignal = getAbortSignal();
		pending = '';
		resetMfa();
		error = url.searchParams.get('oidc_error') ?? '';
		invitation = null;
		const token = invitationTokenFromRedirect(url);
		if (token) void loadInvitation(token, routeSignal);
		const owed = untrack(() => page.state.secondFactor);
		if (owed) askSecondFactor(owed.token, owed.methods);
	});

	async function loadInvitation(token: string, signal: AbortSignal) {
		const preview = await loadInvitationPreview(token).catch(() => null);
		if (signal.aborted || preview?.status !== 'pending') return;
		invitation = preview;
		if (!email) email = preview.email;
	}

	function loginTarget() {
		return safeSameOriginRedirect(page.url);
	}

	function registrationTarget() {
		const redirect = page.url.searchParams.get('redirect');

		return redirect ? `/register?redirect=${encodeURIComponent(redirect)}` : '/register';
	}

	function signIn(method: Method) {
		switch (method) {
			case 'password':
				return auth.login(email, password);
			case 'totp':
				return auth.verifyTOTP(mfaToken, totpCode);
			case 'recovery':
				return auth.verifyRecoveryCode(mfaToken, recoveryCode);
			case 'passkey':
				return auth.verifyPasskey(mfaToken);
		}
	}

	async function authenticate(method: Method, fallback: string) {
		if (pending) return;
		const signal = routeSignal;
		const target = loginTarget();
		pending = method;
		error = '';
		try {
			const result = await signIn(method);
			if (signal.aborted) return;
			if (result.success) {
				await goto(resolveAppPath(target));
			} else if (result.requiresEmailVerification && result.emailVerificationID) {
				const path = emailVerificationPath(
					result.emailVerificationID,
					result.emailVerificationEmail ?? email,
					result.emailDeliveryStatus
				);
				await goto(resolveAppPath(path));
			} else if (result.requiresMfa && result.mfaToken) {
				askSecondFactor(result.mfaToken, result.mfaMethods ?? []);
			} else {
				error = result.error || fallback;
			}
		} catch (cause) {
			if (!signal.aborted) error = toUserMessage(cause, fallback);
		} finally {
			if (!signal.aborted) pending = '';
		}
	}

	function handleSubmit(event: SubmitEvent) {
		event.preventDefault();
		return authenticate('password', m.auth_login_failed());
	}

	function handleVerifyRecoveryCode(event: SubmitEvent) {
		event.preventDefault();
		if (recoveryCode.trim().length >= 16)
			return authenticate('recovery', m.auth_login_recovery_code_failed());
	}

	function handleVerifyTOTP(event: SubmitEvent) {
		event.preventDefault();
		if (totpCode.length === 6) return authenticate('totp', m.auth_login_authenticator_failed());
	}

	function handleCodeInput(event: Event & { currentTarget: HTMLInputElement }) {
		totpCode = event.currentTarget.value.replace(/\D/g, '').slice(0, 6);
		event.currentTarget.value = totpCode;
		error = '';
	}

	function emailVerificationPath(
		challengeID: string,
		verificationEmail: string,
		deliveryStatus: 'sent' | 'failed' | undefined
	) {
		const query = new URLSearchParams({
			challenge: challengeID,
			email: verificationEmail,
			redirect: loginTarget(),
			delivery: deliveryStatus ?? 'sent'
		});
		return `/verify-email?${query}`;
	}

	function askSecondFactor(token: string, methods: string[]) {
		mfaToken = token;
		mfaMethods = methods;
		password = '';
		setMfaMode(methods.includes('totp') ? 'totp' : 'recovery');
	}

	function resetMfa() {
		mfaToken = '';
		mfaMethods = [];
		totpCode = '';
		recoveryCode = '';
		mfaMode = 'totp';
		error = '';
	}

	function setMfaMode(mode: 'totp' | 'recovery') {
		mfaMode = mode;
		error = '';
		void tick().then(() =>
			document.getElementById(mode === 'totp' ? 'totpCode' : 'recoveryCode')?.focus()
		);
	}

	function oidcStartURL(provider: OIDCProvider) {
		const query = new URLSearchParams({ return_path: loginTarget() });
		return `/api/v1/auth/oidc/${encodeURIComponent(provider.id)}/start?${query}`;
	}

	async function discoverSSO(event: SubmitEvent) {
		event.preventDefault();
		if (pending) return;
		const signal = routeSignal;
		error = '';
		pending = 'discover';
		try {
			const result = await client.GET('/auth/oidc/discover', {
				params: { query: { email: discoveryEmail.trim() } },
				signal
			});
			if (signal.aborted) return;
			if (result.error) throw apiProblem(result);
			if (!result.data?.found || !result.data.provider) {
				error = m.auth_sso_not_found();
				return;
			}
			navigateTo(oidcStartURL(result.data.provider));
			pending = 'provider';
		} catch (cause) {
			if (!signal.aborted) error = toUserMessage(cause, m.auth_sso_start_failed());
		} finally {
			if (!signal.aborted && pending === 'discover') pending = '';
		}
	}
</script>

<svelte:head>
	<title>{appBranding.title(m.auth_login_title())}</title>
</svelte:head>

<StandaloneShell
	title={needsMfa
		? m.auth_login_mfa_heading()
		: invitation
			? m.invite_landing_heading({ workspace: invitation.workspace_name })
			: m.auth_login_heading()}
	description={!needsMfa && invitation
		? m.invite_login_description({ inviter: invitation.inviter_name })
		: undefined}
	logoHref="/"
>
	{#if error}
		<InlineNotice tone="error" message={error} class="mb-4" />
	{/if}
	{#if queryLoadError}
		<InlineNotice tone="warning" message={queryLoadError} class="mb-4">
			{#snippet actions()}
				<Button
					type="button"
					variant="outline"
					size="sm"
					onclick={() =>
						void Promise.all([authConfigurationQuery.refetch(), oidcProvidersQuery.refetch()])}
				>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{/if}

	{#if needsMfa}
		<div class="space-y-4">
			{#if mfaMethods.includes('passkey')}
				<Button
					type="button"
					multiline
					class="w-full gap-2"
					onclick={() => authenticate('passkey', m.auth_login_passkey_failed())}
					variant={mfaMethods.length > 1 ? 'outline' : 'focal'}
					disabled={isLoading}
				>
					{#if pending === 'passkey'}
						<ProtectedIcon icon="loading" class="h-4 w-4 animate-spin motion-reduce:animate-none" />
						{m.auth_login_passkey_loading()}
					{:else}
						<ThemeIcon role="key" class="h-4 w-4" />
						{m.auth_login_passkey_submit()}
					{/if}
				</Button>
			{/if}

			{#if mfaMode === 'totp' && mfaMethods.includes('totp')}
				<form onsubmit={handleVerifyTOTP} class="space-y-4">
					<div class="space-y-2">
						<Label for="totpCode">{m.auth_login_authenticator_code()}</Label>
						<Input
							id="totpCode"
							value={totpCode}
							oninput={handleCodeInput}
							dir="ltr"
							disabled={isLoading}
							inputmode="numeric"
							autocomplete="one-time-code"
							pattern={'[0-9]{6}'}
							placeholder="123456"
							required
						/>
					</div>

					<Button
						type="submit"
						disabled={isLoading || totpCode.trim().length !== 6}
						multiline
						class="w-full gap-2"
					>
						{#if pending === 'totp'}
							<ProtectedIcon
								icon="loading"
								class="h-4 w-4 animate-spin motion-reduce:animate-none"
							/>
							{m.common_verifying()}
						{:else}
							<ThemeIcon role="security" class="h-4 w-4" />
							{m.auth_login_verify_code()}
						{/if}
					</Button>
				</form>
			{:else if mfaMode === 'recovery' && mfaMethods.includes('recovery_code')}
				<form onsubmit={handleVerifyRecoveryCode} class="space-y-4">
					<div class="space-y-2">
						<Label for="recoveryCode">{m.auth_login_recovery_code()}</Label>
						<Input
							id="recoveryCode"
							aria-describedby="recovery-code-help"
							bind:value={recoveryCode}
							dir="ltr"
							disabled={isLoading}
							autocomplete="one-time-code"
							autocapitalize="characters"
							spellcheck={false}
							maxlength={32}
							placeholder="XXXX-XXXX-XXXX-XXXX"
							required
						/>
						<p id="recovery-code-help" class="text-sm text-muted-foreground">
							{m.auth_login_recovery_code_help()}
						</p>
					</div>

					<Button
						type="submit"
						disabled={isLoading || recoveryCode.trim().length < 16}
						multiline
						class="w-full gap-2"
					>
						{#if pending === 'recovery'}
							<ProtectedIcon
								icon="loading"
								class="h-4 w-4 animate-spin motion-reduce:animate-none"
							/>
							{m.common_verifying()}
						{:else}
							<ThemeIcon role="security" class="h-4 w-4" />
							{m.auth_login_verify_recovery_code()}
						{/if}
					</Button>
				</form>
			{/if}

			{#if mfaMethods.includes('recovery_code') && mfaMode !== 'recovery'}
				<Button
					type="button"
					variant="outline"
					multiline
					class="w-full"
					onclick={() => setMfaMode('recovery')}
					disabled={isLoading}
				>
					{m.auth_login_use_recovery_code()}
				</Button>
			{:else if mfaMode === 'recovery' && mfaMethods.includes('totp')}
				<Button
					type="button"
					variant="outline"
					multiline
					class="w-full"
					onclick={() => setMfaMode('totp')}
					disabled={isLoading}
				>
					{m.auth_login_use_authenticator()}
				</Button>
			{/if}

			<Button
				type="button"
				variant="ghost"
				multiline
				class="w-full"
				onclick={resetMfa}
				disabled={isLoading}
			>
				{m.auth_login_different_account()}
			</Button>
		</div>
	{:else}
		{#if oidcProviders.length}
			<AuthProviderButtons
				providers={oidcProviders}
				returnPath={loginTarget()}
				disabled={isLoading}
				onstart={() => (pending = 'provider')}
				onerror={() => {
					pending = '';
					error = m.auth_sso_start_failed();
				}}
			/>

			<div class="my-4 flex items-center gap-3" aria-hidden="true">
				<div class="h-px flex-1 bg-border"></div>
				<span class="text-xs font-medium text-muted-foreground">{m.common_or()}</span>
				<div class="h-px flex-1 bg-border"></div>
			</div>
		{/if}

		<form onsubmit={handleSubmit} class="grid grid-cols-1 gap-4" aria-busy={isLoading}>
			<div class="space-y-2">
				<Label for="email">{m.common_email()}</Label>
				<Input
					type="email"
					id="email"
					bind:value={email}
					disabled={isLoading}
					required
					autocomplete="username"
					placeholder={m.auth_email_placeholder()}
				/>
			</div>

			<PasswordField
				id="password"
				label={m.common_password()}
				bind:value={password}
				disabled={isLoading}
				required
				autocomplete="current-password"
			/>

			{#if authConfiguration?.password_reset_enabled}
				<a
					href={resolveAppPath('/forgot-password')}
					class="-my-3 inline-flex min-h-11 items-center justify-self-end rounded-sm text-sm font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
				>
					{m.auth_login_forgot_password()}
				</a>
			{/if}

			<Button type="submit" variant="focal" disabled={isLoading} multiline class="w-full gap-2">
				{#if pending === 'password'}
					<ProtectedIcon icon="loading" class="h-4 w-4 animate-spin motion-reduce:animate-none" />
					{m.auth_login_loading()}
				{:else}
					{m.common_sign_in()}
				{/if}
			</Button>
		</form>

		{#if authConfiguration?.work_account_sign_in}
			<Disclosure summary={m.auth_sso_work_account()} class="mt-3 border-t pt-1">
				<form onsubmit={discoverSSO} class="space-y-3 pb-2">
					<div class="space-y-2">
						<Label for="sso-email">{m.auth_sso_work_email()}</Label>
						<Input
							id="sso-email"
							type="email"
							bind:value={discoveryEmail}
							disabled={isLoading}
							autocomplete="email"
							placeholder={m.auth_email_placeholder()}
							required
						/>
					</div>
					<Button
						type="submit"
						variant="outline"
						multiline
						class="w-full gap-2"
						disabled={isLoading}
					>
						{#if pending === 'discover'}
							<ProtectedIcon
								icon="loading"
								class="size-4 animate-spin motion-reduce:animate-none"
							/>
						{:else}
							<ThemeIcon role="organization" class="size-4" />
						{/if}
						{m.auth_sso_find_provider()}
					</Button>
				</form>
			</Disclosure>
		{/if}

		<p class="mt-2 text-center text-sm text-muted-foreground">
			{m.auth_login_no_account()}
			<a
				href={resolveAppPath(registrationTarget())}
				class="inline-flex min-h-11 items-center rounded-sm px-1 font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
			>
				{authConfiguration?.waitlist_enabled ? m.waitlist_submit() : m.auth_login_create_one()}
			</a>
		</p>

		{#if hostedEdition}
			<nav
				aria-label={m.public_home_legal_label()}
				class="mt-2 grid grid-cols-2 gap-x-2 border-t pt-2 text-center text-xs"
			>
				{#each hostedLinks as link (link.path)}
					<a
						class="inline-flex min-h-11 items-center justify-center rounded-sm px-1 text-muted-foreground hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
						href="https://openpo.st/{link.path}"
					>
						{link.label}
					</a>
				{/each}
			</nav>
		{/if}
	{/if}
</StandaloneShell>
