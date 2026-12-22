<script lang="ts" module>
	import type { HTMLInputAttributes } from 'svelte/elements';

	/** One credential the provider needs. `value` is a getter and setter over the owner's state. */
	export interface CredentialField {
		id: string;
		label: string;
		value: string;
		kind?: 'text' | 'password' | 'secret' | 'textarea';
		placeholder?: string;
		autocomplete?: HTMLInputAttributes['autocomplete'];
		help?: string;
	}
</script>

<script lang="ts">
	import { tick, type Snippet } from 'svelte';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Textarea } from '@openpost/ui/components/textarea';
	import PasswordField from '#lib/components/password-field.svelte';
	import FormField from '#lib/components/form-field.svelte';
	import ConnectStage from '#lib/components/connect-stage.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { shakeInvalid } from '@openpost/ui/motion';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * The connect dialog for providers that take typed credentials (Bluesky,
	 * dev/null, Discord webhooks, Mastodon and Pixelfed servers). Every field is
	 * required and checked under the field before the owner's submit runs.
	 */
	interface Props {
		open?: boolean;
		platform: string;
		title: string;
		description?: string;
		fields: CredentialField[];
		loading: boolean;
		error: string;
		loadingLabel?: string;
		wide?: boolean;
		/** Content above the fields, such as an alternative way to connect. */
		intro?: Snippet;
		/** Extra footer actions between Cancel and Connect. */
		actions?: Snippet;
		onSubmit: () => void;
		onErrorDismiss: () => void;
	}

	let {
		open = $bindable(false),
		platform,
		title,
		description,
		fields,
		loading,
		error,
		loadingLabel = m.common_connecting(),
		wide = false,
		intro,
		actions,
		onSubmit,
		onErrorDismiss
	}: Props = $props();

	const literalInput = { autocapitalize: 'none', autocorrect: 'off', spellcheck: false } as const;

	let touched = $state(false);
	$effect(() => {
		if (!open) touched = false;
	});

	const progress = $derived(
		fields.filter((field) => field.value.trim()).length / Math.max(1, fields.length)
	);

	function missing(field: CredentialField) {
		return field.value.trim() ? '' : m.accounts_field_required();
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		class={`max-sm:max-w-[calc(100vw-min(2rem,10vw))] max-sm:px-[min(1rem,5vw)] ${wide ? 'sm:max-w-lg' : 'sm:max-w-md'}`}
	>
		<ConnectStage {platform} {progress} busy={loading} broken={Boolean(error)} />
		<Dialog.Header class="wrap-anywhere">
			<Dialog.Title class="pe-9">{title}</Dialog.Title>
			{#if description}<Dialog.Description>{description}</Dialog.Description>{/if}
		</Dialog.Header>
		<form
			data-feedback-redact
			class="flex min-w-0 flex-col gap-3"
			novalidate
			onsubmit={async (event) => {
				event.preventDefault();
				if (loading) return;
				touched = true;
				const firstMissing = fields.find(missing);
				if (firstMissing) {
					const form = event.currentTarget;
					const control = form.elements.namedItem(firstMissing.id);
					await tick();
					shakeInvalid(form);
					if (control instanceof HTMLElement) control.focus();
					return;
				}
				onSubmit();
			}}
		>
			{@render intro?.()}
			{#each fields as field (field.id)}
				<FormField
					id={field.id}
					label={field.label}
					description={field.help}
					error={missing(field)}
					{touched}
				>
					{#snippet children({ id, describedBy, invalid })}
						{#if field.kind === 'textarea'}
							<Textarea
								{id}
								required
								{...literalInput}
								aria-describedby={describedBy}
								aria-invalid={invalid}
								bind:value={field.value}
								placeholder={field.placeholder}
								rows={6}
								autocomplete="off"
							/>
						{:else if field.kind === 'password'}
							<PasswordField
								{id}
								required
								{invalid}
								describedby={describedBy}
								bind:value={field.value}
								placeholder={field.placeholder}
								autocomplete={field.autocomplete ?? 'off'}
							/>
						{:else}
							<Input
								{id}
								required
								class="max-sm:min-h-11"
								inputmode={field.autocomplete === 'url' ? 'url' : undefined}
								{...literalInput}
								type={field.kind === 'secret' ? 'password' : 'text'}
								aria-describedby={describedBy}
								aria-invalid={invalid}
								bind:value={field.value}
								placeholder={field.placeholder}
								autocomplete={field.autocomplete ?? 'off'}
							/>
						{/if}
					{/snippet}
				</FormField>
			{/each}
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
				{@render actions?.()}
				<Button type="submit" disabled={loading}>
					{loading ? loadingLabel : m.common_connect()}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
