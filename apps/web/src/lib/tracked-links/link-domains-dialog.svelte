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
	} from '#lib/query/tracked-links.ts';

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
	let failedHost = $state('');
	let connectedHost = $state('');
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
	const usedDomains = $derived(
		library.domains.filter((domain) => !domain.shared && domain.status !== 'disabled').length
	);
	/** Why another domain cannot be connected, or nothing when it can. */
	const addBlocked = $derived(
		!library.cname
			? m.links_domain_unavailable()
			: library.domain_limit > 0 && usedDomains >= library.domain_limit
				? m.links_domain_limit_reached({ limit: library.domain_limit })
				: ''
	);
	/** A failure belongs beside its domain. One without a row belongs beside the form. */
	const formError = $derived(domains.some((domain) => domain.hostname === failedHost) ? '' : error);

	$effect(() => {
		if (!open) return;
		error = '';
		connectedHost = '';
	});

	async function manage(action: LinkDomainAction, host: string) {
		failedHost = host;
		const result = await runScopedMutation({
			context: m.links_domain_failed(),
			isCurrent: () => open,
			setBusy: (value) => (busy = value ? `${action}:${host}` : ''),
			setError: (message) => (error = message),
			run: () => manageDomain(workspaceId, action, host),
			onSuccess: (domain) => {
				if (action !== 'verify') return;
				const active = domain.status === 'active';
				if (active) connectedHost = domain.hostname;
				showToast(
					active ? m.links_domain_connected() : m.links_domain_waiting(),
					active ? 'success' : 'info'
				);
			}
		});
		return result;
	}

	async function add() {
		touched = true;
		if (busy || addBlocked || hostnameError) return;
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
				id: 'reconnect',
				label: m.video_editor_gate_reconnect_cta(),
				icon: 'refresh',
				disabled: Boolean(addBlocked),
				reason: addBlocked || undefined,
				// A disabled domain starts a new claim with a new TXT value.
				run: () => void manage('add', domain.hostname)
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

	interface DNSRecord {
		type: 'CNAME' | 'TXT';
		name: string;
		value: string;
	}

	function dnsRecords(domain: LinkDomain): DNSRecord[] {
		const records: DNSRecord[] = [];
		if (library.cname) records.push({ type: 'CNAME', name: domain.hostname, value: library.cname });
		if (domain.challenge)
			records.push({
				type: 'TXT',
				name: `_openpost.${domain.hostname}`,
				value: domain.challenge
			});
		return records;
	}

	/** Labelled text, so it can go to whoever manages the DNS. */
	const recordsText = (records: DNSRecord[]) =>
		records
			.map(
				({ type, name, value }) =>
					`${type}\n${m.settings_sso_dns_name()}: ${name}\n${m.common_value()}: ${value}`
			)
			.join('\n\n');
</script>

{#snippet record({ type, name, value }: DNSRecord)}
	<div class="grid gap-2 py-3 text-sm sm:grid-cols-[4rem_minmax(0,1fr)]">
		<p class="font-medium">{type}</p>
		<dl class="space-y-2">
			{#each [{ label: m.settings_sso_dns_name(), text: name }, { label: m.common_value(), text: value }] as item (item.label)}
				<div class="flex items-center gap-2">
					<div class="min-w-0 flex-1">
						<dt class="text-xs text-muted-foreground">{item.label}</dt>
						<dd class="font-mono text-xs leading-5 break-all" dir="ltr">{item.text}</dd>
					</div>
					<div class="shrink-0">
						<CopyButton
							value={item.text}
							scopeKey={`${type}:${item.label}`}
							errorMessage={m.interaction_copy_failed()}
							variant="ghost"
							size="sm"
						/>
					</div>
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
			{#if domains.length}
				<ul class="divide-y border-y">
					{#each domains as domain (domain.id)}
						{@const menu = library.can_administer ? entries(domain) : []}
						{@const pending = domain.status === 'pending' && library.can_administer}
						{@const records = pending && library.cname ? dnsRecords(domain) : []}
						<li class="py-3">
							<div class="flex min-h-9 items-center gap-2">
								<div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
									<p class="min-w-0 text-sm font-medium wrap-anywhere">
										<bdi dir="ltr">{domain.hostname}</bdi>
									</p>
									{#if domain.hostname === library.default_domain}
										<Badge>{m.social_set_default()}</Badge>
									{:else if domain.status === 'pending'}
										<Badge tone="warning">{m.settings_sso_unverified()}</Badge>
									{:else if domain.status === 'disabled'}
										<Badge>{m.settings_value_disabled()}</Badge>
									{/if}
								</div>
								{#if menu.length}
									<OverflowMenu
										label={m.common_actions_for({ name: domain.hostname })}
										disabled={Boolean(busy)}
									>
										{#snippet items()}<ObjectMenuEntries kind="dropdown" entries={menu} />{/snippet}
									</OverflowMenu>
								{/if}
							</div>
							{#if records.length}
								<p class="mt-2 text-sm text-muted-foreground">{m.links_domain_records()}</p>
								<div class="divide-y">
									{#each records as item (item.type)}{@render record(item)}{/each}
								</div>
							{/if}
							{#if error && failedHost === domain.hostname}
								<InlineNotice tone="error" class="my-2" message={error} />
							{/if}
							{#if records.length}
								<div class="flex flex-wrap items-start gap-2">
									<CopyButton
										value={recordsText(records)}
										scopeKey={`records:${domain.hostname}`}
										label={m.links_domain_copy_records()}
										errorMessage={m.interaction_copy_failed()}
										variant="outline"
										size="sm"
									/>
									<AsyncActionButton
										intent="primary"
										size="sm"
										state={busy === `verify:${domain.hostname}` ? 'pending' : 'idle'}
										disabled={Boolean(busy)}
										label={m.settings_sso_verify()}
										onclick={() => void manage('verify', domain.hostname)}
									/>
								</div>
							{:else if domain.status === 'active' && domain.hostname === connectedHost && domain.hostname !== library.default_domain}
								<div class="mt-2 flex flex-wrap items-center gap-2">
									<p class="min-w-0 flex-1 basis-48 text-sm wrap-anywhere text-muted-foreground">
										{library.default_domain
											? m.links_domain_default_hint({ domain: library.default_domain })
											: m.links_domain_default_missing()}
									</p>
									<AsyncActionButton
										intent="primary"
										size="sm"
										state={busy === `default:${domain.hostname}` ? 'pending' : 'idle'}
										disabled={Boolean(busy)}
										label={m.links_domain_make_default()}
										onclick={() => void manage('default', domain.hostname)}
									/>
								</div>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
			{#if formError}<InlineNotice tone="error" message={formError} />{/if}
			{#if library.can_administer && library.domain_limit > 0}
				<p class="text-sm text-muted-foreground tabular-nums">
					{m.links_domain_usage({ used: usedDomains, limit: library.domain_limit })}
				</p>
			{/if}
			{#if library.can_administer && addBlocked}
				<InlineNotice message={addBlocked} />
			{:else if library.can_administer}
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
									class="h-11 md:h-[var(--theme-control-height)]"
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
		mark="stop"
		title={m.links_domain_disable_title({ domain: target.hostname })}
		description={m.links_domain_disable_body()}
		confirmLabel={m.common_disable()}
		onConfirm={async () => {
			const result = await manage('disable', target.hostname);
			return result.ok ? { ok: true } : { ok: false, message: result.message };
		}}
	/>
{/if}
