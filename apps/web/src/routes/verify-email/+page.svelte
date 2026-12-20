<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { goto } from '$app/navigation';
	import { ThemeIcon, ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { page } from '$app/state';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { m } from '#lib/paraglide/messages.js';
	import { safeSameOriginRedirect } from '#lib/redirects.ts';
	import { auth } from '#lib/stores/auth.ts';
	import PurchaseChoiceSummary from '#lib/components/purchase-choice-summary.svelte';
	import PurchaseChoiceError from '#lib/components/purchase-choice-error.svelte';
	import {
		copyPurchaseChoice,
		resolvePurchaseChoice,
		type PurchaseChoice,
		type PurchaseChoiceErrorCode
	} from '#lib/purchase-choice.ts';
	import { onMount, tick } from 'svelte';
	import type { AuthConfiguration } from '#lib/api/client.ts';
	import {
		authConfigurationQueryOptions,
		authQueryKeys,
		OpenPostQueryError
	} from '@openpost/query-catalog';
	import { authQueryAPI } from '#lib/query/auth.ts';
	import { queryClient } from '#lib/query/client.ts';

	let challengeID = $state(page.url.searchParams.get('challenge') ?? '');
	let email = $state(page.url.searchParams.get('email') ?? '');
	let deliveryStatus = $state(page.url.searchParams.get('delivery') ?? 'sent');
	let code = $state('');
	let codeInput = $state<HTMLInputElement | null>(null);
	let error = $state('');
	let notice = $state('');
	let isVerifying = $state(false);
	let isResending = $state(false);
	let resendSeconds = $state(page.url.searchParams.get('delivery') === 'sent' ? 60 : 0);
	let purchaseChoice = $state.raw<PurchaseChoice | null>(null);
	let purchaseChoiceRequired = $state(false);
	let purchaseContextLoading = $state(Boolean(page.url.searchParams.get('challenge')));
	let purchaseChoiceError = $state<PurchaseChoiceErrorCode | ''>('');
	let configurationBackgroundError = $state('');
	let configLoadFailed = $state(false);
	let verificationRequestSequence = 0;
	let resendRequestSequence = 0;
	let purchaseContextRequestSequence = 0;
	let active = true;
	const canVerify = $derived(
		challengeID.length > 0 &&
			/^\d{6}$/.test(code) &&
			!purchaseContextLoading &&
			(!purchaseChoiceRequired || Boolean(purchaseChoice))
	);

	const description = $derived(
		challengeID && email ? m.auth_verify_email_description({ email }) : undefined
	);

	function handleCodeInput(event: Event & { currentTarget: HTMLInputElement }) {
		const digits = event.currentTarget.value.replace(/\D/g, '').slice(0, 6);
		if (event.currentTarget.value !== digits) {
			event.currentTarget.value = digits;
		}
		code = digits;
		if (error && !configLoadFailed) error = '';
	}

	onMount(() => {
		if (!challengeID) return;
		void loadPurchaseContext();
		const timer = window.setInterval(() => {
			if (resendSeconds > 0) resendSeconds -= 1;
		}, 1000);
		return () => {
			active = false;
			window.clearInterval(timer);
			verificationRequestSequence += 1;
			resendRequestSequence += 1;
			purchaseContextRequestSequence += 1;
		};
	});

	async function loadPurchaseContext() {
		const requestSequence = ++purchaseContextRequestSequence;
		const route = `${window.location.pathname}${window.location.search}`;
		const isCurrentRequest = () =>
			active &&
			requestSequence === purchaseContextRequestSequence &&
			`${window.location.pathname}${window.location.search}` === route;
		const configurationOptions = authConfigurationQueryOptions(authQueryAPI);
		const cachedConfiguration = queryClient.getQueryData<AuthConfiguration>(
			authQueryKeys.configuration()
		);
		purchaseContextLoading = cachedConfiguration === undefined;
		error = '';
		configLoadFailed = false;
		configurationBackgroundError = '';
		purchaseChoiceError = '';
		try {
			if (cachedConfiguration) {
				await applyPurchaseConfiguration(cachedConfiguration, isCurrentRequest);
				if (!isCurrentRequest()) return;
				purchaseContextLoading = false;
			}
			const configuration = await queryClient.fetchQuery(configurationOptions);
			if (!isCurrentRequest()) return;
			await applyPurchaseConfiguration(configuration, isCurrentRequest);
		} catch (cause) {
			if (!isCurrentRequest()) return;
			if (cause instanceof OpenPostQueryError && (cause.status === 401 || cause.status === 403)) {
				queryClient.removeQueries({
					queryKey: configurationOptions.queryKey,
					exact: true
				});
				error = m.auth_config_load_failed();
				configLoadFailed = true;
			} else if (cachedConfiguration) {
				configurationBackgroundError = m.auth_config_load_failed();
			} else {
				error = m.auth_config_load_failed();
				configLoadFailed = true;
			}
		} finally {
			if (isCurrentRequest()) purchaseContextLoading = false;
		}
	}

	async function applyPurchaseConfiguration(
		configuration: AuthConfiguration,
		isCurrentRequest: () => boolean
	) {
		if (!isCurrentRequest()) return;
		// Accepting an invitation joins an existing workspace, so no plan is chosen.
		const invitedSignup = safeSameOriginRedirect(page.url, '').startsWith('/invite?');
		purchaseChoiceRequired = (configuration.purchase_choice_required ?? false) && !invitedSignup;
		const hasPurchaseParams = ['plan', 'billing_period', 'purchase_choice'].some((key) =>
			page.url.searchParams.has(key)
		);
		if (!purchaseChoiceRequired && !hasPurchaseParams) return;
		try {
			const result = await resolvePurchaseChoice(page.url.searchParams);
			if (!isCurrentRequest()) return;
			purchaseChoice = result.choice ?? null;
			purchaseChoiceError = result.choice ? '' : (result.errorCode ?? 'unavailable');
		} catch {
			if (!isCurrentRequest()) return;
			purchaseChoice = null;
			purchaseChoiceError = 'unavailable';
		}
	}

	async function verify(event: SubmitEvent) {
		event.preventDefault();
		if (!canVerify || isVerifying || isResending) return;

		resendRequestSequence += 1;
		const requestSequence = ++verificationRequestSequence;
		const route = `${window.location.pathname}${window.location.search}`;
		const target = safeSameOriginRedirect(page.url);
		const isCurrentRequest = () =>
			active &&
			requestSequence === verificationRequestSequence &&
			`${window.location.pathname}${window.location.search}` === route;
		error = '';
		configLoadFailed = false;
		notice = '';
		isVerifying = true;
		try {
			const result = await auth.verifyEmail(challengeID, code);
			if (!isCurrentRequest()) return;
			if (result.success) {
				resendRequestSequence += 1;
				await goto(resolveAppPath(target));
				return;
			}
			error = result.error ?? m.auth_verify_email_invalid();
			isVerifying = false;
		} catch {
			if (!isCurrentRequest()) return;
			error = m.error_reason_network();
			isVerifying = false;
		}
	}

	async function resend() {
		if (!challengeID || resendSeconds > 0 || isResending || isVerifying) return;

		const requestSequence = ++resendRequestSequence;
		const sourceURL = new URL(page.url.href);
		const route = `${sourceURL.pathname}${sourceURL.search}`;
		const pendingChallengeID = challengeID;
		const isCurrentRequest = () =>
			active &&
			requestSequence === resendRequestSequence &&
			`${window.location.pathname}${window.location.search}` === route;
		error = '';
		configLoadFailed = false;
		notice = '';
		isResending = true;
		try {
			const result = await auth.resendEmailVerification(pendingChallengeID);
			if (!isCurrentRequest()) return;
			isResending = false;
			if (!result.requiresEmailVerification || !result.emailVerificationID) {
				error = result.error ?? m.auth_verify_email_delivery_failed();
				return;
			}

			challengeID = result.emailVerificationID;
			email = result.emailVerificationEmail ?? email;
			deliveryStatus = result.emailDeliveryStatus ?? 'sent';
			code = '';
			if (deliveryStatus === 'sent') {
				notice = m.auth_verify_email_resent();
				resendSeconds = 60;
				await tick();
				codeInput?.focus();
			} else {
				error = m.auth_verify_email_delivery_failed();
			}

			const query = new URLSearchParams({
				challenge: challengeID,
				email,
				delivery: deliveryStatus,
				redirect: safeSameOriginRedirect(sourceURL)
			});
			copyPurchaseChoice(sourceURL.searchParams, query);
			if (!isCurrentRequest()) return;
			await goto(resolveAppPath(`/verify-email?${query}`), {
				replace: true,
				reset: false
			});
		} catch {
			if (!isCurrentRequest()) return;
			isResending = false;
			error = m.auth_verify_email_delivery_failed();
		}
	}
</script>

<svelte:head>
	<title>{appBranding.title(m.auth_verify_email_title())}</title>
</svelte:head>

{#snippet icon()}
	<ThemeIcon role="mail" class="size-6" />
{/snippet}

{#snippet retryConfigAction()}
	<Button variant="outline" size="sm" onclick={() => void loadPurchaseContext()}>
		{m.common_retry()}
	</Button>
{/snippet}

<StandaloneShell
	title={m.auth_forgot_success_title()}
	{description}
	icon={challengeID ? icon : undefined}
	logoHref="/"
>
	{#if !challengeID}
		<InlineNotice tone="error" message={m.auth_verify_email_invalid()} />

		<Button variant="focal" class="mt-4 w-full" href={resolve('login')}>
			{m.auth_verify_email_back_to_login()}
		</Button>
	{:else}
		{#if purchaseContextLoading}
			<div
				class="mb-4 flex items-center justify-center gap-2 rounded-md border p-3 text-sm text-muted-foreground"
				role="status"
				aria-live="polite"
			>
				<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
				{m.purchase_choice_loading()}
			</div>
		{:else if purchaseChoice}
			<div class="mb-4">
				<PurchaseChoiceSummary choice={purchaseChoice} />
			</div>
		{:else if purchaseChoiceRequired && purchaseChoiceError}
			<PurchaseChoiceError code={purchaseChoiceError} className="mb-4" />
		{/if}
		{#if deliveryStatus === 'failed' && error !== m.auth_verify_email_delivery_failed()}
			<InlineNotice tone="warning" message={m.auth_verify_email_delivery_failed()} class="mb-4" />
		{/if}
		{#if configurationBackgroundError}
			<InlineNotice
				tone="warning"
				message={configurationBackgroundError}
				actions={retryConfigAction}
				class="mb-4"
			/>
		{/if}
		{#if error}
			<InlineNotice
				tone="error"
				message={error}
				actions={configLoadFailed ? retryConfigAction : undefined}
				class="mb-4"
			/>
		{:else if notice}
			<InlineNotice tone="success" message={notice} class="mb-4" />
		{/if}

		<form class="space-y-4" onsubmit={verify} aria-busy={isVerifying}>
			<div class="space-y-2">
				<Label for="verification-code">{m.auth_verify_email_code()}</Label>
				<Input
					id="verification-code"
					bind:ref={codeInput}
					value={code}
					oninput={handleCodeInput}
					inputmode="numeric"
					autocomplete="one-time-code"
					autocapitalize="off"
					autocorrect="off"
					spellcheck={false}
					dir="ltr"
					pattern={'[0-9]{6}'}
					class="ps-[calc(0.75rem+0.25em)] text-center font-mono text-lg tracking-[0.25em]"
					disabled={isVerifying || isResending}
					required
				/>
			</div>

			<Button
				type="submit"
				variant="focal"
				multiline
				class="min-h-11 w-full gap-2 py-2 md:min-h-[var(--theme-control-height)]"
				disabled={!canVerify || isVerifying || isResending}
			>
				{#if isVerifying}
					<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
					{m.common_verifying()}
				{:else}
					{m.auth_verify_email_submit()}
				{/if}
			</Button>
		</form>

		<Button
			type="button"
			variant="link"
			multiline
			class="mt-2 min-h-11 w-full gap-2 py-2"
			disabled={isResending || isVerifying || resendSeconds > 0}
			onclick={() => void resend()}
		>
			{#if isResending}
				<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
				{m.auth_forgot_loading()}
			{:else if resendSeconds > 0}
				{m.auth_verify_email_resend_in({ seconds: resendSeconds })}
			{:else}
				{m.common_send_a_new_code()}
			{/if}
		</Button>

		<Button
			variant="ghost"
			multiline
			href={resolve('login')}
			class="min-h-11 w-full py-2 text-muted-foreground"
		>
			{m.auth_verify_email_back_to_login()}
		</Button>
	{/if}
</StandaloneShell>
