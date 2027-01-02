<script lang="ts">
	import FounderNote from '#lib/components/founder-note.svelte';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { onMount, tick, untrack } from 'svelte';
	import { ThemeIcon, ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { trackCheckout } from '#lib/checkout-telemetry.ts';
	import { paymentProblemAfter, type PaymentProblem } from '#lib/checkout-recovery.ts';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import AccountBar from '#lib/components/account-bar.svelte';
	import ContactFounder from '#lib/components/checkout/contact-founder.svelte';
	import OrderSummary from '#lib/components/checkout/order-summary.svelte';
	import PaymentProblemNotice from '#lib/components/checkout/payment-problem-notice.svelte';
	import PlanPicker from '#lib/components/checkout/plan-picker.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { checkoutQuote, recurringPrice, type CheckoutQuote } from '#lib/checkout-quote.ts';
	import { formatMoney } from '#lib/format-number.ts';
	import { formatDate } from '#lib/relative-time.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Card, CardContent } from '@openpost/ui/components/card';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		billingPeriodFromSearchParams,
		onboardingPathForPlan,
		hostedPlanFromSearchParams,
		hostedPlans,
		normalizeBillingPeriod,
		normalizeHostedPlanID,
		paddleTransactionIDFromSearchParams,
		planPriceUSD,
		type BillingPeriod,
		type HostedPlanID
	} from '#lib/billing.ts';
	import { isHostedEdition } from '#lib/edition.ts';
	import { safeSameOriginRedirect } from '#lib/redirects.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		initializePaddle,
		type CheckoutOpenOptions,
		type Paddle,
		type PaddleEventData
	} from '@paddle/paddle-js';
	import { resolveAppPath } from '#lib/app-path.ts';
	import {
		billingCheckoutConfigQueryOptions,
		billingStatusQueryOptions,
		OpenPostQueryError,
		organizationQueryKeys,
		workspaceSettingsQueryKeys
	} from '@openpost/query-catalog';
	import { billingQueryAPI, invalidateBillingDependencies } from '#lib/query/billing.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { apiProblem, errorStatus, toUserMessage } from '#lib/errors.ts';
	import { serverConnection, wasUnanswered } from '#lib/server-connection.svelte.ts';

	type BillingURL = components['schemas']['BillingURLResponse'];
	type BrowserCheckoutConfig = components['schemas']['BillingCheckoutConfigResponse'];
	type CheckoutMode = 'attempt' | 'transaction';
	type CheckoutState =
		| 'loading'
		| 'ready'
		| 'confirming'
		| 'success'
		| 'error'
		| 'member'
		| 'unavailable';

	const frameClass = 'paddle-checkout-frame';

	let selectedPlanID = $state<HostedPlanID>('founder');
	let billingPeriod = $state<BillingPeriod>('monthly');
	/** False while the server says what was chosen last, so no other plan flashes up first. */
	let choiceKnown = $state(false);
	let checkout = $state.raw<BillingURL | null>(null);
	let paddle = $state.raw<Paddle | null>(null);
	let checkoutMode = $state<CheckoutMode>('attempt');
	let checkoutState = $state<CheckoutState>('loading');
	let error = $state('');
	let checkoutConfigWarning = $state('');
	let transactionID = $state('');
	let requestSequence = 0;
	let stopped = false;
	/** Bounds how often the page picks itself up after a server that stopped answering. */
	let restartsLeft = 5;
	/** The checkout in the address, until it loads or another plan is chosen. */
	let savedAttemptID = '';
	// Once Paddle has the payment, opening checkout again would start a second subscription.
	let paymentSubmitted = $state(false);
	let paymentProblem = $state<PaymentProblem | null>(null);
	let paddlePromise: Promise<Paddle | undefined> | null = null;
	let paddleConfiguration = '';
	let checkoutWorkspaceID = '';
	let checkoutOrganizationID = '';
	let paddleQuote = $state.raw<CheckoutQuote | null>(null);
	/** What the payment form is open with, so it can be moved to another plan or color scheme. */
	let openedWith: CheckoutOpenOptions | null = null;

	const workspace = $derived(workspaceCtx.currentWorkspace);
	const otherWorkspaces = $derived(
		workspaceCtx.workspaces.filter((other) => other.id !== workspace?.id && !other.plan_required)
	);
	const billingStatus = createQuery(
		() => ({
			...billingStatusQueryOptions(billingQueryAPI, workspace?.id ?? ''),
			enabled: checkoutMode === 'attempt' && Boolean(workspace?.plan_required)
		}),
		() => queryClient
	);
	/** Nothing is left to choose or pay here, so the plans and the form are gone. */
	const settled = $derived(
		paymentSubmitted || !['loading', 'ready', 'error'].includes(checkoutState)
	);
	const planEnded = $derived(['canceled', 'paused'].includes(billingStatus.data?.status ?? ''));
	const quote = $derived<CheckoutQuote>(
		paddleQuote ?? {
			currency: 'USD',
			dueToday: 0,
			recurring: planPriceUSD(
				hostedPlans.find((plan) => plan.id === selectedPlanID) ?? hostedPlans[0],
				billingPeriod
			),
			recurringTax: 0
		}
	);

	const trialEndsAt = $derived(quote.dueToday === 0 ? formatDate(checkout?.trial_ends_at) : '');

	function paddleLocale(): 'en' | 'pt' {
		return getLocaleTag().toLowerCase().startsWith('pt') ? 'pt' : 'en';
	}

	const checkoutTelemetry = trackCheckout(() => ({
		plan_id: selectedPlanID,
		billing_period: billingPeriod
	}));
	$effect(() => {
		if (paymentSubmitted && checkoutState === 'error') {
			untrack(() => checkoutTelemetry.failed('confirmation_delayed'));
		}
	});

	function handlePaddleEvent(event: PaddleEventData) {
		if (stopped) return;
		if (checkoutMode === 'attempt') checkoutTelemetry.paddleEvent(event.name);
		if (!paymentSubmitted) paymentProblem = paymentProblemAfter(paymentProblem, event.name);
		if (event.name === 'checkout.completed') {
			if (paymentSubmitted) return;
			paymentSubmitted = true;
			if (checkoutMode === 'transaction') {
				checkoutState = 'success';
				void invalidateBillingAndAudit();
				return;
			}
			rememberCheckout({ status: 'success' });
			void confirmSubscription();
			return;
		}
		if (paymentSubmitted) return;
		if (event.name === 'checkout.error') {
			failCheckout(undefined, m.checkout_embed_failed());
			return;
		}
		if (event.name === 'checkout.closed' || checkoutState === 'error') return;
		if (checkoutMode === 'transaction') {
			if (event.name === 'checkout.loaded') checkoutState = 'ready';
			return;
		}
		// The form stays covered until Paddle has the plan that is selected here.
		const priced = checkoutQuote(event.data, checkout?.provider_price_id ?? '');
		if (!priced) return;
		paddleQuote = priced;
		checkoutState = 'ready';
	}

	async function openFrame(instance: Paddle, options: CheckoutOpenOptions) {
		openedWith = options;
		await tick();
		if (stopped || openedWith !== options) return;
		instance.Checkout.open({
			...options,
			settings: {
				...options.settings,
				displayMode: 'inline',
				variant: 'one-page',
				// Paddle's dark form cannot be made to match ours, so the form keeps its light card.
				theme: 'light',
				locale: paddleLocale(),
				frameTarget: frameClass,
				frameInitialHeight: 450,
				frameStyle: 'width: 100%; min-width: 286px; background-color: transparent; border: none;'
			}
		});
	}

	function closeFrame() {
		paymentProblem = null;
		openedWith = null;
		paddle?.Checkout.close();
	}

	/** Reloading, or coming back to this address, continues the same checkout. */
	function rememberCheckout(change: Record<string, string>) {
		const target = new URL(page.url.href);
		target.searchParams.set('plan', selectedPlanID);
		target.searchParams.set('billing_period', billingPeriod);
		if (checkout?.id) target.searchParams.set('attempt', checkout.id);
		for (const [key, value] of Object.entries(change)) target.searchParams.set(key, value);
		void goto(resolveAppPath(`${target.pathname}${target.search}`), {
			shallow: true,
			replace: true
		});
	}

	/** The plan is active: let the app in and go where this person was heading. */
	async function enterApp(returnPath: string) {
		const gated = Boolean(workspace?.plan_required);
		await refreshAccess();
		if (stopped) return;
		await goto(resolveAppPath(returnPath || (gated ? '/today' : '/settings?tab=plan')), {
			replace: true
		});
	}

	/** The app opens by what the last start-up answer said about the plan, so ask again. */
	async function refreshAccess() {
		const projection = auth.captureUserProjection($auth.user?.id ?? '');
		const bootstrap = await workspaceCtx.loadWorkspaces(checkoutWorkspaceID || undefined);
		if (projection) auth.projectBootstrap(bootstrap, projection);
	}

	function chooseFrom(planID: HostedPlanID | '', period: BillingPeriod | ''): boolean {
		if (planID) selectedPlanID = planID;
		if (period) billingPeriod = period;
		return Boolean(planID);
	}

	/** Without a plan in the address, carry on with what this person last chose here. */
	async function recallChoice(workspaceID: string) {
		try {
			const status = await queryClient.fetchQuery({
				...billingStatusQueryOptions(billingQueryAPI, workspaceID),
				staleTime: 0
			});
			if (stopped) return;
			chooseFrom(
				normalizeHostedPlanID(status.chosen_plan_id || status.plan_id),
				normalizeBillingPeriod(status.chosen_billing_period || status.billing_period)
			);
		} catch {
			// The first plan is still a fair place to start.
		} finally {
			choiceKnown = true;
		}
	}

	function choosePlan(planID: HostedPlanID, period: BillingPeriod) {
		if (planID === selectedPlanID && period === billingPeriod) return;
		selectedPlanID = planID;
		billingPeriod = period;
		paddleQuote = null;
		paymentProblem = null;
		void createCheckout();
	}

	async function openWorkspace(target: (typeof workspaceCtx.workspaces)[number]) {
		if (await workspaceCtx.setWorkspace(target)) await goto(resolveAppPath('/'));
	}

	async function invalidateBillingAndAudit() {
		const workspaceID = checkoutWorkspaceID || workspaceCtx.currentWorkspace?.id || '';
		const organizationID = checkoutOrganizationID || organizationIDForWorkspace(workspaceID);
		await invalidateBillingDependencies(queryClient, {
			workspaceID,
			organizationID
		});
	}

	function organizationIDForWorkspace(workspaceID: string) {
		return (
			workspaceCtx.workspaces.find((workspace) => workspace.id === workspaceID)?.organization_id ??
			''
		);
	}

	async function invalidateCheckoutAudit(workspaceID: string, organizationID: string) {
		const invalidations = [
			queryClient.invalidateQueries({
				queryKey: organizationQueryKeys.instanceAuditRoot()
			}),
			queryClient.invalidateQueries({
				queryKey: workspaceSettingsQueryKeys.setup(workspaceID),
				exact: true
			})
		];
		if (organizationID) {
			invalidations.push(
				queryClient.invalidateQueries({
					queryKey: organizationQueryKeys.auditRoot(organizationID)
				})
			);
		}
		await Promise.all(invalidations);
	}

	async function initializePaddleForCheckout(
		config: Pick<BillingURL, 'environment' | 'client_token'>
	): Promise<Paddle> {
		const environment = config.environment?.trim().toLowerCase();
		const clientToken = config.client_token?.trim();
		if (!clientToken || (environment !== 'sandbox' && environment !== 'production')) {
			throw new Error(m.checkout_load_failed());
		}
		const configuration = `${environment}:${clientToken}`;
		if (paddle && paddleConfiguration === configuration) return paddle;
		if (paddleConfiguration && paddleConfiguration !== configuration) {
			throw new Error(m.checkout_load_failed());
		}
		if (!paddlePromise) {
			paddleConfiguration = configuration;
			paddlePromise = initializePaddle({
				environment,
				token: clientToken,
				eventCallback: handlePaddleEvent
			});
		}
		try {
			const instance = await paddlePromise;
			if (!instance) throw new Error(m.checkout_embed_failed());
			paddle = instance;
			return instance;
		} catch (caught) {
			paddlePromise = null;
			paddleConfiguration = '';
			throw caught;
		}
	}

	async function createCheckout() {
		savedAttemptID = '';
		const workspaceID = workspaceCtx.currentWorkspace?.id ?? '';
		const organizationID = workspaceCtx.currentWorkspace?.organization_id ?? '';
		const identity = auth.captureIdentity();
		if (!workspaceID) {
			checkoutState = 'error';
			error = m.checkout_workspace_missing();
			return;
		}
		const sequence = ++requestSequence;
		checkout = null;
		paddleQuote = null;
		checkoutState = 'loading';
		error = '';
		try {
			const {
				data,
				error: apiError,
				response
			} = await client.POST('/billing/checkout', {
				body: {
					workspace_id: workspaceID,
					plan_id: selectedPlanID,
					billing_period: billingPeriod,
					return_path: safeSameOriginRedirect(page.url, '')
				}
			});
			if (apiError?.code === 'plan_active') {
				if (sequence !== requestSequence || stopped) return;
				closeFrame();
				await enterApp(safeSameOriginRedirect(page.url, ''));
				return;
			}
			if (apiError || !data?.id || !data.provider_price_id || !data.customer_email) {
				throw apiError
					? apiProblem({ error: apiError, response })
					: new Error(m.checkout_load_failed());
			}
			const targetWorkspaceID = data.workspace_id || workspaceID;
			const targetOrganizationID = organizationIDForWorkspace(targetWorkspaceID) || organizationID;
			if (auth.isIdentityCurrent(identity)) {
				await invalidateCheckoutAudit(targetWorkspaceID, targetOrganizationID);
			}
			if (sequence !== requestSequence || stopped || !auth.isIdentityCurrent(identity)) return;
			checkoutWorkspaceID = targetWorkspaceID;
			checkoutOrganizationID = targetOrganizationID;
			await showCheckout(data, sequence);
			if (sequence === requestSequence && !stopped) rememberCheckout({});
		} catch (caught) {
			if (sequence !== requestSequence || stopped) return;
			await failLoading(caught, sequence);
		}
	}

	async function loadBoundCheckout(attemptID: string) {
		const sequence = ++requestSequence;
		checkout = null;
		paddleQuote = null;
		checkoutState = 'loading';
		error = '';
		try {
			const {
				data,
				error: apiError,
				response
			} = await client.GET('/billing/checkout/{attempt_id}', {
				params: { path: { attempt_id: attemptID } }
			});
			if (sequence !== requestSequence || stopped) return;
			// A checkout that ended or belongs to somebody else is no reason to stop: start a new one.
			if (apiError && response.status >= 400 && response.status < 500 && response.status !== 401) {
				await createCheckout();
				return;
			}
			if (
				apiError ||
				!data?.id ||
				!data.provider_price_id ||
				!data.customer_email ||
				!data.plan_id ||
				!data.billing_period
			) {
				throw apiError
					? apiProblem({ error: apiError, response })
					: new Error(m.checkout_load_failed());
			}
			const planID = normalizeHostedPlanID(data.plan_id);
			const period = normalizeBillingPeriod(data.billing_period);
			if (!planID || !period) throw new Error(m.checkout_load_failed());
			selectedPlanID = planID;
			checkoutWorkspaceID = data.workspace_id || workspaceCtx.currentWorkspace?.id || '';
			checkoutOrganizationID = organizationIDForWorkspace(checkoutWorkspaceID);
			billingPeriod = period;
			await showCheckout(data, sequence);
			savedAttemptID = '';
		} catch (caught) {
			if (sequence !== requestSequence || stopped) return;
			await failLoading(caught, sequence);
		}
	}

	/** Opens the payment form, or moves the open one to this plan and keeps what was typed. */
	async function showCheckout(data: BillingURL, sequence: number) {
		const instance = await initializePaddleForCheckout(data);
		if (sequence !== requestSequence || stopped) return;
		checkout = data;
		const options: CheckoutOpenOptions = {
			items: [{ priceId: data.provider_price_id ?? '', quantity: 1 }],
			customData: { checkout_id: data.id },
			customer: { email: data.customer_email ?? '' },
			settings: { allowLogout: false, showAddDiscounts: true, showAddTaxId: true }
		};
		if (openedWith) {
			openedWith = options;
			instance.Checkout.updateCheckout({ items: options.items, customData: options.customData });
			return;
		}
		await openFrame(instance, options);
	}

	async function loadManagedTransaction(loadOptions: { refresh?: boolean } = {}) {
		checkoutWorkspaceID = workspaceCtx.currentWorkspace?.id ?? '';
		checkoutOrganizationID = workspaceCtx.currentWorkspace?.organization_id ?? '';
		const sequence = ++requestSequence;
		checkout = null;
		paddleQuote = null;
		checkoutState = 'loading';
		error = '';
		checkoutConfigWarning = '';
		const options = billingCheckoutConfigQueryOptions(billingQueryAPI);
		const cachedConfig = queryClient.getQueryData<BrowserCheckoutConfig>(options.queryKey);
		if (cachedConfig && !loadOptions.refresh) {
			try {
				await openManagedTransaction(cachedConfig, sequence);
				void queryClient.fetchQuery(options).catch((caught) => {
					if (sequence !== requestSequence || stopped) return;
					handleCheckoutConfigRefreshFailure(caught, options.queryKey);
				});
				return;
			} catch {
				if (sequence !== requestSequence || stopped) return;
				queryClient.removeQueries({ queryKey: options.queryKey, exact: true });
			}
		}
		try {
			if (loadOptions.refresh) {
				await queryClient.invalidateQueries({
					queryKey: options.queryKey,
					exact: true
				});
			}
			const config = await queryClient.fetchQuery(options);
			await openManagedTransaction(config, sequence);
		} catch (caught) {
			if (sequence !== requestSequence || stopped) return;
			const authoritativeFailure = handleCheckoutConfigRefreshFailure(caught, options.queryKey);
			if (cachedConfig && !authoritativeFailure) {
				try {
					await openManagedTransaction(cachedConfig, sequence);
					return;
				} catch {
					if (sequence !== requestSequence || stopped) return;
					queryClient.removeQueries({
						queryKey: options.queryKey,
						exact: true
					});
				}
			}
			await failLoading(caught, sequence);
		}
	}

	async function openManagedTransaction(config: BrowserCheckoutConfig, sequence: number) {
		const instance = await initializePaddleForCheckout(config);
		if (sequence !== requestSequence || stopped) return;
		if (openedWith) closeFrame();
		await openFrame(instance, { transactionId: transactionID });
	}

	function handleCheckoutConfigRefreshFailure(
		cause: unknown,
		queryKey: readonly unknown[]
	): boolean {
		const authoritativeFailure =
			cause instanceof OpenPostQueryError && (cause.status === 401 || cause.status === 403);
		if (authoritativeFailure) {
			queryClient.removeQueries({ queryKey, exact: true });
		}
		checkoutConfigWarning = toUserMessage(cause, m.checkout_load_failed());
		return authoritativeFailure;
	}

	// Someone about to pay must not meet a dead end because OpenPost restarted at that
	// moment: the page keeps loading and goes on by itself once the server answers.
	// oxlint-disable-next-line anti-slop/no-unknown-parameters -- caught exceptions are untyped; toUserMessage narrows them.
	async function failLoading(caught: unknown, sequence: number) {
		if (wasUnanswered(caught) && restartsLeft > 0) {
			restartsLeft -= 1;
			await serverConnection.whenReachable();
			if (sequence === requestSequence && !stopped) await retryCheckout();
			return;
		}
		if (checkoutMode === 'attempt' && errorStatus(caught) !== 501) {
			checkoutTelemetry.failed('load_failed');
		}
		failCheckout(errorStatus(caught), toUserMessage(caught, m.checkout_load_failed()));
	}

	// A server without a billing provider answers 501. That is how this server
	// is set up, not a failure to retry: instance admins learn why, everyone
	// else goes back to the app.
	function failCheckout(status: number | undefined, message: string) {
		if (status === 501) {
			closeFrame();
			if (!$auth.user?.is_admin) {
				void goto(resolveAppPath('/'), { replaceState: true });
				return;
			}
			checkoutState = 'unavailable';
			return;
		}
		closeFrame();
		checkoutState = 'error';
		error = message;
	}

	function retryCheckout() {
		if (checkoutMode === 'transaction') return loadManagedTransaction({ refresh: true });
		if (paymentSubmitted) return confirmSubscription();
		// The form is drawn again from the start, because the last one may have failed half way.
		closeFrame();
		return savedAttemptID ? loadBoundCheckout(savedAttemptID) : createCheckout();
	}

	async function loadCheckoutReturn(attemptID: string) {
		try {
			const { data, error: apiError } = await client.GET('/billing/checkout/{attempt_id}/return', {
				params: { path: { attempt_id: attemptID } }
			});
			if (apiError || !data) return null;
			return data;
		} catch {
			return null;
		}
	}

	async function confirmSubscription() {
		paymentSubmitted = true;
		const identity = auth.captureIdentity();
		const sequence = ++requestSequence;
		checkoutState = 'confirming';
		error = '';
		const isCurrentRequest = () =>
			!stopped && sequence === requestSequence && auth.isIdentityCurrent(identity);
		if (!identity) {
			checkoutState = 'error';
			error = m.checkout_confirmation_delayed();
			return;
		}
		const attemptID = checkout?.id || page.url.searchParams.get('attempt') || '';
		if (!attemptID) {
			checkoutState = 'error';
			error = m.checkout_confirmation_delayed();
			return;
		}
		for (let attempt = 0; attempt < 30 && isCurrentRequest(); attempt += 1) {
			const result = await loadCheckoutReturn(attemptID);
			if (!isCurrentRequest()) return;
			if (result?.status === 'failed') {
				checkoutState = 'error';
				error = m.checkout_confirmation_delayed();
				return;
			}
			if (result?.status === 'success') {
				await invalidateBillingAndAudit();
				if (!isCurrentRequest()) return;
				if (result.return_path) {
					await enterApp(result.return_path);
					return;
				}
				// Without this answer the app would send them back here, so a failed one is asked again.
				await refreshAccess().catch(() => undefined);
				if (isCurrentRequest()) checkoutState = 'success';
				return;
			}
			await new Promise((resolvePromise) => window.setTimeout(resolvePromise, 1000));
			if (!isCurrentRequest()) return;
		}
		if (isCurrentRequest()) {
			checkoutState = 'error';
			error = m.checkout_confirmation_delayed();
		}
	}

	function continueToAccounts() {
		void goto(resolveAppPath('/settings?tab=accounts&onboarding=1'));
	}

	onMount(() => {
		const requestedTransaction = paddleTransactionIDFromSearchParams(page.url.searchParams);
		if (requestedTransaction) {
			checkoutMode = 'transaction';
			transactionID = requestedTransaction;
			// Only Hosted takes payments; any other server would answer 501.
			if (isHostedEdition()) void loadManagedTransaction();
			else failCheckout(501, '');
			return () => {
				stopped = true;
				requestSequence += 1;
				closeFrame();
			};
		}

		savedAttemptID = page.url.searchParams.get('attempt')?.trim() ?? '';
		const chosenInAddress = chooseFrom(
			hostedPlanFromSearchParams(page.url.searchParams),
			billingPeriodFromSearchParams(page.url.searchParams)
		);
		choiceKnown = chosenInAddress || Boolean(savedAttemptID);
		const workspaceReady = workspaceCtx.currentWorkspace?.id
			? Promise.resolve()
			: workspaceCtx.initialize();
		void workspaceReady
			.then(async () => {
				if (stopped) return;
				if (!workspaceCtx.currentWorkspace?.id) {
					const target = new URL(
						onboardingPathForPlan(selectedPlanID, billingPeriod),
						page.url.href
					);
					const redirect = safeSameOriginRedirect(page.url, '');
					if (redirect) target.searchParams.set('redirect', redirect);
					if (stopped) return;
					await goto(resolveAppPath(`${target.pathname}${target.search}`));
					return;
				}
				if (page.url.searchParams.get('status') === 'success') {
					void confirmSubscription();
					return;
				}
				const role = workspaceCtx.currentWorkspace.organization_role;
				if (workspaceCtx.currentWorkspace.plan_required && role === 'member') {
					checkoutState = 'member';
					return;
				}
				if (savedAttemptID) {
					void loadBoundCheckout(savedAttemptID);
					return;
				}
				if (!choiceKnown) await recallChoice(workspaceCtx.currentWorkspace.id);
				if (!stopped) void createCheckout();
			})
			.catch((caught) => {
				if (stopped) return;
				choiceKnown = true;
				checkoutState = 'error';
				error =
					caught instanceof Error && caught.message ? caught.message : m.checkout_load_failed();
			});
		return () => {
			stopped = true;
			requestSequence += 1;
			closeFrame();
		};
	});
</script>

<svelte:head>
	<title>{appBranding.title(m.checkout_title())}</title>
	<meta name="robots" content="noindex" />
</svelte:head>

{#snippet settingsLink()}
	{#if checkoutMode === 'attempt' && workspace}
		<Button variant="ghost" size="sm" href={resolveAppPath('/settings?tab=profile')}
			>{m.common_settings()}</Button
		>
	{/if}
{/snippet}

{#snippet legal()}
	<p class="text-xs/5 text-pretty text-muted-foreground" data-replay-words>
		{m.checkout_paddle_mor()}
		<a class="underline underline-offset-2 hover:text-foreground" href="https://openpo.st/terms"
			>{m.checkout_terms()}</a
		>,
		<a class="underline underline-offset-2 hover:text-foreground" href="https://openpo.st/privacy"
			>{m.public_home_privacy()}</a
		>,
		{m.checkout_and()}
		<a class="underline underline-offset-2 hover:text-foreground" href="https://openpo.st/refunds"
			>{m.public_home_refunds()}</a
		>.
	</p>
	{#if !paymentProblem}
		<div class="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
			<p class="text-muted-foreground">{m.billing_checkout_help()}</p>
			<ContactFounder />
		</div>
	{/if}
{/snippet}

{#snippet paymentForm()}
	{#if checkoutConfigWarning}
		<InlineNotice tone="warning" message={checkoutConfigWarning}>
			{#snippet actions()}
				<Button variant="outline" size="sm" onclick={() => void retryCheckout()}
					>{m.common_retry()}</Button
				>
			{/snippet}
		</InlineNotice>
	{/if}
	{#if checkoutState === 'error'}
		<InlineNotice tone="error" message={error}>
			{#snippet actions()}
				<Button variant="outline" size="sm" onclick={() => void retryCheckout()}
					>{m.common_retry()}</Button
				>
			{/snippet}
		</InlineNotice>
	{:else}
		<div
			class="rounded-xl border border-border bg-white px-4 py-5 shadow-sm sm:px-6 dark:border-transparent"
			style="color-scheme: light"
		>
			<div class="relative min-h-[28rem]" aria-busy={checkoutState !== 'ready'}>
				<div class={frameClass} inert={checkoutState !== 'ready'}></div>
				{#if checkoutState !== 'ready'}
					<div
						class="absolute inset-0 space-y-4 bg-white dark:[&_[data-slot=skeleton]]:bg-black/10"
						role="status"
					>
						<span class="sr-only">{m.checkout_loading()}</span>
						<Skeleton class="h-4 w-24" />
						<Skeleton class="h-11 w-full" />
						<Skeleton class="h-4 w-32" />
						<Skeleton class="h-11 w-full" />
						<div class="grid grid-cols-2 gap-3">
							<Skeleton class="h-11" />
							<Skeleton class="h-11" />
						</div>
						<Skeleton class="h-11 w-full" />
					</div>
				{/if}
			</div>
		</div>
		{#if paymentProblem}
			<PaymentProblemNotice
				problem={paymentProblem}
				trialAmount={checkoutMode === 'attempt' && quote.dueToday === 0
					? formatMoney(0, quote.currency)
					: undefined}
			/>
		{/if}
	{/if}
{/snippet}

<div class="min-h-dvh">
	<AccountBar actions={settingsLink} />

	{#if settled}
		<main class="mx-auto w-full max-w-lg px-4 py-12 sm:py-20">
			<Card>
				<CardContent
					class="flex flex-col items-center gap-6 px-6 py-10 text-center sm:px-10 sm:py-12"
				>
					{#if checkoutState === 'success'}
						<div
							class="flex size-14 items-center justify-center rounded-full bg-success/10 text-success-foreground"
						>
							<ThemeIcon role="check" class="size-7" />
						</div>
						<div class="space-y-2">
							<h1 class="text-2xl font-semibold tracking-tight">
								{checkoutMode === 'transaction'
									? m.checkout_managed_success_heading()
									: m.checkout_success_heading()}
							</h1>
							<p class="text-sm/6 text-pretty text-muted-foreground">
								{checkoutMode === 'transaction'
									? m.checkout_managed_success_description()
									: m.checkout_success_description()}
							</p>
							{#if trialEndsAt}
								<p class="text-sm/6 text-pretty">
									{m.settings_plan_trial_until({
										date: trialEndsAt,
										price: recurringPrice(quote, billingPeriod)
									})}
								</p>
							{/if}
						</div>
						{#if checkoutMode === 'attempt'}
							<div class="grid w-full gap-2 sm:w-auto">
								<Button variant="focal" size="lg" onclick={continueToAccounts}
									>{m.checkout_connect_account()}</Button
								>
								<Button variant="ghost" href={resolveAppPath('/')}
									>{m.onboarding_work_style_write()}</Button
								>
							</div>
						{/if}
					{:else if checkoutState === 'confirming'}
						<ProtectedIcon
							icon="loading"
							class="size-10 animate-spin text-primary motion-reduce:animate-none"
						/>
						<div class="space-y-2" role="status">
							<h1 class="text-xl font-semibold">{m.checkout_confirming_heading()}</h1>
							<p class="text-sm/6 text-pretty text-muted-foreground">
								{m.checkout_confirming_description()}
							</p>
						</div>
					{:else if checkoutState === 'error'}
						<InlineNotice tone="error" message={error} class="w-full text-start">
							{#snippet actions()}
								<Button variant="outline" size="sm" onclick={() => void retryCheckout()}
									>{m.common_retry()}</Button
								>
							{/snippet}
						</InlineNotice>
					{:else if checkoutState === 'member'}
						<div class="space-y-2" data-testid="checkout-member">
							<h1 class="text-xl font-semibold text-balance">
								{m.checkout_member_heading({ workspace: workspace?.name ?? '' })}
							</h1>
							<p class="text-sm/6 text-muted-foreground">{m.checkout_member_description()}</p>
						</div>
						{@render workspaceLinks()}
					{:else}
						<div class="space-y-2" data-testid="checkout-billing-unavailable">
							<h1 class="text-2xl font-semibold tracking-tight">
								{m.checkout_billing_unavailable_heading()}
							</h1>
						</div>
						<Button href={resolveAppPath('/')} size="lg"
							>{m.checkout_billing_unavailable_back()}</Button
						>
					{/if}
					{#if $auth.user}<FounderNote compact={checkoutState !== 'success'} />{/if}
				</CardContent>
			</Card>
		</main>
	{:else if checkoutMode === 'transaction'}
		<main class="mx-auto w-full max-w-lg px-4 py-8 sm:py-14">
			<h1 class="text-2xl font-semibold tracking-tight">{m.checkout_managed_heading()}</h1>
			<p class="mt-2 text-sm/6 text-pretty text-muted-foreground">
				{m.checkout_managed_link_description()}
			</p>
			<div class="mt-6 space-y-4">{@render paymentForm()}</div>
			<div class="mt-4">{@render legal()}</div>
		</main>
	{:else}
		<main
			class="mx-auto grid w-full max-w-5xl gap-8 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:gap-12 lg:py-14"
			style="padding-bottom: max(3rem, calc(env(safe-area-inset-bottom) + 1.5rem));"
		>
			<section class="space-y-6">
				<div class="space-y-2">
					<h1 class="text-2xl font-semibold tracking-tight text-balance" data-replay-words>
						{planEnded ? m.checkout_ended_heading() : m.checkout_trial_heading()}
					</h1>
					{#if planEnded}
						<p class="text-sm/6 text-pretty text-muted-foreground">
							{m.checkout_ended_description({ workspace: workspace?.name ?? '' })}
						</p>
					{/if}
				</div>
				<div class={['space-y-6', !choiceKnown && 'invisible']}>
					<PlanPicker planID={selectedPlanID} period={billingPeriod} onchoose={choosePlan} />
					<OrderSummary {quote} period={billingPeriod} trialEndsAt={checkout?.trial_ends_at} />
				</div>
				{@render workspaceLinks()}
			</section>
			<section class="space-y-4" aria-label={m.checkout_secure()}>
				{@render paymentForm()}
				{@render legal()}
			</section>
		</main>
	{/if}
</div>

{#snippet workspaceLinks()}
	{#if otherWorkspaces.length > 0}
		<div class="flex flex-wrap gap-2">
			{#each otherWorkspaces as other (other.id)}
				<Button variant="outline" size="sm" onclick={() => void openWorkspace(other)}>
					<bdi>{m.checkout_other_workspace({ workspace: other.name })}</bdi>
				</Button>
			{/each}
		</div>
	{/if}
{/snippet}
