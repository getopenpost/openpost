<script lang="ts" module>
	import type { HTMLInputAttributes } from 'svelte/elements';

	/** One credential the provider needs. `value` is a getter and setter over the owner's state. */
	export interface CredentialField {
		id: string;
		label: string;
		value: string;
		kind?: 'text' | 'password' | 'textarea';
		placeholder?: string;
		autocomplete?: HTMLInputAttributes['autocomplete'];
		help?: string;
	}
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Textarea } from '#lib/components/ui/textarea/index.ts';
	import FormField from '#lib/components/form-field.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * The connect dialog for providers that take typed credentials (Bluesky,
	 * dev/null, Discord webhooks, Mastodon and Pixelfed servers). Every field is
	 * required and checked under the field before the owner's submit runs.
	 */
	interface Props {
		open?: boolean;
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

	let touched = $state(false);
	$effect(() => {
		if (!open) touched = false;
	});

	function missing(field: CredentialField) {
		return field.value.trim() ? '' : m.accounts_field_required();
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class={wide ? 'sm:max-w-lg' : 'sm:max-w-md'}>
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
			{#if description}<Dialog.Description>{description}</Dialog.Description>{/if}
		</Dialog.Header>
		<form
			data-feedback-redact
			class="space-y-4"
			novalidate
			onsubmit={(event) => {
				event.preventDefault();
				touched = true;
				if (fields.some((field) => missing(field))) return;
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
								aria-describedby={describedBy}
								aria-invalid={invalid}
								bind:value={field.value}
								placeholder={field.placeholder}
								rows={6}
								spellcheck={false}
								autocomplete="off"
							/>
						{:else}
							<Input
								{id}
								type={field.kind === 'password' ? 'password' : 'text'}
								aria-describedby={describedBy}
								aria-invalid={invalid}
								bind:value={field.value}
								placeholder={field.placeholder}
								autocomplete={field.autocomplete ?? 'off'}
								autocapitalize="none"
								spellcheck="false"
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
			<Dialog.Footer>
				<Dialog.Close>
					{#snippet child({ props })}
						<Button {...props} variant="outline" type="button">{m.common_cancel()}</Button>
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
