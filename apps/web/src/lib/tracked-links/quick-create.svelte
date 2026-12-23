<!-- Paste an address, press Enter. Everything else about a link can come later. -->
<script lang="ts">
	import { Input } from '@openpost/ui/components/input';
	import { shakeInvalid } from '@openpost/ui/motion';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import AsyncActionButton from '#lib/components/async-action-button.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { runScopedMutation } from '#lib/query/run-mutation.ts';
	import {
		createLinks,
		type TrackedLink,
		type TrackedLinkLibrary
	} from '#lib/query/tracked-links.ts';
	import { linksRemaining } from './format.ts';
	import { parseDestination } from './utm.ts';

	interface Props {
		workspaceId: string;
		library: TrackedLinkLibrary;
		/** What was typed, so the full editor can take over from here. */
		value?: string;
		oncreated: (link: TrackedLink) => void;
	}

	let { workspaceId, library, value = $bindable(''), oncreated }: Props = $props();

	const uid = $props.id();
	let form: HTMLFormElement;
	let saving = $state(false);
	let error = $state('');
	let request = { id: '', destination: '' };
	const full = $derived(linksRemaining(library) === 0);
	const message = $derived(full ? m.links_limit_reached() : error);

	async function create() {
		if (saving || full) return;
		const destination = parseDestination(value)?.href;
		if (!destination) {
			error = m.links_destination_invalid();
			shakeInvalid(form);
			form.querySelector('input')?.focus();
			return;
		}
		// The same address again after a lost answer is a retry, not a second link.
		if (request.destination !== destination) request = { id: crypto.randomUUID(), destination };
		// The first link swaps the empty page for the list, and this form with it, before the answer is
		// handled here. Only another workspace makes the answer stale.
		const startedIn = workspaceId;
		await runScopedMutation({
			context: m.links_create_failed(),
			isCurrent: () => workspaceId === startedIn,
			setBusy: (busy) => (saving = busy),
			setError: (next) => (error = next),
			run: async () => {
				const [created] = await createLinks(workspaceId, [{ destination }], request.id);
				if (!created) throw new Error(m.links_create_failed());
				return created;
			},
			onSuccess: (created) => {
				request = { id: '', destination: '' };
				value = '';
				oncreated(created);
			}
		});
	}
</script>

<form
	bind:this={form}
	class="min-w-0"
	novalidate
	data-testid="quick-link"
	onsubmit={(event) => {
		event.preventDefault();
		void create();
	}}
>
	<div class="relative min-w-0">
		<ThemeIcon
			role="link"
			class="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
		/>
		<Input
			type="url"
			inputmode="url"
			enterkeyhint="go"
			autocomplete="off"
			autocapitalize="off"
			spellcheck="false"
			bind:value
			class={['h-11 ps-9', value.trim() && 'pe-32']}
			placeholder={m.links_quick()}
			aria-label={m.links_quick()}
			aria-invalid={Boolean(error)}
			aria-describedby={message ? `${uid}-message` : undefined}
			disabled={full}
			oninput={() => (error = '')}
		/>
		{#if value.trim()}
			<div class="absolute end-1.5 top-1/2 -translate-y-1/2">
				<AsyncActionButton
					type="submit"
					variant="outline"
					size="sm"
					class="[@media(pointer:coarse)]:h-9"
					label={m.links_create()}
					state={saving ? 'pending' : 'idle'}
					announce={false}
				/>
			</div>
		{/if}
	</div>
	{#if message}
		<p
			id={`${uid}-message`}
			class={['mt-1.5 text-start text-xs', full ? 'text-muted-foreground' : 'text-destructive']}
			role={full ? undefined : 'alert'}
		>
			{message}
		</p>
	{/if}
</form>
