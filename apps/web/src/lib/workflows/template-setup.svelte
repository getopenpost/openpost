<script lang="ts">
	import { untrack } from 'svelte';
	import type { SocialAccount } from '@openpost/query-catalog';
	import { destinationAccountLabel } from '#lib/components/account-presentation.ts';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { getPlatformName } from '#lib/utils.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { Definition } from './api';
	import GraphPreview from './graph-preview.svelte';
	import { stepLocations } from './operations';
	import { workflowSentence } from './sentence';

	let {
		template,
		accounts,
		busy,
		oncreate,
		onclose
	}: {
		template: { id: string; name: string; definition: Definition };
		accounts: SocialAccount[];
		busy: boolean;
		oncreate: (name: string, definition: Definition) => void;
		onclose: () => void;
	} = $props();
	const uid = $props.id();
	// Only what a template cannot guess is asked for; everything else stays editable on the canvas.
	const steps = untrack(() => [...stepLocations(template.definition.steps)].map((x) => x.step));
	const has = (kind: string) => steps.some((step) => step.kind === kind);
	const sourceKind = untrack(() => template.definition.source.kind);
	const asks = {
		repository: sourceKind === 'github_release',
		feed: sourceKind === 'rss' || has('read_feed'),
		api: has('http_request'),
		prompt: steps.some((step) => step.kind === 'ai_text' && !step.inputs?.instructions?.literal),
		reply: has('reply'),
		accounts: has('create_draft')
	};
	let address = $state(''),
		words = $state(''),
		chosen = $state<string[]>(
			untrack(() => (accounts.length === 1 ? accounts.map((account) => account.id) : []))
		);
	const definition = $derived.by(() => {
		// SAFETY: a snapshot is a plain copy of the same definition; only the proxies are gone.
		const next = structuredClone($state.snapshot(template.definition)) as Definition;
		const value = address.trim();
		if (sourceKind === 'rss') next.source.url = value;
		if (asks.repository)
			// People paste the page they are looking at; the trigger wants owner/repository.
			next.source.repository = value
				.replace(/^https?:\/\/(www\.)?github\.com\//i, '')
				.replace(/(\.git)?\/?$/, '');
		for (const { step } of stepLocations(next.steps)) {
			step.inputs ??= {};
			if (step.kind === 'read_feed' || step.kind === 'http_request')
				step.inputs.url = { literal: value };
			if (step.kind === 'create_draft') step.inputs.account_ids = { literal: [...chosen] };
			if (step.kind === 'ai_text' && asks.prompt) step.inputs.instructions = { literal: words };
			if (step.kind === 'reply') step.inputs.text = { literal: words };
		}
		return next;
	});
	const usable = $derived(accounts.filter((account) => account.is_active));
	/** The network says enough until two accounts share it. */
	function chipLabel(account: SocialAccount): string {
		return usable.filter((other) => other.platform === account.platform).length > 1
			? destinationAccountLabel(account)
			: getPlatformName(account.platform);
	}
</script>

<Dialog.Root
	open
	onOpenChange={(open) => {
		if (!open) onclose();
	}}
>
	<Dialog.Content class="sm:max-w-md">
		<form
			class="grid min-w-0 gap-5"
			onsubmit={(event) => {
				event.preventDefault();
				if (!busy) oncreate(template.name, definition);
			}}
		>
			<Dialog.Header>
				<Dialog.Title>{template.name}</Dialog.Title>
				<Dialog.Description class="min-h-12 leading-6 break-words"
					>{workflowSentence(definition, accounts)}</Dialog.Description
				>
			</Dialog.Header>
			<GraphPreview {definition} compact />
			{#if asks.repository || asks.feed || asks.api}<div class="space-y-2">
					<Label for={`${uid}-address`}
						>{asks.repository
							? m.workflows_repository()
							: asks.feed
								? m.workflows_feed_url()
								: m.workflows_url()}</Label
					>
					<Input
						id={`${uid}-address`}
						bind:value={address}
						dir="ltr"
						autocomplete="off"
						autocapitalize="off"
						spellcheck={false}
						placeholder={asks.repository ? 'owner/repository' : 'https://'}
					/>
				</div>{/if}
			{#if asks.prompt || asks.reply}<div class="space-y-2">
					<Label for={`${uid}-words`}
						>{asks.prompt ? m.workflows_setup_prompt() : m.workflows_reply()}</Label
					>
					<Textarea id={`${uid}-words`} bind:value={words} rows={3} />
				</div>{/if}
			{#if asks.accounts}<fieldset class="min-w-0">
					<legend class="mb-2 text-sm font-medium">{m.workflows_setup_accounts()}</legend>
					<div class="flex max-h-40 flex-wrap gap-2 overflow-y-auto p-0.5">
						{#each usable as account (account.id)}
							{@const selected = chosen.includes(account.id)}
							<button
								type="button"
								aria-pressed={selected}
								title={destinationAccountLabel(account)}
								class="flex min-h-9 max-w-full items-center gap-2 rounded-full border py-1 ps-1 pe-3 text-sm transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring aria-pressed:border-ring aria-pressed:bg-accent aria-pressed:font-medium [@media(pointer:coarse)]:min-h-11"
								onclick={() =>
									(chosen = selected
										? chosen.filter((id) => id !== account.id)
										: [...chosen, account.id])}
							>
								<SocialAccountAvatar
									name={account.account_username ?? account.platform}
									platform={account.platform}
									avatarUrl={account.account_avatar_url ?? ''}
									size="sm"
								/>
								<span class="truncate">{chipLabel(account)}</span>
							</button>
						{:else}<p class="text-sm text-muted-foreground">{m.workflows_no_accounts()}</p>{/each}
					</div>
				</fieldset>{/if}
			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={onclose}>{m.common_cancel()}</Button>
				<Button type="submit" disabled={busy}>{m.workflows_setup_create()}</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
