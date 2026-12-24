<script lang="ts">
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { onDestroy, untrack } from 'svelte';
	import * as Panel from '@openpost/ui/components/panel';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import Disclosure from '#lib/components/disclosure.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import MentionProfileField from './mention-profile-field.svelte';
	import {
		querySavedMentions,
		saveSavedMention,
		deleteSavedMention
	} from '#lib/query/saved-mentions.ts';
	import type { SavedMention } from '@openpost/query-catalog';
	import type { MentionProfile } from '@openpost/platform-text/mentions';
	import type { SocialAccount } from '#lib/api/client.ts';
	import { getPlatformName } from '#lib/utils.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { toUserMessage } from '#lib/errors.ts';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';

	let {
		dialogId,
		workspaceId,
		accounts,
		initialName,
		onclose,
		oninsert
	}: {
		dialogId: number;
		workspaceId: string;
		accounts: SocialAccount[];
		initialName: string;
		onclose: () => void;
		oninsert: (entry: SavedMention, origin: number) => void;
	} = $props();
	const nameID = $props.id();
	let name = $state(
		untrack(() => {
			const alias = initialName.replace(/^@/, '');
			return alias ? `@${alias}` : '';
		})
	);
	let editingID = $state<string | undefined>();
	let profiles = $state<MentionProfile[]>([]);
	let entries = $state<SavedMention[]>([]);
	let busy = $state(false);
	let deleteOpen = $state(false);
	let error = $state('');
	let loading = $state(true);
	const rows = $derived.by(() => {
		const result = new Map<
			string,
			{ key: string; provider: string; authority?: string; account?: SocialAccount; label: string }
		>();
		for (const account of accounts) {
			const authority =
				account.platform === 'mastodon'
					? account.instance_url?.replace(/\/$/, '').toLowerCase()
					: undefined;
			const key = `${account.platform}:${authority ?? ''}`;
			if (!result.has(key))
				result.set(key, {
					key,
					provider: account.platform,
					authority,
					account,
					label: `${getPlatformName(account.platform)}${authority ? ` (${authority.replace('https://', '')})` : ''}`
				});
		}
		for (const provider of ['x', 'bluesky', 'linkedin', 'instagram', 'threads']) {
			const key = `${provider}:`;
			if (!result.has(key)) result.set(key, { key, provider, label: getPlatformName(provider) });
		}
		for (const profile of profiles) {
			const key = `${profile.provider}:${profile.authority ?? ''}`;
			if (!result.has(key))
				result.set(key, {
					key,
					provider: profile.provider,
					authority: profile.authority,
					label: `${getPlatformName(profile.provider)}${profile.authority ? ` (${profile.authority})` : ''}`
				});
		}
		return [...result.values()];
	});
	// Editing must keep every saved mapping visible, including disconnected accounts.
	const showAll = $derived(Boolean(editingID) || !rows.some((row) => row.account));
	const mainRows = $derived(showAll ? rows : rows.filter((row) => row.account));
	const otherRows = $derived(showAll ? [] : rows.filter((row) => !row.account));
	const normalizedName = $derived(`@${name.trim().replace(/^@/, '').replace(/\s+/g, '-')}`);
	const canSave = $derived(
		/^@[\p{L}\p{N}_.-]{1,79}$/u.test(normalizedName) &&
			profiles.some((profile) => profile.text.trim())
	);
	const changes = getOptionalUnsavedChanges();
	const changesKey = `saved-mention-${nameID}`;
	const written = $derived(
		JSON.stringify([name.trim(), profiles.filter((profile) => profile.text.trim())])
	);
	let saved = $state(untrack(() => written));
	const dirty = $derived(written !== saved);
	$effect(() => changes?.set(changesKey, dirty, m.saved_mentions_unsaved()));
	onDestroy(() => changes?.clear(changesKey));
	function mayLeave() {
		if (busy) return false;
		return dirty && changes ? changes.confirmDiscard('navigation', changesKey) : true;
	}
	async function choose(entry?: SavedMention) {
		if (await mayLeave()) edit(entry);
	}
	$effect(() => {
		const workspace = workspaceId;
		const controller = new AbortController();
		void querySavedMentions(workspace, controller.signal)
			.then((list) => {
				if (!controller.signal.aborted) entries = list;
			})
			.catch(() => {
				if (!controller.signal.aborted) error = m.saved_mentions_load_failed();
			})
			.finally(() => {
				if (!controller.signal.aborted) loading = false;
			});
		return () => controller.abort();
	});
	function edit(entry?: SavedMention) {
		editingID = entry?.id;
		name = entry?.name ?? '';
		profiles = structuredClone($state.snapshot(entry?.profiles ?? []));
		error = '';
		saved = written;
	}
	async function save() {
		if (busy || !canSave) return;
		const origin = dialogId;
		busy = true;
		error = '';
		try {
			oninsert(
				await saveSavedMention(
					workspaceId,
					normalizedName,
					profiles.filter((profile) => profile.text.trim()),
					editingID
				),
				origin
			);
		} catch (cause) {
			error = toUserMessage(cause, m.saved_mentions_save_failed());
		} finally {
			busy = false;
		}
	}
	async function remove(): Promise<DestructiveActionOutcome> {
		const id = editingID;
		if (!id) return { ok: false };
		busy = true;
		try {
			await deleteSavedMention(workspaceId, id);
			entries = entries.filter((entry) => entry.id !== id);
			edit();
			return { ok: true, returnFocus: document.getElementById(nameID) };
		} catch {
			return { ok: false };
		} finally {
			busy = false;
		}
	}
</script>

{#snippet field(row: (typeof rows)[number])}
	<MentionProfileField
		{workspaceId}
		account={row.account}
		label={row.label}
		value={profiles.find(
			(profile) =>
				profile.provider === row.provider && (profile.authority ?? '') === (row.authority ?? '')
		) ?? { provider: row.provider, authority: row.authority, text: '' }}
		onchange={(value) => {
			profiles = [
				...profiles.filter(
					(profile) =>
						profile.provider !== row.provider || (profile.authority ?? '') !== (row.authority ?? '')
				),
				value
			];
		}}
	/>
{/snippet}

<Panel.Root
	open
	onBeforeClose={mayLeave}
	onOpenChange={(open) => {
		if (!open) onclose();
	}}
>
	<Panel.Content size="sm">
		<Panel.Header title={m.saved_mentions_title()} description={m.saved_mentions_description()} />
		<form
			class="contents"
			onsubmit={(event) => {
				event.preventDefault();
				void save();
			}}
		>
			<Panel.Body>
				{#if loading}<div role="status">
						<span class="sr-only">{m.common_loading()}</span><Skeleton class="h-8" />
					</div>{/if}
				{#if entries.length}
					<div class="flex flex-wrap gap-1" aria-label={m.saved_mentions_title()}>
						{#each entries as entry (entry.id)}<Button
								multiline
								class="max-w-full min-w-0 wrap-anywhere"
								variant={editingID === entry.id ? 'secondary' : 'ghost'}
								size="sm"
								disabled={busy}
								onclick={() => void choose(entry)}>{entry.name}</Button
							>{/each}
						<Button variant="ghost" size="sm" disabled={busy} onclick={() => void choose()}
							>{m.saved_mentions_new()}</Button
						>
					</div>
				{/if}
				<div class="space-y-2">
					<Label for={nameID}>{m.saved_mentions_name()}</Label><Input
						id={nameID}
						bind:value={name}
						disabled={busy}
					/>
				</div>
				{#key editingID}
					<fieldset disabled={busy} class="min-w-0 space-y-3">
						{#each mainRows as row (row.key)}
							{@render field(row)}
						{/each}
						{#if otherRows.length}
							<Disclosure summary={m.analytics_other_networks()}>
								<div class="space-y-3 pt-1">
									{#each otherRows as row (row.key)}
										{@render field(row)}
									{/each}
								</div>
							</Disclosure>
						{/if}
					</fieldset>
				{/key}
			</Panel.Body>
			<Panel.Footer>
				{#if error}<InlineNotice class="basis-full" tone="error" message={error} />{/if}
				{#if editingID}<Button
						variant="ghost"
						class="text-destructive sm:me-auto"
						disabled={busy}
						onclick={() => (deleteOpen = true)}
						><ThemeIcon role="delete" class="size-4" />{m.common_delete()}</Button
					>{/if}
				<Panel.Close>
					{#snippet child({ props })}
						<Button {...props} type="button" variant="outline" disabled={busy}
							>{m.common_cancel()}</Button
						>
					{/snippet}
				</Panel.Close>
				<Button type="submit" disabled={busy || !canSave}
					>{busy ? m.common_saving() : m.saved_mentions_save_insert()}</Button
				>
			</Panel.Footer>
		</form>
		<DestructiveConfirmDialog
			bind:open={deleteOpen}
			title={m.theme_library_delete_title({ name })}
			description={m.saved_mentions_delete_hint()}
			onConfirm={remove}
		/>
	</Panel.Content>
</Panel.Root>
