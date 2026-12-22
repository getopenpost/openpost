<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import PasswordField from '#lib/components/password-field.svelte';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import ConnectStage from '#lib/components/connect-stage.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { m } from '#lib/paraglide/messages.js';

	interface FediverseChannel {
		id: string;
		display_name?: string | null;
	}

	interface Props {
		open?: boolean;
		provider: 'peertube' | 'lemmy' | 'piefed';
		instance?: string;
		username?: string;
		password?: string;
		channel?: string;
		loading: boolean;
		error: string;
		channels: FediverseChannel[];
		connectionID: string;
		onSubmit: () => void;
		onChannel: (channelID: string) => void;
		onErrorDismiss: () => void;
	}

	let {
		open = $bindable(false),
		provider,
		instance = $bindable(''),
		username = $bindable(''),
		password = $bindable(''),
		channel = $bindable(''),
		loading,
		error,
		channels,
		connectionID,
		onSubmit,
		onChannel,
		onErrorDismiss
	}: Props = $props();

	const isPeertube = $derived(provider === 'peertube');
	const title = $derived(
		isPeertube
			? m.accounts_connect_peertube()
			: provider === 'lemmy'
				? m.accounts_connect_lemmy()
				: m.accounts_connect_piefed()
	);
	const description = $derived(
		isPeertube
			? m.accounts_provider_peertube()
			: provider === 'lemmy'
				? m.accounts_provider_lemmy()
				: m.accounts_provider_piefed()
	);
	const required = $derived([instance, username, password]);
	const progress = $derived(required.filter((value) => value.trim()).length / required.length);
	const choosingChannel = $derived(Boolean(connectionID && channels.length));
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-md">
		<ConnectStage
			platform={provider}
			progress={choosingChannel ? 1 : progress}
			busy={loading}
			broken={Boolean(error)}
		/>
		<Dialog.Header>
			<Dialog.Title class="pe-9">{title}</Dialog.Title>
			<Dialog.Description>
				{choosingChannel ? m.accounts_fediverse_channel_description() : description}
			</Dialog.Description>
		</Dialog.Header>
		{#if choosingChannel}
			<div class="min-w-0 space-y-4">
				<div class="space-y-2" role="group" aria-label={m.accounts_fediverse_select_channel()}>
					{#each channels as item (item.id)}
						<Button
							multiline
							variant="outline"
							class="min-h-11 w-full justify-start py-2 text-start wrap-anywhere sm:min-h-9"
							disabled={loading}
							onclick={() => onChannel(item.id)}
						>
							{item.display_name || item.id}
						</Button>
					{/each}
				</div>
				{#if error}
					<InlineNotice
						tone="error"
						message={error}
						dismissLabel={m.common_dismiss()}
						onDismiss={() => onErrorDismiss()}
					/>
				{/if}
			</div>
		{:else}
			<form
				data-feedback-redact
				class="min-w-0 space-y-4"
				onsubmit={(e) => {
					e.preventDefault();
					if (!loading) onSubmit();
				}}
			>
				<div class="space-y-2">
					<Label for="fediverse-instance">{m.common_instance_url()}</Label>
					<Input
						type="text"
						id="fediverse-instance"
						bind:value={instance}
						class="max-sm:min-h-11"
						placeholder={`https://${provider}.example`}
						inputmode="url"
						autocorrect="off"
						autocomplete="url"
						autocapitalize="none"
						spellcheck="false"
						required
					/>
				</div>
				<div class="space-y-2">
					<Label for="fediverse-username">{m.common_username()}</Label>
					<Input
						type="text"
						id="fediverse-username"
						class="max-sm:min-h-11"
						autocorrect="off"
						bind:value={username}
						autocomplete="username"
						autocapitalize="none"
						spellcheck="false"
						required
					/>
				</div>
				<PasswordField
					label={m.common_password()}
					id="fediverse-password"
					bind:value={password}
					autocomplete="current-password"
					required
				/>
				{#if isPeertube}
					<div class="space-y-2">
						<Label for="fediverse-channel">{m.accounts_fediverse_channel()}</Label>
						<Input
							type="text"
							id="fediverse-channel"
							class="max-sm:min-h-11"
							placeholder={m.common_optional()}
							autocorrect="off"
							bind:value={channel}
							autocapitalize="none"
							spellcheck="false"
						/>
					</div>
				{/if}
				{#if error}
					<InlineNotice
						tone="error"
						message={error}
						dismissLabel={m.common_dismiss()}
						onDismiss={() => onErrorDismiss()}
					/>
				{/if}
				<Dialog.Footer class="flex-row flex-wrap justify-end">
					<Dialog.Close>
						{#snippet child({ props })}
							<Button {...props} variant="ghost" type="button">{m.common_cancel()}</Button>
						{/snippet}
					</Dialog.Close>
					<Button type="submit" disabled={loading}>
						{loading ? m.common_connecting() : m.common_connect()}
					</Button>
				</Dialog.Footer>
			</form>
		{/if}
	</Dialog.Content>
</Dialog.Root>
