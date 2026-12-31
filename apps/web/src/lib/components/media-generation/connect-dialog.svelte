<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { mediaGenerationProvider, type MediaGenerationConnection } from '@openpost/query-catalog';
	import AppSelect from '#lib/components/app-select.svelte';
	import FormField from '#lib/components/form-field.svelte';
	import { isAbortError, toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { changeMediaGenerationKey } from '#lib/query/media-generation.ts';
	import { showToast } from '#lib/toast.ts';

	let {
		open = $bindable(false),
		workspaceId,
		connection
	}: { open?: boolean; workspaceId: string; connection: MediaGenerationConnection } = $props();
	let chosen = $state('');
	const provider = $derived(
		connection.providers.find((item) => item.id === chosen) ?? mediaGenerationProvider(connection)
	);
	let key = $state('');
	let error = $state('');
	let saving = $state(false);
	let field = $state<HTMLInputElement | null>(null);

	$effect(() => {
		if (open) return;
		key = '';
		error = '';
		chosen = '';
	});

	async function save() {
		if (saving || !provider) return;
		if (!key.trim()) {
			error = m.common_this_field_is_required();
			field?.focus();
			return;
		}
		saving = true;
		error = '';
		try {
			await changeMediaGenerationKey(workspaceId, { provider: provider.id, key: key.trim() });
			open = false;
			showToast(m.generation_key_added(), 'success');
		} catch (cause) {
			if (!isAbortError(cause)) error = toUserMessage(cause, m.generation_key_failed());
		} finally {
			saving = false;
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content mobileLayout="sheet" class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>{m.generation_connect_title()}</Dialog.Title>
			<Dialog.Description
				>{m.generation_connect_body({ provider: provider?.name ?? '' })}</Dialog.Description
			>
		</Dialog.Header>
		<form
			class="space-y-4"
			autocomplete="off"
			data-feedback-redact
			onsubmit={(event) => {
				event.preventDefault();
				void save();
			}}
		>
			{#if connection.providers.length > 1}
				<FormField id="media-generation-provider" label={m.common_provider()}>
					{#snippet children({ id })}
						<AppSelect
							{id}
							value={provider?.id ?? ''}
							ariaLabel={m.common_provider()}
							disabled={saving}
							options={connection.providers.map((item) => ({ value: item.id, label: item.name }))}
							onValueChange={(value) => {
								chosen = value;
								error = '';
							}}
						/>
					{/snippet}
				</FormField>
			{/if}
			<FormField
				id="media-generation-key"
				label={m.generation_key_label({ provider: provider?.name ?? '' })}
				{error}
				touched={Boolean(error)}
			>
				{#snippet children({ id, describedBy, invalid })}
					<Input
						{id}
						aria-describedby={describedBy}
						aria-invalid={invalid}
						type="password"
						autocomplete="off"
						autocapitalize="none"
						spellcheck="false"
						disabled={saving}
						bind:ref={field}
						bind:value={key}
						oninput={() => (error = '')}
					/>
				{/snippet}
			</FormField>
			<Dialog.Footer>
				<Button
					variant="link"
					class="px-0 sm:me-auto"
					href={provider?.keys_url}
					target="_blank"
					rel="noopener noreferrer">{m.generation_get_key()}</Button
				>
				<Button type="submit" disabled={saving}>{m.common_save()}</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
