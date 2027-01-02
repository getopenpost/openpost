<script lang="ts">
	import { onDestroy, tick, untrack } from 'svelte';
	import { z } from 'zod';
	import { toUserMessage } from '#lib/errors.ts';
	import { client, type SocialAccount as ConnectedAccount } from '#lib/api/client.ts';
	import { openPostQueryKeys, publishingOptionsQueryOptions } from '@openpost/query-catalog';
	import { CreationAttempt } from '#lib/query/creation-attempt.ts';
	import { queryClient } from '#lib/query/client.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		settleQueryMutationSession,
		type QueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
	import type { components } from '#lib/api/types.js';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import {
		invalidateDependentDestinationSettings,
		loadableDestinationOptionSources,
		mergeDestinationOptions
	} from './compose/destination-options';
	import type { ComposerSettingValue, ComposerSettings } from './compose/modes';
	import DestinationSettingsDialog from './destination-settings-dialog.svelte';
	import AppSelect from './app-select.svelte';
	import DestructiveConfirmDialog from './destructive-confirm-dialog.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import InlineNotice from './inline-notice.svelte';
	import SettingSwitch from './setting-switch.svelte';
	import ReorderList from './reorder-list.svelte';
	import SocialAccountIdentity from './social-account-identity.svelte';
	import { destinationPlatformName } from './account-presentation';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import * as Panel from '@openpost/ui/components/panel';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { formatSocialAccountName, getPlatformKey, getPlatformName } from '#lib/utils.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { supportsTextCards } from '#lib/text-cards.ts';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';

	type SocialAccount = Pick<
		ConnectedAccount,
		| 'id'
		| 'platform'
		| 'publishing_backend'
		| 'account_id'
		| 'account_username'
		| 'account_avatar_url'
		| 'slug'
		| 'alias'
	>;
	type SocialSet = components['schemas']['SocialSetResponse'];
	type SocialSetAccountInput = components['schemas']['SocialSetAccountInput'];
	type Capability = components['schemas']['Capability'];
	type ResolvedSocialSetSettings = components['schemas']['ResolveSocialSetSettingsOutputBody'];
	type SettingDefinition = components['schemas']['SettingDefinition'];
	type DestinationOption = components['schemas']['DestinationOption'];
	type DefaultSettings = NonNullable<SocialSetAccountInput['default_settings']>;
	const defaultSettingSchema = z.union([
		z.string(),
		z.number(),
		z.boolean(),
		z.null(),
		z.json().transform((value) => JSON.stringify(value))
	]);
	const defaultSettingsSchema = z.record(z.string(), defaultSettingSchema);

	function parseDefaultSettings(values?: DefaultSettings): ComposerSettings {
		return defaultSettingsSchema.parse(values ?? {});
	}

	interface Props {
		open?: boolean;
		workspaceId: string;
		accounts: SocialAccount[];
		capabilities?: Capability[];
		sets: SocialSet[];
		/** The set to edit when the panel opens. Empty starts a new one. */
		setId?: string;
		/** Offer the other sets inside the panel, for owners that do not list them. */
		switcher?: boolean;
		loadError?: string;
		/** Reads the saved sets again. `sets` must hold the answer once it settles. */
		reload: () => Promise<void>;
		onCreated?: (id: string) => void;
		onSaved?: (set: SocialSet) => void;
		onDeleted?: (id: string) => void;
	}

	let {
		open = $bindable(false),
		workspaceId,
		accounts,
		capabilities = [],
		sets,
		setId = '',
		switcher = false,
		loadError = '',
		reload,
		onCreated,
		onSaved,
		onDeleted
	}: Props = $props();

	const uid = $props.id();
	const changesKey = `social-set-${uid}`;
	const changes = getOptionalUnsavedChanges();
	const creation = new CreationAttempt<{ locale: string; region: string }>();
	let error = $state('');
	let baseline = $state('');
	let mutationSequence = 0;
	let mutationWorkspaceId = '';
	let editorId = $state('');
	let editorName = $state('');
	let editorDefault = $state(false);
	let editorAccountIds = $state<string[]>([]);
	let editorOutputProfiles = $state<Record<string, string>>({});
	let editorSettings = $state<Record<string, DefaultSettings>>({});
	let editorSegmentSettings = $state<Record<string, DefaultSettings>>({});
	let editorFormatDrafts = $state<
		Record<string, Record<string, { destination: DefaultSettings; segment: DefaultSettings }>>
	>({});
	let settingsEditorAccountId = $state('');
	let settingsEditorOpen = $state(false);
	let settingsResolved = $state<ResolvedSocialSetSettings | null>(null);
	let settingsResolveLoading = $state(false);
	let settingsResolveError = $state('');
	let settingsResolveInfo = $state('');
	let settingsResolveSequence = 0;
	let settingsOptions = $state<Record<string, DestinationOption[]>>({});
	let settingsOptionCursors = $state<Record<string, string>>({});
	let settingsOptionsLoading = $state(false);
	let settingsOptionsError = $state('');
	let settingsOptionsSequence = 0;
	let saving = $state(false);
	let deleting = $state(false);
	let deleteOpen = $state(false);
	interface SocialSetMutationView {
		readonly session: QueryMutationSession;
		readonly sequence: number;
		readonly workspaceId: string;
		readonly editorId: string;
	}

	const members = $derived(
		editorAccountIds.flatMap((id) => {
			const account = accounts.find((candidate) => candidate.id === id);
			return account ? [{ key: id, account }] : [];
		})
	);
	const needsFormatHelp = $derived(
		members.some(
			({ account }) => account.publishing_backend !== 'zernio' && needsSettingsFormat(account)
		)
	);
	const others = $derived(accounts.filter((account) => !editorAccountIds.includes(account.id)));
	const authored = () => JSON.stringify([editorName.trim(), editorDefault, editorAccounts()]);
	const dirty = $derived(open && authored() !== baseline);
	const title = $derived(
		switcher ? m.social_set_manage() : editorId ? m.social_set_edit() : m.social_set_new()
	);

	// Read-only filter identities have no publishing configuration to edit.
	function isConnectedAccount(account: SocialAccount): account is ConnectedAccount {
		return 'is_active' in account;
	}
	const settingsEditorAccount = $derived(
		accounts.find(
			(account): account is ConnectedAccount =>
				account.id === settingsEditorAccountId && isConnectedAccount(account)
		) ?? null
	);
	const settingsEditorFields = $derived(
		settingsResolved?.account_id === settingsEditorAccountId
			? (settingsResolved.settings ?? []).filter(reusableDefaultField)
			: []
	);
	const settingsEditorValues = $derived(
		parseDefaultSettings({
			...(editorSettings[settingsEditorAccountId] ?? {}),
			...(editorSegmentSettings[settingsEditorAccountId] ?? {})
		})
	);
	$effect.pre(() => {
		if (!open) {
			untrack(resetSettingsEditor);
			return;
		}
		untrack(() => {
			error = '';
			const selected = sets.find((set) => set.id === setId);
			if (selected) startEditing(selected);
			else startNewSet();
		});
	});

	$effect(() => {
		if (workspaceId === mutationWorkspaceId) return;
		const first = mutationWorkspaceId === '';
		mutationWorkspaceId = workspaceId;
		if (first) return;
		creation.reset();
		mutationSequence += 1;
		open = false;
		saving = false;
		deleting = false;
		deleteOpen = false;
		error = '';
	});

	$effect(() => {
		changes?.set(changesKey, dirty, m.settings_unsaved_changes());
	});
	onDestroy(() => changes?.clear(changesKey));

	function mayClose() {
		if (saving) return false;
		return dirty && changes ? changes.confirmDiscard('navigation', changesKey) : true;
	}

	async function switchSet(id: string) {
		if (id === (editorId || '__new__')) return;
		if (dirty && changes && !(await changes.confirmDiscard('navigation', changesKey))) return;
		const set = sets.find((item) => item.id === id);
		if (set) startEditing(set);
		else if (id === '__new__') startNewSet();
	}

	function captureSocialSetMutationView(): SocialSetMutationView {
		return {
			session: captureQueryMutationSession(),
			sequence: ++mutationSequence,
			workspaceId,
			editorId
		};
	}

	function socialSetMutationViewIsCurrent(view: SocialSetMutationView): boolean {
		return (
			view.sequence === mutationSequence &&
			view.workspaceId === workspaceId &&
			queryMutationSessionIsCurrent(view.session)
		);
	}

	function startNewSet() {
		creation.reset();
		resetSettingsEditor();
		editorId = '';
		editorName = '';
		editorDefault = sets.length === 0;
		editorAccountIds = accounts.map((account) => account.id);
		editorOutputProfiles = {};
		editorSettings = {};
		editorSegmentSettings = {};
		editorFormatDrafts = {};
		baseline = authored();
	}

	function startEditing(set: SocialSet) {
		resetSettingsEditor();
		editorId = set.id;
		editorName = set.name;
		editorDefault = set.is_default;
		editorAccountIds = (set.accounts ?? []).map((account) => account.social_account_id);
		editorOutputProfiles = Object.fromEntries(
			(set.accounts ?? []).map((account) => [
				account.social_account_id,
				account.default_output_profile ?? ''
			])
		);
		editorSettings = Object.fromEntries(
			(set.accounts ?? []).map((account) => [
				account.social_account_id,
				{ ...(account.default_settings ?? {}) }
			])
		);
		editorSegmentSettings = Object.fromEntries(
			(set.accounts ?? []).map((account) => [
				account.social_account_id,
				{ ...(account.default_segment_settings ?? {}) }
			])
		);
		editorFormatDrafts = {};
		baseline = authored();
	}

	function resetSettingsEditor() {
		settingsEditorOpen = false;
		settingsEditorAccountId = '';
		settingsResolved = null;
		settingsResolveSequence += 1;
		settingsResolveLoading = false;
		settingsResolveError = '';
		settingsResolveInfo = '';
		settingsOptionsSequence += 1;
		settingsOptions = {};
		settingsOptionCursors = {};
		settingsOptionsError = '';
	}

	function needsSettingsFormat(account: SocialAccount) {
		return !editorOutputProfiles[account.id] && !supportsTextCards(account.platform);
	}
	function toggleEditorAccount(accountId: string) {
		if (accountId === settingsEditorAccountId) resetSettingsEditor();
		editorAccountIds = editorAccountIds.includes(accountId)
			? editorAccountIds.filter((id) => id !== accountId)
			: [...editorAccountIds, accountId];
		// The row moves to the other group, so its checkbox has to be found again.
		void tick().then(() => document.getElementById(checkboxId(accountId))?.focus());
	}

	const checkboxId = (accountId: string) => `${uid}-account-${accountId}`;

	function reorderAccounts(next: { key: string }[]) {
		const order = next.map((entry) => entry.key);
		// Keep accounts this workspace no longer shows. Saving a set must not drop them.
		editorAccountIds = [...order, ...editorAccountIds.filter((id) => !order.includes(id))];
	}

	function editorAccounts(): SocialSetAccountInput[] {
		return editorAccountIds.map((accountId) => ({
			social_account_id: accountId,
			default_output_profile: editorOutputProfiles[accountId] || undefined,
			default_settings: editorSettings[accountId] ?? {},
			default_segment_settings: editorSegmentSettings[accountId] ?? {}
		}));
	}

	function accountFormats(account: SocialAccount) {
		const seen = new Set<string>();
		const formats = [
			{ value: '__auto__', label: m.social_set_format_auto() },
			...capabilities
				.filter((capability) => {
					if (capability.provider !== getPlatformKey(account.platform)) return false;
					if (seen.has(capability.output_profile)) return false;
					seen.add(capability.output_profile);
					return true;
				})
				.map((capability) => ({
					value: capability.output_profile,
					label: capability.label
				}))
		];
		const current = editorOutputProfiles[account.id];
		if (current && !formats.some((format) => format.value === current)) {
			formats.push({ value: current, label: current });
		}
		return formats;
	}

	function selectEditorOutputProfile(accountId: string, profile: string) {
		const previous = editorOutputProfiles[accountId] ?? '';
		if (previous === profile) return;
		const drafts = {
			...(editorFormatDrafts[accountId] ?? {}),
			[previous || '__auto__']: {
				destination: { ...(editorSettings[accountId] ?? {}) },
				segment: { ...(editorSegmentSettings[accountId] ?? {}) }
			}
		};
		const restored = drafts[profile || '__auto__'];
		editorFormatDrafts = { ...editorFormatDrafts, [accountId]: drafts };
		editorSettings = {
			...editorSettings,
			[accountId]: { ...(restored?.destination ?? {}) }
		};
		editorSegmentSettings = {
			...editorSegmentSettings,
			[accountId]: { ...(restored?.segment ?? {}) }
		};
		editorOutputProfiles = { ...editorOutputProfiles, [accountId]: profile };
		resetSettingsEditor();
	}

	function reusableDefaultField(field: SettingDefinition): boolean {
		if (field.post_only) return false;
		if (field.scope === 'media_item' || field.type === 'media') return false;
		if (field.key.endsWith('_media_id')) return false;
		if (
			['media_picker', 'captions_file', 'cover_frame', 'cover_index', 'video_thumbnail'].includes(
				field.control ?? ''
			)
		)
			return false;
		return !(field.dependencies ?? []).some((dependency) => dependency.key.endsWith('_media_id'));
	}

	function updateEditorSetting(key: string, value: ComposerSettingValue) {
		const account = settingsEditorAccount;
		if (!account) return;
		const field = settingsEditorFields.find((candidate) => candidate.key === key);
		if (!field) return;
		const segment = field.scope === 'segment';
		const current = parseDefaultSettings(
			segment ? (editorSegmentSettings[account.id] ?? {}) : (editorSettings[account.id] ?? {})
		);
		const invalidated = invalidateDependentDestinationSettings(
			settingsEditorFields.filter((candidate) => candidate.scope === field.scope),
			current,
			key,
			value
		);
		if (segment)
			editorSegmentSettings = {
				...editorSegmentSettings,
				[account.id]: invalidated.values
			};
		else editorSettings = { ...editorSettings, [account.id]: invalidated.values };
		for (const source of invalidated.optionSources) {
			const nextOptions = { ...settingsOptions };
			delete nextOptions[source];
			settingsOptions = nextOptions;
			const nextCursors = { ...settingsOptionCursors };
			delete nextCursors[source];
			settingsOptionCursors = nextCursors;
		}
		void loadSettingsOptions(account, true);
	}

	async function openSettingsEditor(account: SocialAccount) {
		settingsEditorAccountId = account.id;
		settingsEditorOpen = false;
		settingsResolved = null;
		settingsOptionsSequence += 1;
		settingsOptions = {};
		settingsOptionCursors = {};
		settingsOptionsError = '';
		settingsResolveError = '';
		settingsResolveInfo = '';
		const sequence = ++settingsResolveSequence;
		settingsResolveLoading = true;
		const locale = getLocaleTag();
		const [, region = 'US'] = locale.split('-');
		const profile = editorOutputProfiles[account.id] ?? '';
		const values = {
			...(editorSettings[account.id] ?? {}),
			...(editorSegmentSettings[account.id] ?? {})
		};
		try {
			const { data, error: resolveError } = await client.POST('/social-sets/resolve-settings', {
				body: {
					social_account_id: account.id,
					default_output_profile: profile,
					settings: values,
					locale,
					region
				}
			});
			if (sequence !== settingsResolveSequence || settingsEditorAccountId !== account.id) return;
			if (resolveError)
				throw new Error(resolveError.detail || m.compose_load_capabilities_failed());
			settingsResolved = data ?? null;
			if (!settingsResolved) throw new Error(m.compose_load_capabilities_failed());
			const allowed = (settingsResolved.settings ?? []).filter(reusableDefaultField);
			const destinationKeys = new Set(
				allowed.filter((field) => field.scope === 'destination').map((field) => field.key)
			);
			const segmentKeys = new Set(
				allowed.filter((field) => field.scope === 'segment').map((field) => field.key)
			);
			editorSettings = {
				...editorSettings,
				[account.id]: Object.fromEntries(
					Object.entries(editorSettings[account.id] ?? {}).filter(([key]) =>
						destinationKeys.has(key)
					)
				)
			};
			editorSegmentSettings = {
				...editorSegmentSettings,
				[account.id]: Object.fromEntries(
					Object.entries(editorSegmentSettings[account.id] ?? {}).filter(([key]) =>
						segmentKeys.has(key)
					)
				)
			};
			if (allowed.length === 0) {
				settingsResolveInfo = m.social_set_no_reusable_settings();
				return;
			}
			settingsEditorOpen = true;
			void loadSettingsOptions(account);
		} catch (cause) {
			if (sequence === settingsResolveSequence)
				settingsResolveError =
					cause instanceof Error ? cause.message : m.compose_load_capabilities_failed();
		} finally {
			if (sequence === settingsResolveSequence) settingsResolveLoading = false;
		}
	}

	async function loadSettingsOptions(
		account: SocialAccount,
		force = false,
		onlySource = '',
		search = '',
		append = false
	) {
		const values = {
			...(editorSettings[account.id] ?? {}),
			...(editorSegmentSettings[account.id] ?? {})
		};
		let sources = loadableDestinationOptionSources(settingsEditorFields, onlySource, values);
		if (!force && !search)
			sources = sources.filter((source) => settingsOptions[source] === undefined);
		if (sources.length === 0) return;
		const sequence = ++settingsOptionsSequence;
		settingsOptionsLoading = true;
		settingsOptionsError = '';
		const locale = getLocaleTag();
		const [, region = 'US'] = locale.split('-');
		try {
			for (const source of sources) {
				const data = await queryClient.query(
					publishingOptionsQueryOptions(schedulingQueryAPI, workspaceId, {
						accountId: account.id,
						source,
						region,
						locale,
						limit: 25,
						search,
						cursor: append ? (settingsOptionCursors[source] ?? '') : '',
						context: JSON.stringify(values)
					})
				);
				if (sequence !== settingsOptionsSequence || settingsEditorAccountId !== account.id) return;
				settingsOptions = {
					...settingsOptions,
					[source]: append
						? mergeDestinationOptions(settingsOptions[source] ?? [], data.options ?? [])
						: (data.options ?? [])
				};
				settingsOptionCursors = {
					...settingsOptionCursors,
					[source]: data.next_cursor ?? ''
				};
			}
		} catch (cause) {
			if (sequence === settingsOptionsSequence)
				settingsOptionsError = toUserMessage(cause, m.compose_load_provider_options_failed());
		} finally {
			if (sequence === settingsOptionsSequence) settingsOptionsLoading = false;
		}
	}

	async function saveSet() {
		if (!editorName.trim() || saving) return;
		const view = captureSocialSetMutationView();
		const creating = !view.editorId;
		const name = editorName.trim();
		const isDefault = editorDefault;
		const accounts = editorAccounts();
		const locale = getLocaleTag();
		const [, region = 'US'] = locale.split('-');
		saving = true;
		error = '';
		try {
			let savedID = view.editorId;
			if (view.editorId) {
				const { error: saveError, response } = await client.PUT('/social-sets/{id}', {
					params: { path: { id: view.editorId } },
					body: {
						name,
						is_default: isDefault,
						locale,
						region,
						accounts
					}
				});
				settleQueryMutationSession(view.session, response);
				if (saveError) throw new Error(saveError.detail || m.social_set_save_failed());
			} else {
				const input = { workspace_id: view.workspaceId, name, is_default: isDefault, accounts };
				const { key, defaults } = creation.begin(input, { locale, region });
				const {
					data,
					error: saveError,
					response
				} = await client.POST('/social-sets', {
					params: { header: { 'Idempotency-Key': key } },
					body: { ...input, ...defaults }
				});
				settleQueryMutationSession(view.session, response);
				if (saveError || !data) throw new Error(saveError?.detail || m.social_set_save_failed());
				if (data.workspace_id !== view.workspaceId) throw new Error(m.social_set_save_failed());
				creation.reset(key);
				savedID = data.id;
			}
			const queryKey = openPostQueryKeys.socialSets(view.workspaceId);
			const reconciled = await reconcileQueryMutation(queryClient, view.session, {
				cancel: [{ queryKey, exact: true }],
				invalidate: [{ queryKey, exact: true, refetchType: 'none' }]
			});
			if (!reconciled || !socialSetMutationViewIsCurrent(view)) return;
			if (creating) onCreated?.(savedID);
			await reload();
			if (!socialSetMutationViewIsCurrent(view)) return;
			const saved = sets.find((set) => set.id === savedID);
			if (creating && saved) onSaved?.(saved);
			open = false;
		} catch (cause) {
			if (!socialSetMutationViewIsCurrent(view)) return;
			error = cause instanceof Error ? cause.message : m.social_set_save_failed();
		} finally {
			if (view.sequence === mutationSequence) saving = false;
		}
	}

	async function deleteSet(): Promise<DestructiveActionOutcome> {
		if (!editorId || deleting) return { ok: false };
		const view = captureSocialSetMutationView();
		deleting = true;
		error = '';
		try {
			const { error: deleteError, response } = await client.DELETE('/social-sets/{id}', {
				params: { path: { id: view.editorId }, query: { confirm: true } }
			});
			settleQueryMutationSession(view.session, response);
			if (deleteError) throw new Error(deleteError.detail || m.social_set_delete_failed());
			const queryKey = openPostQueryKeys.socialSets(view.workspaceId);
			const reconciled = await reconcileQueryMutation(queryClient, view.session, {
				cancel: [{ queryKey, exact: true }],
				invalidate: [{ queryKey, exact: true, refetchType: 'none' }]
			});
			if (!reconciled || !socialSetMutationViewIsCurrent(view)) return { ok: false };
			onDeleted?.(view.editorId);
			deleteOpen = false;
			open = false;
			await reload();
			if (!socialSetMutationViewIsCurrent(view)) return { ok: false };
			return { ok: true };
		} catch (cause) {
			if (!socialSetMutationViewIsCurrent(view)) return { ok: false };
			return {
				ok: false,
				message: cause instanceof Error ? cause.message : m.social_set_delete_failed()
			};
		} finally {
			if (view.sequence === mutationSequence) deleting = false;
		}
	}

	function accountLabel(account: SocialAccount) {
		return (
			formatSocialAccountName(account.account_username, account.platform, account.alias) ||
			account.slug ||
			account.account_id ||
			getPlatformName(account.platform)
		);
	}
</script>

<Panel.Root bind:open onBeforeClose={mayClose}>
	<Panel.Content>
		<Panel.Header {title} />
		<form
			class="contents"
			onsubmit={(event) => {
				event.preventDefault();
				void saveSet();
			}}
		>
			<Panel.Body class="content-start gap-5">
				{#if switcher && sets.length}
					<AppSelect
						class="w-full min-w-0"
						contentClass="max-w-[calc(100vw-2rem)] [overflow-wrap:anywhere]"
						ariaLabel={m.workflows_summary_set()}
						value={editorId || '__new__'}
						options={[
							{ value: '__new__', label: m.social_set_new() },
							...sets.map((set) => ({
								value: set.id,
								label: set.is_default ? `${set.name} · ${m.social_set_default()}` : set.name
							}))
						]}
						onValueChange={(id) => void switchSet(id)}
					/>
				{/if}
				<div class="min-w-0 space-y-1.5">
					<Label for="{uid}-name">{m.social_set_name()}</Label>
					<Input id="{uid}-name" bind:value={editorName} maxlength={80} required />
				</div>

				<div class="min-w-0">
					<h3 class="text-sm font-medium">{m.common_accounts()}</h3>
					{#if needsFormatHelp}
						<p id="{uid}-format-help" class="text-xs text-muted-foreground">
							{m.social_set_default_format_hint()}
						</p>
					{/if}
					<div class="mt-1">
						<ReorderList
							items={members}
							onReorder={reorderAccounts}
							scope={`${workspaceId}:${editorId}`}
							label={m.common_accounts()}
							itemName={({ account }) => accountLabel(account)}
						>
							{#snippet item({ account }, _index, handle)}
								{@const needsFormat = needsSettingsFormat(account)}
								{@const resolving =
									settingsResolveLoading && settingsEditorAccountId === account.id}
								<div class="py-1">
									<div class="flex min-w-0 items-center gap-1">
										<button
											type="button"
											data-panel-no-drag
											{...handle}
											class="-ms-2 flex size-7 shrink-0 cursor-grab items-center justify-center rounded-md text-muted-foreground opacity-60 outline-none hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing [@media(pointer:coarse)]:size-11"
											aria-label={m.video_editor_audio_effects_reorder({
												name: accountLabel(account)
											})}
										>
											<ThemeIcon role="drag" class="size-4" />
										</button>
										{@render choice(account, true)}
									</div>
									{#if account.publishing_backend !== 'zernio'}
										<div class="flex min-w-0 items-center gap-2 ps-9 sm:ps-6">
											<div class="min-w-0 flex-1">
												<AppSelect
													class="w-full min-w-0"
													ariaLabel={`${m.social_set_default_format_label()}: ${accountLabel(account)}`}
													value={editorOutputProfiles[account.id] || '__auto__'}
													options={accountFormats(account)}
													onValueChange={(value) =>
														selectEditorOutputProfile(
															account.id,
															value === '__auto__' ? '' : value
														)}
												/>
											</div>
											<Button
												type="button"
												variant="outline"
												class="shrink-0 [@media(pointer:coarse)]:min-h-11"
												disabled={needsFormat || resolving}
												aria-describedby={needsFormat ? `${uid}-format-help` : undefined}
												onclick={() => openSettingsEditor(account)}
											>
												{resolving ? m.common_loading() : m.social_set_edit_settings()}
											</Button>
										</div>
									{/if}
									{#if settingsEditorAccountId === account.id && (settingsResolveError || settingsResolveInfo)}
										<InlineNotice
											class="mt-2"
											tone={settingsResolveError ? 'error' : 'info'}
											message={settingsResolveError || settingsResolveInfo}
										/>
									{/if}
								</div>
							{/snippet}
						</ReorderList>
					</div>
					{#if others.length}
						<div
							role="group"
							aria-labelledby="{uid}-others"
							class={members.length ? 'mt-3 border-t pt-3' : ''}
						>
							<h4 id="{uid}-others" class="text-xs text-muted-foreground">
								{m.social_set_not_included()}
							</h4>
							{#each others as account (account.id)}
								<div class="flex min-w-0 items-center py-1 ps-10 sm:ps-6">
									{@render choice(account, false)}
								</div>
							{/each}
						</div>
					{/if}
				</div>

				<SettingSwitch
					id="{uid}-default"
					class="border-t pt-4"
					label={m.social_set_use_default()}
					description={editorDefault && sets.some((set) => set.is_default && set.id !== editorId)
						? m.social_set_use_default_hint()
						: undefined}
					bind:checked={editorDefault}
				/>
			</Panel.Body>
			<Panel.Footer>
				{#if error || loadError}
					<InlineNotice class="basis-full" tone="error" message={error || loadError} />
				{/if}
				{#if editorId}
					<Button
						type="button"
						variant="ghost"
						class="gap-2 text-destructive sm:me-auto"
						disabled={saving}
						onclick={() => (deleteOpen = true)}
					>
						<ThemeIcon role="delete" class="size-4" />
						{m.common_delete()}
					</Button>
				{/if}
				<Panel.Close>
					{#snippet child({ props })}
						<Button {...props} variant="outline" disabled={saving}>{m.common_cancel()}</Button>
					{/snippet}
				</Panel.Close>
				<Button type="submit" disabled={!editorName.trim() || saving}>
					{saving ? m.common_saving() : m.common_save()}
				</Button>
			</Panel.Footer>
		</form>
	</Panel.Content>
</Panel.Root>

{#snippet choice(account: SocialAccount, selected: boolean)}
	<label class="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3 text-sm">
		<SocialAccountIdentity
			class={selected ? 'min-w-0 flex-1' : 'min-w-0 flex-1 opacity-70'}
			name={accountLabel(account)}
			platform={account.platform}
			platformLabel={destinationPlatformName(account)}
			avatarUrl={account.account_avatar_url}
		/>
		<Checkbox
			id={checkboxId(account.id)}
			checked={selected}
			onCheckedChange={() => toggleEditorAccount(account.id)}
		/>
	</label>
{/snippet}

<DestinationSettingsDialog
	bind:open={settingsEditorOpen}
	formatValue={editorOutputProfiles[settingsEditorAccountId] ?? ''}
	account={settingsEditorAccount}
	settings={settingsEditorFields}
	values={settingsEditorValues}
	optionGroups={settingsOptions}
	optionNextCursors={settingsOptionCursors}
	optionsLoading={settingsOptionsLoading}
	optionsError={settingsOptionsError}
	scopeLabel={editorName.trim()}
	onChange={updateEditorSetting}
	onOptionSearch={(setting, search) => {
		if (settingsEditorAccount)
			void loadSettingsOptions(settingsEditorAccount, true, setting.options_source ?? '', search);
	}}
	onOptionLoadMore={(setting) => {
		if (settingsEditorAccount)
			void loadSettingsOptions(settingsEditorAccount, true, setting.options_source ?? '', '', true);
	}}
	onRetry={() => {
		if (settingsEditorAccount) void loadSettingsOptions(settingsEditorAccount, true);
	}}
/>

<DestructiveConfirmDialog
	bind:open={deleteOpen}
	title={m.social_set_delete_title()}
	description={m.social_set_delete_description()}
	confirmLabel={m.common_delete()}
	onConfirm={deleteSet}
/>
