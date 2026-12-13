<script lang="ts">
	import AsyncActionButton from '#lib/components/async-action-button.svelte';
	import CopyButton from '#lib/components/copy-button.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import FormField from '#lib/components/form-field.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ObjectMenuEntries, {
		type ObjectMenuEntry
	} from '#lib/components/object-menu-entries.svelte';
	import OverflowMenu from '#lib/components/overflow-menu.svelte';
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Input } from '@openpost/ui/components/input';
	import { m } from '#lib/paraglide/messages.js';
	import { runScopedMutation } from '#lib/query/run-mutation.ts';
	import { showToast } from '#lib/toast.ts';
	import {
		manageDomain,
		type LinkDomain,
		type LinkDomainAction,
		type TrackedLinkLibrary
	} from './client.ts';

	interface Props {
		open?: boolean;
		workspaceId: string;
		library: TrackedLinkLibrary;
	}

	let { open = $bindable(false), workspaceId, library }: Props = $props();

	let hostname = $state('');
	let touched = $state(false);
	let busy = $state('');
	let error = $state('');
	let disabling = $state<LinkDomain>();
	let confirmOpen = $state(false);

	const normalized = $derived(hostname.trim().toLowerCase().replace(/\.$/, ''));
	const hostnameError = $derived(
		/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z][a-z0-9-]*[a-z0-9]$/.test(
			normalized
		)
			? ''
			: m.links_domain_invalid()
	);
	// The managed host can be active without a row of its own.
	const domains = $derived<LinkDomain[]>(
		library.default_domain &&
			!library.domains.some((domain) => domain.hostname === library.default_domain)
			? [
					...library.domains,
					{
						id: library.default_domain,
						hostname: library.default_domain,
						status: 'active',
						shared: true
					}
				]
			: library.domains
	);

	async function manage(action: LinkDomainAction, host: string) {
		const result = await runScopedMutation({
			context: m.links_domain_failed(),
			isCurrent: () => open,
			setBusy: (value) => (busy = value ? `${action}:${host}` : ''),
			setError: (message) => (error = message),
			run: () => manageDomain(workspaceId, action, host),
			onSuccess: (domain) => {
				if (action === 'verify')
					showToast(
						domain.status === 'active' ? m.links_domain_connected() : m.links_domain_waiting(),
						domain.status === 'active' ? 'success' : 'info'
					);
			}
		});
		return result;
	}

	async function add() {
		touched = true;
		if (busy || hostnameError) return;
		const result = await manage('add', normalized);
		if (!result.ok) return;
		hostname = '';
		touched = false;
	}

	function entries(domain: LinkDomain): ObjectMenuEntry[] {
		const list: ObjectMenuEntry[] = [];
		if (domain.status === 'active' && domain.hostname !== library.default_domain)
			list.push({
				kind: 'item',
				id: 'default',
				label: m.links_domain_make_default(),
				icon: 'check',
				run: () => void manage('default', domain.hostname)
			});
		if (domain.status === 'disabled' && !domain.shared)
			list.push({
				kind: 'item',
				id: 'verify',
				label: m.video_editor_gate_reconnect_cta(),
				icon: 'refresh',
				run: () => void manage('verify', domain.hostname)
			});
		if (domain.status !== 'disabled' && !domain.shared)
			list.push({
				kind: 'item',
				id: 'disable',
				label: m.common_disable(),
				icon: 'unlink',
				destructive: true,
				run: () => {
					disabling = domain;
					confirmOpen = true;
				}
			});
		return list;
	}
</script>

{#snippet record(type: string, name: string, value: string)}
	<div class="grid gap-2 py-3 text-sm sm:grid-cols-[4rem_minmax(0,1fr)]">
		<p class="font-medium">{type}</p>
		<dl class="space-y-2">
			{#each [{ label: m.settings_sso_dns_name(), text: name }, { label: m.common_value(), text: value }] as item (item.label)}
				<div class="flex items-center justify-between gap-2">
					<div class="min-w-0">
						<dt class="text-xs text-muted-foreground">{item.label}</dt>
						<dd class="break-all" dir="ltr">{item.text}</dd>
					</div>
					<CopyButton
						value={item.text}
						scopeKey={`${type}:${item.label}`}
						errorMessage={m.interaction_copy_failed()}
						variant="ghost"
						size="sm"
					/>
				</div>
			{/each}
		</dl>
	</div>
{/snippet}

<Dialog.Root bind:open>
	<Dialog.Content class="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>{m.links_domains()}</Dialog.Title>
			{#if !library.can_administer}
				<Dialog.Description>{m.links_domain_admin_only()}</Dialog.Description>
			{/if}
		</Dialog.Header>
		<div class="-mx-1 min-h-0 flex-1 space-y-4 overflow-y-auto px-1 pb-1">
			{#if error}<InlineNotice tone="error" message={error} />{/if}
			{#if domains.length}
				<ul class="divide-y border-y">
					{#each domains as domain (domain.id)}
						{@const menu = library.can_administer ? entries(domain) : []}
						<li class="py-3">
							<div class="flex min-h-9 items-center gap-2">
								<p class="min-w-0 flex-1 truncate text-sm font-medium" dir="ltr">
									{domain.hostname}
								</p>
								{#if domain.hostname === library.default_domain}
									<Badge>{m.social_set_default()}</Badge>
								{:else if domain.status === 'pending'}
									<Badge tone="warning">{m.settings_sso_unverified()}</Badge>
								{:else if domain.status === 'disabled'}
									<Badge>{m.settings_value_disabled()}</Badge>
								{/if}
								{#if menu.length}
									<OverflowMenu
										label={m.common_actions_for({ name: domain.hostname })}
										disabled={Boolean(busy)}
									>
										{#snippet items()}<ObjectMenuEntries kind="dropdown" entries={menu} />{/snippet}
									</OverflowMenu>
								{/if}
							</div>
							{#if domain.status === 'pending' && library.can_administer}
								<p class="mt-2 text-sm text-muted-foreground">{m.links_domain_records()}</p>
								<div class="divide-y">
									{#if library.cname}{@render record('CNAME', domain.hostname, library.cname)}{/if}
									{#if domain.challenge}
										{@render record('TXT', `_openpost.${domain.hostname}`, domain.challenge)}
									{/if}
								</div>
								<AsyncActionButton
									variant="outline"
									size="sm"
									state={busy === `verify:${domain.hostname}` ? 'pending' : 'idle'}
									disabled={Boolean(busy)}
									label={m.settings_sso_verify()}
									onclick={() => void manage('verify', domain.hostname)}
								/>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
			{#if library.can_administer}
				<form
					novalidate
					class="flex items-start gap-2"
					onsubmit={(event) => {
						event.preventDefault();
						void add();
					}}
				>
					<FormField
						id="link-domain-hostname"
						label={m.links_domain_subdomain()}
						error={hostnameError}
						{touched}
						class="min-w-0 flex-1"
					>
						{#snippet children({ id, describedBy, invalid })}
							<div class="flex gap-2">
								<Input
									{id}
									dir="ltr"
									autocomplete="off"
									autocapitalize="none"
									spellcheck={false}
									placeholder="go.example.com"
									bind:value={hostname}
									aria-describedby={describedBy}
									aria-invalid={invalid}
								/>
								<AsyncActionButton
									type="submit"
									variant="outline"
									state={busy.startsWith('add:') ? 'pending' : 'idle'}
									disabled={Boolean(busy)}
									label={m.settings_sso_add_domain()}
								/>
							</div>
						{/snippet}
					</FormField>
				</form>
			{/if}
		</div>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (open = false)}>{m.common_done()}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

{#if disabling}
	{@const target = disabling}
	<DestructiveConfirmDialog
		bind:open={confirmOpen}
		title={m.links_domain_disable_title({ domain: target.hostname })}
		description={m.links_domain_disable_body()}
		confirmLabel={m.common_disable()}
		onConfirm={async () => {
			const result = await manage('disable', target.hostname);
			return result.ok ? { ok: true } : { ok: false, message: result.message };
		}}
	/>
{/if}
