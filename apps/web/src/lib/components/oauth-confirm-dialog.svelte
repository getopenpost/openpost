<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import type { ProviderInfo } from '#lib/api/client.ts';
	import { providerHasNativeConnection, providerReadiness } from './account-presentation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import ConnectStage from './connect-stage.svelte';
	import PlatformIcon from './platform-icon.svelte';
	import ZernioMark from './zernio-mark.svelte';

	interface Props {
		open?: boolean;
		provider: ProviderInfo | null;
		title: string;
		description?: string | null;
		onConfirm: (connectionMode?: 'oauth' | 'instagram_login') => void;
		onZernio: (method?: 'facebook_login') => void;
		onRetry: () => void;
		canConfigure: boolean;
	}

	let {
		open = $bindable(false),
		provider,
		title,
		description,
		onConfirm,
		onZernio,
		onRetry,
		canConfigure
	}: Props = $props();
	let instagram = $derived(provider?.platform === 'instagram');
	/** The reader is on a way to continue, so the drawing shows the line it would draw. */
	let reaching = $state(false);
	const reach = {
		onpointerover: (event: PointerEvent) => track(event.target),
		// Opening the dialog focuses a button too. Only a keyboard visit counts as reaching for it.
		onfocusin: (event: FocusEvent) =>
			event.target instanceof Element &&
			event.target.matches(':focus-visible') &&
			track(event.target),
		onpointerleave: () => (reaching = false)
	};
	function track(target: EventTarget | null) {
		reaching =
			target instanceof Element && target.closest('[data-connect]:not([disabled])') !== null;
	}
	const managed = $derived(provider?.zernio_managed);
	const zernio = $derived(provider?.zernio_available && !managed);
	const native = $derived(provider && providerHasNativeConnection(provider));
	let instagramModes = $derived(provider?.configured_connection_modes ?? ['oauth']);
</script>

<Dialog.Root bind:open>
	<Dialog.Content mobileLayout={instagram ? 'sheet' : 'center'} class="sm:max-w-md" {...reach}>
		{#if provider}<ConnectStage platform={provider.platform} progress={reaching ? 1 : 0} />{/if}
		<Dialog.Header>
			<Dialog.Title>
				{m.accounts_oauth_confirm_title({
					platform: provider ? title : m.accounts_callback_social_account()
				})}
			</Dialog.Title>
			<Dialog.Description>
				{#if instagram && (native || managed)}
					{m.accounts_instagram_professional_required()}
				{:else if instagram}
					{m.accounts_instagram_choose_method()}
				{:else if zernio && native}
					{m.accounts_choose_connection_method()}
				{:else if zernio}
					{m.accounts_zernio_connect_description({ platform: title })}
				{:else}
					{m.accounts_oauth_review_access({ platform: title })}
				{/if}
			</Dialog.Description>
		</Dialog.Header>
		{#if instagram || zernio}
			<div class="grid min-w-0 gap-2">
				{#if (native || managed) && instagram}
					{#each ['instagram_login', 'oauth'] as const as mode (mode)}
						{@const direct = mode === 'instagram_login'}
						{@const available = managed || instagramModes.includes(mode)}
						<Button
							data-connect
							multiline
							variant={direct ? 'default' : 'outline'}
							class="min-h-11 w-full items-start gap-3 px-3 py-2.5 text-start"
							disabled={!available}
							onclick={() =>
								managed ? onZernio(direct ? undefined : 'facebook_login') : onConfirm(mode)}
						>
							<PlatformIcon platform={direct ? 'instagram' : 'facebook'} class="mt-0.5 size-4" />
							<span class="min-w-0 flex-1 space-y-0.5">
								<span class="block font-medium">
									{direct ? m.accounts_instagram_direct() : m.accounts_instagram_facebook()}
								</span>
								<span class="block text-xs font-normal">
									{direct
										? m.accounts_instagram_direct_description()
										: m.accounts_instagram_facebook_description()}
								</span>
								{#if !available}
									<span class="block text-xs">{m.accounts_instagram_method_unavailable()}</span>
								{/if}
							</span>
						</Button>
					{/each}
				{:else if native && provider}
					<Button
						data-connect
						multiline
						class="min-h-11 w-full gap-3 px-3"
						onclick={() => onConfirm()}
					>
						<PlatformIcon platform={provider.platform} class="size-4" />
						{m.accounts_oauth_continue({ platform: title })}
					</Button>
				{/if}
				{#if zernio}
					<Button
						data-connect
						multiline
						variant={native ? 'outline' : 'default'}
						class={instagram
							? 'min-h-11 w-full items-start gap-3 px-3 py-2.5 text-start'
							: 'min-h-11 w-full gap-3 px-3'}
						onclick={() => onZernio()}
					>
						<span class={instagram ? 'mt-0.5' : ''}><ZernioMark /></span>
						<span class="min-w-0 space-y-0.5" class:flex-1={instagram}>
							<span class="block font-medium">{m.accounts_zernio_connect_continue()}</span>
							{#if instagram}
								<span class="block text-xs font-normal">
									{m.accounts_zernio_connect_description({ platform: title })}
								</span>
							{/if}
						</span>
					</Button>
					{#if instagram}
						<Button
							data-connect
							variant="ghost"
							size="sm"
							multiline
							class="min-h-10 w-full gap-2"
							onclick={() => onZernio('facebook_login')}
						>
							<PlatformIcon platform="facebook" class="size-4" />
							{m.accounts_zernio_connect_facebook()}
						</Button>
					{/if}
				{/if}
				{#if !native && zernio && provider && provider.auth_mode !== 'zernio' && providerReadiness(provider).action === 'retry'}
					<Button variant="outline" onclick={onRetry}
						>{m.accounts_provider_retry_readiness()}</Button
					>
				{:else if !native && instagram && zernio && canConfigure}
					<Button
						variant="outline"
						href={resolveAppPath('/settings?tab=configuration&section=provider-apps')}
					>
						{m.accounts_instagram_native_setup()}
					</Button>
				{/if}
			</div>
		{:else if provider && description}
			<p class="text-sm wrap-anywhere">{description}</p>
		{/if}
		<Dialog.Footer>
			<Dialog.Close>
				{#snippet child({ props })}
					<Button {...props} variant="ghost">{m.common_cancel()}</Button>
				{/snippet}
			</Dialog.Close>
			{#if !instagram && !zernio}
				<Button
					data-connect
					variant="focal"
					multiline
					class="min-h-11 py-2 md:min-h-[var(--theme-control-height)]"
					onclick={() => onConfirm()}
				>
					{#if provider}<PlatformIcon platform={provider.platform} class="size-4" />{/if}
					{m.accounts_oauth_continue({
						platform: provider ? title : m.accounts_callback_social_account()
					})}
				</Button>
			{/if}
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
