<script lang="ts">
	import { navigateTo } from '#lib/leave-app.ts';
	import { Button } from '@openpost/ui/components/button';
	import type { OIDCProvider } from '#lib/api/client.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import type { PurchaseSelection } from '#lib/purchase-choice.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { telemetryDistinctID } from '@openpost/telemetry';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';

	let {
		providers,
		returnPath,
		disabled = false,
		signup = false,
		purchaseChoice,
		onstart,
		onerror
	}: {
		providers: OIDCProvider[];
		returnPath: string;
		disabled?: boolean;
		signup?: boolean;
		purchaseChoice?: PurchaseSelection | null;
		onstart?: () => void;
		onerror?: (message: string) => void;
	} = $props();

	let loadingProviderID = $state('');

	function startURL(provider: OIDCProvider) {
		const query = new URLSearchParams({ return_path: returnPath });
		if (signup) {
			query.set('signup', 'true');
			query.set('plan_id', purchaseChoice?.plan_id ?? '');
			query.set('billing_period', purchaseChoice?.billing_period ?? '');
			query.set('purchase_choice_token', purchaseChoice?.token ?? '');
			query.set('telemetry_id', telemetryDistinctID());
		}
		return `/api/v1/auth/oidc/${encodeURIComponent(provider.id)}/start?${query}`;
	}

	function start(provider: OIDCProvider) {
		if (disabled || loadingProviderID) return;
		loadingProviderID = provider.id;
		try {
			onstart?.();
			navigateTo(startURL(provider));
		} catch (cause) {
			loadingProviderID = '';
			onerror?.(toUserMessage(cause, m.auth_sso_start_failed()));
		}
	}
</script>

<div class="min-w-0 space-y-3">
	{#each providers as provider (provider.id)}
		<Button
			type="button"
			variant="outline"
			multiline
			class="w-full gap-2"
			disabled={disabled || Boolean(loadingProviderID)}
			onclick={() => start(provider)}
		>
			{#if loadingProviderID === provider.id}
				<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
			{:else if provider.id === 'google'}
				<svg class="size-4" viewBox="0 0 18 18" aria-hidden="true">
					<path
						fill="#4285F4"
						d="M17.64 9.205c0-.638-.057-1.252-.164-1.841H9v3.482h4.844a4.14 4.14 0 0 1-1.797 2.715v2.258h2.909c1.702-1.567 2.684-3.874 2.684-6.614Z"
					/>
					<path
						fill="#34A853"
						d="M9 18c2.43 0 4.468-.806 5.956-2.181l-2.91-2.258c-.805.54-1.835.859-3.046.859-2.344 0-4.328-1.585-5.037-3.714H.956v2.332A9 9 0 0 0 9 18Z"
					/>
					<path
						fill="#FBBC05"
						d="M3.963 10.706A5.42 5.42 0 0 1 3.681 9c0-.592.102-1.168.282-1.706V4.962H.956A9 9 0 0 0 0 9c0 1.452.347 2.827.956 4.038l3.007-2.332Z"
					/>
					<path
						fill="#EA4335"
						d="M9 3.58c1.321 0 2.507.454 3.44 1.346l2.581-2.582C13.464.892 11.426 0 9 0A9 9 0 0 0 .956 4.962l3.007 2.332C4.672 5.165 6.656 3.58 9 3.58Z"
					/>
				</svg>
			{:else}
				<ThemeIcon role="organization" class="size-4" aria-hidden="true" />
			{/if}
			<span class="min-w-0 wrap-anywhere">
				{m.auth_sso_continue_with({ provider: provider.name })}
			</span>
		</Button>
	{/each}
</div>
