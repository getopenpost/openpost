<script lang="ts">
	import { auth } from '#lib/stores/auth.ts';
	import { ThemeIcon, ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import PasswordField from '#lib/components/password-field.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PurchaseChoiceError from '#lib/components/purchase-choice-error.svelte';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import HostedWaitlist from '#lib/components/hosted-waitlist.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { onboardingPathForPlan } from '#lib/billing.ts';
	import PurchaseChoiceSummary from '#lib/components/purchase-choice-summary.svelte';
	import {
		applyPurchaseChoice,
		resolvePurchaseChoice,
		type PurchaseChoice,
		type PurchaseChoiceErrorCode
	} from '#lib/purchase-choice.ts';
	import { safeSameOriginRedirect } from '#lib/redirects.ts';
	import { trackPublicImageEditorEvent } from '#lib/image-editor/public-telemetry.ts';
	import { captureTelemetryEvent } from '@openpost/telemetry';
	import { onDestroy, onMount } from 'svelte';
	import type { AuthConfiguration, OIDCProvider } from '#lib/api/client.ts';
	import AuthProviderButtons from '#lib/components/auth-provider-buttons.svelte';
	import {
		PASSWORD_MAX_CHARACTERS,
		PASSWORD_MIN_CHARACTERS,
		passwordCharacterCount
	} from '#lib/password-policy.ts';
	import {
		authConfigurationQueryOptions,
		authQueryKeys,
		oidcProvidersQueryOptions
	} from '@openpost/query-catalog';
	import { authQueryAPI } from '#lib/query/auth.ts';
	import { queryClient } from '#lib/query/client.ts';
	import {
		invitationTokenFromRedirect,
		loadInvitationPreview,
		type InvitationPreview
	} from '#lib/invitations.ts';

	let email = $state('');
	let invitation = $state.raw<InvitationPreview | null>(null);
	// An invitation link still admits its invitee when public registration is closed.
	const invitationToken = invitationTokenFromRedirect(page.url);
	const passwordRegistrationAllowed = (configuration: AuthConfiguration | null) =>
		Boolean(
			configuration?.registration_enabled ||
			(invitation && configuration) ||
			(invitationToken && configuration && !configuration.waitlist_enabled)
		);
	let password = $state('');
	let confirmPassword = $state('');
	let error = $state('');
	let isLoading = $state(false);
	let acceptedLegal = $state(false);
	let authConfiguration = $state<AuthConfiguration | null>(null);
	let configurationLoading = $state(true);
	let invitationLoading = $state(Boolean(invitationToken));
	let invitationLoad: Promise<void> = Promise.resolve();
	let providerLoadError = $state(false);
	let configurationLoadError = $state(false);
	let oidcProviders = $state.raw<OIDCProvider[]>([]);
	let purchaseChoice = $state.raw<PurchaseChoice | null>(null);
	let purchaseChoiceLoading = $state(false);
	let purchaseChoiceError = $state<PurchaseChoiceErrorCode | ''>('');
	let purchaseChoiceRequestSequence = 0;
	let registrationRequestSequence = 0;
	let active = true;
	const signupProviders = $derived(oidcProviders.filter((provider) => provider.kind === 'oauth'));
	// An invitee joins an existing workspace, so no plan is chosen and the waitlist does not apply.
	const purchaseChoiceNeeded = $derived(
		Boolean(authConfiguration?.purchase_choice_required) && !invitation
	);
	// Hosted OIDC sign-up still needs a plan, so invitees use the password form.
	const purchaseChoiceNeededForOidc = $derived(
		Boolean(invitation) && Boolean(authConfiguration?.purchase_choice_required)
	);
	const hostedSignup = $derived(authConfiguration?.purchase_choice_required !== false);
	const passwordLength = $derived(passwordCharacterCount(password));
	let showPasswordErrors = $state(false);
	const passwordTooLong = $derived(passwordLength > PASSWORD_MAX_CHARACTERS);
	const validLength = $derived(passwordLength >= PASSWORD_MIN_CHARACTERS && !passwordTooLong);
	const passwordsMatch = $derived(confirmPassword.length > 0 && confirmPassword === password);

	async function loadConfiguration() {
		const configurationOptions = authConfigurationQueryOptions(authQueryAPI);
		const providerOptions = oidcProvidersQueryOptions(authQueryAPI);
		const cachedConfiguration = queryClient.getQueryData<AuthConfiguration>(
			authQueryKeys.configuration()
		);
		const cachedProviders = queryClient.getQueryData<OIDCProvider[]>(authQueryKeys.oidcProviders());
		if (cachedConfiguration) authConfiguration = cachedConfiguration;
		if (cachedProviders) oidcProviders = cachedProviders;
		configurationLoading = !cachedConfiguration;
		error = '';
		providerLoadError = false;
		configurationLoadError = false;
		if (
			cachedConfiguration?.registration_enabled &&
			cachedConfiguration.purchase_choice_required &&
			!invitationToken &&
			!purchaseChoiceLoading
		) {
			void loadPurchaseChoice();
		}
		try {
			const results = await Promise.allSettled([
				queryClient.fetchQuery(configurationOptions),
				queryClient.fetchQuery(providerOptions)
			]);
			const configurationResult = results[0].status === 'fulfilled' ? results[0].value : null;
			const providerResult = results[1].status === 'fulfilled' ? results[1].value : null;

			if (!configurationResult && !authConfiguration) {
				error = m.auth_config_load_failed();
			} else if (configurationResult) {
				authConfiguration = configurationResult;
				if (
					!passwordRegistrationAllowed(configurationResult) &&
					!configurationResult.waitlist_enabled
				) {
					error = m.auth_registration_disabled();
				}
				if (
					configurationResult.registration_enabled &&
					configurationResult.purchase_choice_required
				) {
					await invitationLoad;
					if (!invitation && !purchaseChoiceLoading && !purchaseChoice && !purchaseChoiceError) {
						await loadPurchaseChoice();
					}
				}
			}

			if (providerResult) oidcProviders = providerResult;
			configurationLoadError = results[0].status === 'rejected';
			providerLoadError = !authConfiguration?.waitlist_enabled && results[1].status === 'rejected';

			if ((results[0].status === 'rejected' || providerLoadError) && !error) {
				error = m.auth_config_load_failed();
			}
		} catch {
			error = m.auth_config_load_failed();
		} finally {
			configurationLoading = false;
		}
	}

	async function loadPurchaseChoice() {
		const requestSequence = ++purchaseChoiceRequestSequence;
		const sourceURL = new URL(page.url.href);
		const route = `${sourceURL.pathname}${sourceURL.search}`;
		const isCurrentRequest = () =>
			active &&
			requestSequence === purchaseChoiceRequestSequence &&
			`${window.location.pathname}${window.location.search}` === route;
		purchaseChoiceLoading = true;
		purchaseChoiceError = '';
		try {
			const result = await resolvePurchaseChoice(sourceURL.searchParams);
			if (!isCurrentRequest()) return;
			if (!result.choice) {
				purchaseChoice = null;
				purchaseChoiceError = result.errorCode ?? 'unavailable';
				return;
			}
			purchaseChoice = result.choice;
			const sourceHref = sourceURL.href;
			const target = applyPurchaseChoice(sourceURL, result.choice);
			if (target.href !== sourceHref) {
				if (!isCurrentRequest()) return;
				await goto(resolveAppPath(`${target.pathname}${target.search}`), {
					replace: true,
					reset: false
				});
			}
		} catch {
			if (!isCurrentRequest()) return;
			purchaseChoice = null;
			purchaseChoiceError = 'unavailable';
		} finally {
			if (active && requestSequence === purchaseChoiceRequestSequence) {
				purchaseChoiceLoading = false;
			}
		}
	}

	onMount(() => {
		invitationLoad = loadInvitation();
		void loadConfiguration();
	});

	// An invitee signs up with the invited address and joins without creating a workspace.
	async function loadInvitation() {
		if (!invitationToken) return;
		const preview = await loadInvitationPreview(invitationToken).catch(() => null);
		if (active) invitationLoading = false;
		if (!active || !preview || preview.status !== 'pending') return;
		invitation = preview;
		email = preview.email;
	}

	onDestroy(() => {
		active = false;
		purchaseChoiceRequestSequence += 1;
		registrationRequestSequence += 1;
	});

	function registrationTarget() {
		const redirect = safeSameOriginRedirect(page.url, '');
		if (redirect.startsWith('/invite?')) return redirect;
		const planID = purchaseChoice?.plan_id ?? page.url.searchParams.get('plan');
		const billingPeriod =
			purchaseChoice?.billing_period ?? page.url.searchParams.get('billing_period');
		const onboardingPath = onboardingPathForPlan(planID, billingPeriod);
		const onboardingURL = new URL(onboardingPath || '/onboarding', page.url.href);
		if (purchaseChoice) applyPurchaseChoice(onboardingURL, purchaseChoice);
		const onboarding = `${onboardingURL.pathname}${onboardingURL.search}`;
		if (!redirect) return onboarding;
		const separator = onboarding.includes('?') ? '&' : '?';
		return `${onboarding}${separator}redirect=${encodeURIComponent(redirect)}`;
	}

	function oidcReturnTarget() {
		const target = new URL(registrationTarget(), page.url.href);
		target.searchParams.set('source', 'signup');
		return `${target.pathname}${target.search}`;
	}

	function loginTarget() {
		const redirect = safeSameOriginRedirect(page.url, '');
		return redirect ? `/login?redirect=${encodeURIComponent(redirect)}` : '/login';
	}

	function externalHref(href: string | undefined, fallback: string) {
		return { href: href || fallback } as const;
	}

	async function handleSubmit(e: SubmitEvent & { currentTarget: HTMLFormElement }) {
		e.preventDefault();
		error = '';
		if (!authConfiguration) {
			error = m.auth_config_load_failed();
			return;
		}
		if (!passwordRegistrationAllowed(authConfiguration)) {
			error = m.auth_registration_disabled();
			return;
		}
		if (purchaseChoiceNeeded && !purchaseChoice) {
			purchaseChoiceError ||= 'missing';
			return;
		}

		showPasswordErrors = true;
		if (!validLength || !passwordsMatch) {
			const field = e.currentTarget.elements.namedItem(
				validLength ? 'confirmPassword' : 'password'
			);
			if (field instanceof HTMLInputElement) field.focus();
			return;
		}

		if (authConfiguration?.legal_acceptance_required && !acceptedLegal) {
			error = m.auth_register_legal_required();
			return;
		}

		const requestSequence = ++registrationRequestSequence;
		const route = `${window.location.pathname}${window.location.search}`;
		const target = registrationTarget();
		const editorSignup = safeSameOriginRedirect(page.url, '').startsWith(
			'/image-editor/local_design_'
		);
		const selectedPurchaseChoice = purchaseChoice;
		const isCurrentRequest = () =>
			active &&
			requestSequence === registrationRequestSequence &&
			`${window.location.pathname}${window.location.search}` === route;
		isLoading = true;
		captureTelemetryEvent('signup started');

		const result = await auth.register({
			email,
			password,
			acceptedLegal,
			purchaseChoiceToken: selectedPurchaseChoice?.token,
			invitationToken: invitationToken || undefined
		});
		if (!isCurrentRequest()) return;

		if (result.success) {
			if (editorSignup) {
				trackPublicImageEditorEvent('image_editor_signup_completed', {
					source: 'editor'
				});
			}
			goto(resolveAppPath(target));
		} else if (result.requiresEmailVerification && result.emailVerificationID) {
			const query = new URLSearchParams({
				challenge: result.emailVerificationID,
				email: result.emailVerificationEmail ?? email,
				redirect: target,
				delivery: result.emailDeliveryStatus ?? 'sent'
			});
			if (selectedPurchaseChoice) {
				query.set('plan', selectedPurchaseChoice.plan_id);
				query.set('billing_period', selectedPurchaseChoice.billing_period);
				query.set('purchase_choice', selectedPurchaseChoice.token);
			}
			goto(resolveAppPath(`/verify-email?${query}`));
		} else {
			error = result.error || m.auth_register_failed();
			isLoading = false;
		}
	}
</script>

<svelte:head>
	<title
		>{authConfiguration?.waitlist_enabled
			? m.waitlist_title()
			: hostedSignup
				? m.auth_register_title()
				: m.auth_register_selfhost_title()}</title
	>
</svelte:head>

{#if (configurationLoading && !authConfiguration) || invitationLoading}
	<StandaloneShell title="OpenPost" logoHref="/" loading loadingLabel={m.common_loading()} />
{:else if authConfiguration?.waitlist_enabled && !invitation}
	<HostedWaitlist privacyURL={authConfiguration.privacy_url} loginHref={loginTarget()} />
{:else}
	<StandaloneShell
		title={invitation
			? m.invite_landing_heading({ workspace: invitation.workspace_name })
			: hostedSignup
				? m.auth_register_heading()
				: m.auth_register_selfhost_heading()}
		description={invitation
			? m.invite_register_description({ inviter: invitation.inviter_name })
			: purchaseChoiceNeeded && !purchaseChoice && !purchaseChoiceError
				? m.auth_register_description()
				: undefined}
		logoHref="/"
	>
		{#if invitation}
			<!-- The inviter's workspace plan applies; the invitee picks none. -->
		{:else if purchaseChoiceLoading}
			<div
				class="mb-4 flex items-center justify-center gap-2 rounded-lg border p-4 text-sm text-muted-foreground"
				role="status"
			>
				<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
				{m.purchase_choice_loading()}
			</div>
		{:else if purchaseChoice}
			<div class="mb-4">
				<PurchaseChoiceSummary choice={purchaseChoice} />
			</div>
		{:else if authConfiguration?.purchase_choice_required && purchaseChoiceError}
			<PurchaseChoiceError code={purchaseChoiceError} className="mb-4" />
		{/if}
		{#if error}
			<InlineNotice tone={authConfiguration ? 'warning' : 'error'} message={error} class="mb-4">
				{#snippet actions()}
					{#if !configurationLoading && (!authConfiguration || configurationLoadError || providerLoadError)}
						<Button variant="outline" size="sm" onclick={() => void loadConfiguration()}>
							{m.common_retry()}
						</Button>
					{/if}
				{/snippet}
			</InlineNotice>
		{/if}

		{#if authConfiguration?.registration_enabled && signupProviders.length && !purchaseChoiceNeededForOidc}
			<AuthProviderButtons
				providers={signupProviders}
				returnPath={oidcReturnTarget()}
				disabled={isLoading || purchaseChoiceLoading || (purchaseChoiceNeeded && !purchaseChoice)}
				signup={true}
				{purchaseChoice}
				onstart={() => captureTelemetryEvent('signup started')}
				onerror={(message) => (error = message)}
			/>
			<div class="my-4 flex items-center gap-3" aria-hidden="true">
				<div class="h-px flex-1 bg-border"></div>
				<span class="text-xs font-medium text-muted-foreground">{m.common_or()}</span>
				<div class="h-px flex-1 bg-border"></div>
			</div>
		{/if}

		<form onsubmit={handleSubmit} class="space-y-4" aria-busy={isLoading}>
			<div class="space-y-2">
				<Label for="email">{m.common_email()}</Label>
				<Input
					type="email"
					id="email"
					bind:value={email}
					required
					readonly={Boolean(invitation)}
					autocomplete="email"
					placeholder={m.auth_email_placeholder()}
				/>
			</div>

			<div class="space-y-1.5">
				<PasswordField
					id="password"
					label={m.common_password()}
					bind:value={password}
					required
					autocomplete="new-password"
					describedby="password-length"
				/>
				<p
					id="password-length"
					class="flex items-center gap-1.5 text-xs text-muted-foreground"
					aria-live="polite"
				>
					{#if passwordTooLong}
						<span class="text-destructive">{m.auth_register_password_long()}</span>
					{:else if showPasswordErrors && !validLength}
						<span class="text-destructive">{m.auth_register_password_short()}</span>
					{:else}
						{#if validLength}
							<ThemeIcon role="check" class="size-4 shrink-0 text-success-foreground" />
						{/if}
						<span class="sr-only"
							>{validLength ? m.auth_password_rule_met() : m.auth_password_rule_pending()}</span
						>
						{m.auth_password_rule_minimum()}
					{/if}
				</p>
			</div>

			<div>
				<PasswordField
					id="confirmPassword"
					label={m.auth_confirm_password()}
					bind:value={confirmPassword}
					required
					autocomplete="new-password"
					describedby="password-match"
				/>
				<div id="password-match" class="text-xs" aria-live="polite">
					{#if passwordsMatch}
						<p class="mt-1.5 flex items-center gap-1.5 text-muted-foreground">
							<ThemeIcon role="check" class="size-4 shrink-0 text-success-foreground" />
							{m.auth_password_rule_match()}
						</p>
					{:else if showPasswordErrors && confirmPassword}
						<p class="mt-1.5 text-destructive">{m.auth_register_password_mismatch()}</p>
					{/if}
				</div>
			</div>

			{#if authConfiguration?.legal_acceptance_required}
				<div class="flex min-h-11 items-start gap-3">
					<Checkbox id="legal-acceptance" bind:checked={acceptedLegal} required />
					<Label for="legal-acceptance" class="block min-w-0 flex-1 text-sm leading-5 font-normal">
						{m.auth_register_legal_prefix()}
						<a
							{...externalHref(authConfiguration.terms_url, 'https://openpo.st/terms')}
							target="_blank"
							rel="noreferrer"
							class="font-medium text-primary underline-offset-4 hover:underline"
							>{m.public_home_terms()}</a
						>
						{m.auth_register_legal_join()}
						<a
							{...externalHref(authConfiguration.privacy_url, 'https://openpo.st/privacy')}
							target="_blank"
							rel="noreferrer"
							class="font-medium text-primary underline-offset-4 hover:underline"
							>{m.public_home_privacy()}</a
						>.
					</Label>
				</div>
			{/if}

			<Button
				type="submit"
				variant="focal"
				multiline
				disabled={isLoading ||
					configurationLoading ||
					!authConfiguration ||
					!passwordRegistrationAllowed(authConfiguration) ||
					purchaseChoiceLoading ||
					(purchaseChoiceNeeded && !purchaseChoice) ||
					(Boolean(authConfiguration?.legal_acceptance_required) && !acceptedLegal)}
				class="min-h-11 w-full gap-2 py-2 md:min-h-[var(--theme-control-height)]"
			>
				{#if isLoading}
					<ProtectedIcon icon="loading" class="h-4 w-4 animate-spin motion-reduce:animate-none" />
					{m.auth_register_loading()}
				{:else}
					{m.common_create_account()}
				{/if}
			</Button>
		</form>

		<p class="mt-2 text-center text-sm text-muted-foreground">
			{m.auth_register_have_account()}
			<a
				href={resolveAppPath(loginTarget())}
				class="inline-flex min-h-11 items-center px-1 font-medium text-primary hover:underline"
				>{m.common_sign_in()}</a
			>
		</p>
	</StandaloneShell>
{/if}
