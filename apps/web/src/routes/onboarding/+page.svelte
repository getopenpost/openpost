<script lang="ts">
	import FounderNote from '#lib/components/founder-note.svelte';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { onDestroy, onMount } from 'svelte';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { get } from 'svelte/store';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { client } from '#lib/api/client.ts';
	import { apiProblem, toUserMessage, UserFacingError } from '#lib/errors.ts';
	import { workspaceCreationAttempt } from '#lib/query/create-workspace.ts';
	import type { AuthConfiguration } from '#lib/api/client.ts';
	import {
		authConfigurationQueryOptions,
		authQueryKeys,
		organizationQueryKeys,
		OpenPostQueryError,
		workspaceCreationCachePlan
	} from '@openpost/query-catalog';
	import { authQueryAPI } from '#lib/query/auth.ts';
	import { executeQueryCachePlan } from '#lib/query/cache-plan.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { sidebarPreferences } from '#lib/stores/sidebar-preferences.svelte.ts';
	import { websiteAddress, websiteStartPath } from '#lib/website-start/address.ts';
	import { validateWorkspaceName } from '#lib/workspace-name.ts';
	import FormField from '#lib/components/form-field.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { safeSameOriginRedirect } from '#lib/redirects.ts';
	import { resolvePurchaseChoice, type PurchaseChoice } from '#lib/purchase-choice.ts';

	let isSubmitting = $state(false);
	let loadError = $state('');
	let configurationBackgroundError = $state('');
	let submitError = $state('');
	let welcomeActor: string | undefined;
	let pageLoading = $state(true);
	let managedAccount = $state(false);
	let managedOrganizationName = $state('');
	let workspaceName = $state('');
	const { name, error: nameError } = $derived(validateWorkspaceName(workspaceName));
	const createWorkspace = workspaceCreationAttempt();
	let purchaseChoiceRequired = $state(true);
	const timezone = browserTimezone();
	let website = $state('');
	let websiteLeft = $state(false);
	const websiteError = $derived(
		website.trim() && !websiteAddress(website) ? m.website_start_invalid() : ''
	);
	let onboardingLoadSequence = 0;
	let onboardingSubmissionSequence = 0;
	let active = true;

	onDestroy(() => {
		active = false;
		onboardingLoadSequence += 1;
		onboardingSubmissionSequence += 1;
	});

	function loginTarget() {
		return `/login?redirect=${encodeURIComponent(`${page.url.pathname}${page.url.search}`)}`;
	}

	function existingSignupTarget() {
		return safeSameOriginRedirect(page.url);
	}

	/** A given website is read once the workspace is ready. An explicit destination waits behind it. */
	function resumeTarget(): string {
		const redirect = safeSameOriginRedirect(page.url, '');
		const address = websiteAddress(website);
		if (!address) return redirect;
		const target = websiteStartPath(address);
		return redirect ? `${target}&redirect=${encodeURIComponent(redirect)}` : target;
	}

	function checkoutTarget(attemptID: string, choice: PurchaseChoice) {
		const params = new URLSearchParams({
			attempt: attemptID,
			plan: choice.plan_id,
			billing_period: choice.billing_period
		});
		const redirect = resumeTarget();
		if (redirect) params.set('redirect', redirect);
		return `/checkout?${params}`;
	}

	async function invalidateWorkspaceInventory() {
		await executeQueryCachePlan(queryClient, workspaceCreationCachePlan());
	}

	async function invalidateWelcomeAudit(workspaceID: string) {
		const organizationID =
			workspaceCtx.workspaces.find((workspace) => workspace.id === workspaceID)?.organization_id ??
			'';
		const invalidations = [
			queryClient.invalidateQueries({
				queryKey: organizationQueryKeys.instanceAuditRoot()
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

	onMount(() => {
		const unsubscribe = auth.subscribe((state) => {
			if (state.isLoading) return;
			const actor = state.user?.id ?? '';
			if (actor !== welcomeActor) {
				welcomeActor = actor;
				onboardingLoadSequence += 1;
				onboardingSubmissionSequence += 1;
				isSubmitting = false;
				submitError = '';
				workspaceName = '';
				website = '';
				websiteLeft = false;
				pageLoading = true;
				managedAccount = state.user?.is_managed ?? false;
				managedOrganizationName = state.user?.managed_organization_name ?? '';
				if (!state.isAuthenticated) {
					void goto(resolveAppPath(loginTarget()));
					return;
				}
				void loadWelcome();
			}
		});
		return unsubscribe;
	});

	async function loadWelcome() {
		const requestSequence = ++onboardingLoadSequence;
		pageLoading = true;
		loadError = '';
		configurationBackgroundError = '';
		try {
			await workspaceCtx.initialize();
			if (requestSequence !== onboardingLoadSequence) return;
			const currentWorkspace = workspaceCtx.currentWorkspace;
			if (currentWorkspace) {
				await goto(resolveAppPath(existingSignupTarget()));
				return;
			}
			if (!managedAccount) {
				const configurationOptions = authConfigurationQueryOptions(authQueryAPI);
				const cachedConfiguration = queryClient.getQueryData<AuthConfiguration>(
					authQueryKeys.configuration()
				);
				if (cachedConfiguration) {
					applyAuthConfiguration(cachedConfiguration);
					pageLoading = false;
				}
				try {
					const configuration = await queryClient.fetchQuery(configurationOptions);
					if (requestSequence !== onboardingLoadSequence) return;
					applyAuthConfiguration(configuration);
				} catch (cause) {
					if (requestSequence !== onboardingLoadSequence) return;
					if (
						cause instanceof OpenPostQueryError &&
						(cause.status === 401 || cause.status === 403)
					) {
						queryClient.removeQueries({
							queryKey: configurationOptions.queryKey,
							exact: true
						});
						throw cause;
					}
					if (!cachedConfiguration) throw cause;
					configurationBackgroundError = m.workspace_load_failed();
				}
			}
		} catch (caught) {
			if (requestSequence !== onboardingLoadSequence) return;
			console.error('Failed to load welcome state:', caught);
			loadError = m.workspace_load_failed();
		} finally {
			if (requestSequence === onboardingLoadSequence) pageLoading = false;
		}
	}

	function applyAuthConfiguration(configuration: AuthConfiguration) {
		// Hosted signup has always required an explicit purchase choice. Keep that
		// default when older or proxied auth/config responses omit the field.
		purchaseChoiceRequired = configuration.purchase_choice_required !== false;
	}

	function postWelcome(choice: PurchaseChoice) {
		return client.POST('/billing/welcome', {
			body: {
				workspace_name: name,
				plan_id: choice.plan_id,
				billing_period: choice.billing_period,
				purchase_choice_token: choice.token,
				return_path: resumeTarget()
			}
		});
	}

	/** Creates the workspace and its checkout. Checkout shows the plan and lets them change it. */
	async function createWithCheckout(isCurrent: () => boolean) {
		const choice = await resolvePurchaseChoice(page.url.searchParams);
		if (!isCurrent()) return;
		if (!choice) throw new UserFacingError(m.purchase_choice_unavailable());
		const { data, error, response } = await postWelcome(choice);
		if (error || !data?.workspace_id || !data.checkout?.id) {
			throw apiProblem({ error, response });
		}
		return { choice, workspaceID: data.workspace_id, attemptID: data.checkout.id };
	}

	// New workspaces schedule in the browser's timezone. Settings can change it later.
	async function applyWorkspaceTimezone(isCurrent: () => boolean) {
		if (!timezone || timezone === workspaceCtx.settings.timezone || !isCurrent()) return;
		try {
			await workspaceCtx.saveSettings({ timezone });
		} catch (cause) {
			// The workspace exists; the timezone stays editable in Settings.
			console.error('Failed to apply the onboarding timezone:', cause);
		}
	}

	async function confirmWelcome(event: SubmitEvent) {
		event.preventDefault();
		if (isSubmitting || nameError || !welcomeActor) return;
		websiteLeft = true;
		if (websiteError) {
			document.getElementById('website')?.focus();
			return;
		}
		isSubmitting = true;
		submitError = '';
		// The first screen is somewhere to write.
		sidebarPreferences.applyWritingFirstDefaults();
		const actorID = welcomeActor;
		const submissionSequence = ++onboardingSubmissionSequence;
		const isCurrentSubmission = () =>
			active &&
			submissionSequence === onboardingSubmissionSequence &&
			get(auth).user?.id === actorID;
		const isSameActor = () => get(auth).user?.id === actorID;
		try {
			if (!purchaseChoiceRequired) {
				const { data, error, response } = await createWorkspace(actorID, name);
				if (error || !data?.id) {
					throw apiProblem({ error, response });
				}
				if (!isSameActor()) return;
				await invalidateWorkspaceInventory();
				const projection = auth.captureUserProjection(actorID);
				if (!projection) return;
				const bootstrap = await workspaceCtx.loadWorkspaces(data.id, {
					selectionIsCurrent: isCurrentSubmission
				});
				if (!isSameActor() || !auth.projectBootstrap(bootstrap, projection)) return;
				if (!isCurrentSubmission()) return;
				if (workspaceCtx.currentWorkspace?.id !== data.id) return;
				await applyWorkspaceTimezone(isCurrentSubmission);
				if (!isCurrentSubmission()) return;
				await goto(resolveAppPath(websiteAddress(website) ? resumeTarget() : '/today'));
				return;
			}
			const checkout = await createWithCheckout(isCurrentSubmission);
			if (!checkout || !isSameActor()) return;
			const { choice, workspaceID, attemptID } = checkout;
			await Promise.all([invalidateWorkspaceInventory(), invalidateWelcomeAudit(workspaceID)]);
			const projection = auth.captureUserProjection(actorID);
			if (!projection) return;
			const bootstrap = await workspaceCtx.loadWorkspaces(workspaceID, {
				selectionIsCurrent: isCurrentSubmission
			});
			if (!isSameActor() || !auth.projectBootstrap(bootstrap, projection)) return;
			if (!isCurrentSubmission() || workspaceCtx.currentWorkspace?.id !== workspaceID) return;
			await applyWorkspaceTimezone(isCurrentSubmission);
			if (!isCurrentSubmission()) return;
			await goto(resolveAppPath(checkoutTarget(attemptID, choice)));
		} catch (caught) {
			if (isCurrentSubmission()) {
				submitError = toUserMessage(caught, m.onboarding_create_failed());
			}
		} finally {
			if (isCurrentSubmission()) isSubmitting = false;
		}
	}

	/** Touch keyboards would cover the form, so only a pointer device starts in the field. */
	function focusForTyping(field: HTMLElement) {
		if (window.matchMedia('(pointer: fine)').matches) field.focus({ preventScroll: true });
	}

	function browserTimezone() {
		try {
			return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
		} catch {
			return 'UTC';
		}
	}
</script>

<svelte:head>
	<title>{appBranding.title(m.onboarding_title())}</title>
</svelte:head>

<StandaloneShell
	title={managedAccount ? m.common_workspace_access() : m.onboarding_selfhost_heading()}
	loading={pageLoading}
	loadingLabel={m.common_loading()}
>
	<div class="space-y-5">
		{#if configurationBackgroundError}
			<InlineNotice tone="warning" message={configurationBackgroundError}>
				{#snippet actions()}
					<Button
						variant="outline"
						size="sm"
						disabled={isSubmitting}
						onclick={() => void loadWelcome()}
					>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{/if}
		{#if loadError}
			<div data-testid="onboarding-load-error">
				<InlineNotice tone="error" message={loadError}>
					{#snippet actions()}
						<Button
							variant="outline"
							size="sm"
							disabled={isSubmitting}
							onclick={() => void loadWelcome()}
						>
							{m.common_retry()}
						</Button>
					{/snippet}
				</InlineNotice>
			</div>
		{:else if managedAccount}
			<p class="text-sm leading-6 wrap-anywhere text-muted-foreground">
				{m.onboarding_managed_waiting({
					organization: managedOrganizationName || m.onboarding_managed_organization()
				})}
				{m.onboarding_managed_help()}
			</p>
		{:else}
			<form class="space-y-6" aria-busy={isSubmitting} onsubmit={confirmWelcome} data-replay-words>
				<FormField
					id="workspace-name"
					label={m.common_workspace_name()}
					error={nameError}
					touched={Boolean(workspaceName)}
					required
				>
					{#snippet children({ id, describedBy, invalid })}
						<Input
							{id}
							aria-describedby={describedBy}
							aria-invalid={invalid}
							bind:value={workspaceName}
							disabled={isSubmitting}
							required
							placeholder={m.onboarding_workspace_placeholder()}
							autocomplete="organization"
							{@attach focusForTyping}
						/>
					{/snippet}
				</FormField>

				<FormField
					id="website"
					label={m.website_start_field()}
					description={m.website_start_field_hint()}
					error={websiteError}
					touched={websiteLeft}
				>
					{#snippet children({ id, describedBy, invalid })}
						<Input
							{id}
							aria-describedby={describedBy}
							aria-invalid={invalid}
							bind:value={website}
							disabled={isSubmitting}
							onblur={() => (websiteLeft = true)}
							inputmode="url"
							autocomplete="url"
							autocapitalize="none"
							spellcheck={false}
							dir="ltr"
							maxlength={2000}
							placeholder={m.website_start_placeholder()}
						/>
					{/snippet}
				</FormField>

				{#if submitError}<InlineNotice tone="error" message={submitError} />{/if}
				<Button
					multiline
					class="w-full"
					size="lg"
					type="submit"
					disabled={isSubmitting || Boolean(nameError)}
				>
					{#if isSubmitting}
						<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
					{/if}
					{isSubmitting
						? m.onboarding_selfhost_confirming()
						: purchaseChoiceRequired
							? m.compose_ai_continue()
							: m.common_create_workspace()}
				</Button>
				<p class="text-center text-xs leading-5 text-balance wrap-anywhere text-muted-foreground">
					{m.onboarding_timezone_note({ timezone: timezone.replaceAll('_', ' ') })}
				</p>
			</form>
		{/if}
		<FounderNote />
	</div>
</StandaloneShell>
