<script lang="ts">
	import { onMount } from 'svelte';
	import { z } from 'zod';
	import { client, type SocialAccount as ConnectedAccount } from '#lib/api/client.ts';
	import { loadWorkspaceSocialSets } from '#lib/api/performance-cache.ts';
	import { openPostQueryKeys } from '@openpost/query-catalog';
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
	import { publishingOptionsQueryOptions } from '@openpost/query-catalog';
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
	import SocialAccountAvatar from './social-account-avatar.svelte';
	import SocialAccountIdentity from './social-account-identity.svelte';
	import AccountPickerRow from './account-picker/row.svelte';
	import { destinationAccountLabel, destinationPlatformName } from './account-presentation';
	import AccountPickerList from './account-picker/list.svelte';
	import { matchesAccountSearch } from './account-picker/search';
	import AccountPickerSelectAll from './account-picker/select-all.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import * as Dialog from '@openpost/ui/components/dialog';
	import * as Popover from '@openpost/ui/components/popover';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { formatSocialAccountName, getPlatformKey, getPlatformName } from '#lib/utils.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { accountCountLabel } from '#lib/calendar/account-count.ts';
	import { supportsTextCards } from '#lib/text-cards.ts';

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
		mode?: 'destinations' | 'filter';
		workspaceId: string;
		accounts: SocialAccount[];
		capabilities?: Capability[];
		selectedAccountIds?: string[];
		customAccountIds?: string[];
		accountIssues?: Record<string, string[]>;
		/** Muted format notes per account, such as "Needs a video". */
		accountConstraints?: Record<string, string>;
		selectedSetId?: string;
		disabled?: boolean;
		autoApplyDefault?: boolean;
		onApply: (set: SocialSet | null, options?: { automatic?: boolean }) => void;
		onToggle?: (account: SocialAccount) => void;
		onSelectAll?: () => void;
		onClearAll?: () => void;
	}

	let {
		mode = 'destinations',
		workspaceId,
		accounts: providedAccounts,
		capabilities = [],
		selectedAccountIds = [],
		customAccountIds = [],
		accountIssues = {},
		accountConstraints = {},
		selectedSetId = $bindable(''),
		disabled = false,
		autoApplyDefault = false,
		onApply,
		onToggle,
		onSelectAll,
		onClearAll
	}: Props = $props();

	const accounts = $derived(providedAccounts.filter((account) => account.platform !== 'whatsapp'));
	let sets = $state<SocialSet[]>([]);
	let loading = $state(false);
	let error = $state('');
	let loadError = $state('');
	let manageOpen = $state(false);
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
	let loadedWorkspaceId = '';
	let pickerOpen = $state(false);
	let pickerSearch = $state('');
	let explicitDestinationChoice = false;
	const visibleSets = $derived(sets.filter((set) => matchesAccountSearch(set.name, pickerSearch)));
	$effect(() => {
		if (!pickerOpen) pickerSearch = '';
	});
	let pendingCustomAccount = $state<SocialAccount | null>(null);
	let customAccountConfirmOpen = $state(false);
	let loadSequence = 0;
	let mutationSequence = 0;
	let mutationWorkspaceId = '';

	interface SocialSetMutationView {
		readonly session: QueryMutationSession;
		readonly sequence: number;
		readonly workspaceId: string;
		readonly editorId: string;
	}

	const selectedAccounts = $derived(
		selectedAccountIds
			.map((id) => accounts.find((account) => account.id === id))
			.filter((account): account is SocialAccount => Boolean(account))
	);
	const selectedSet = $derived(sets.find((set) => set.id === selectedSetId) ?? null);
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
	const destinationLabel = $derived.by(() => {
		if (selectedSet) return selectedSet.name;
		if (selectedAccountIds.length === 0)
			return mode === 'filter' ? m.common_all_accounts() : m.social_set_select();
		if (selectedAccountIds.length === 1 && selectedAccounts[0])
			return accountLabel(selectedAccounts[0]);
		return accountCountLabel(selectedAccountIds.length);
	});
	// On phones the avatars already say how many accounts, so the count makes room for them.
	const showsAccountCount = $derived(!selectedSet && selectedAccounts.length > 1);
	const destinationAccessibleValue = $derived.by(() => {
		if (selectedSet) return selectedSet.name;
		if (selectedAccounts.length === 0) return m.social_set_select();
		return selectedAccounts
			.map((account) => `${accountLabel(account)}, ${destinationPlatformName(account)}`)
			.join('; ');
	});

	onMount(() => {
		if (workspaceId) void loadSets();
	});

	$effect(() => {
		if (workspaceId && workspaceId !== loadedWorkspaceId) void loadSets();
	});

	$effect(() => {
		if (workspaceId === mutationWorkspaceId) return;
		mutationWorkspaceId = workspaceId;
		creation.reset();
		mutationSequence += 1;
		manageOpen = false;
		editorId = '';
		editorName = '';
		editorDefault = false;
		editorAccountIds = [];
		editorOutputProfiles = {};
		editorSettings = {};
		editorSegmentSettings = {};
		editorFormatDrafts = {};
		resetSettingsEditor();
		saving = false;
		deleting = false;
		deleteOpen = false;
		error = '';
		loadError = '';
	});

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

	async function loadSets(force = false) {
		const requestedWorkspace = workspaceId;
		if (!requestedWorkspace) return;
		const requestSequence = ++loadSequence;
		if (loadedWorkspaceId !== requestedWorkspace) {
			sets = [];
			explicitDestinationChoice = false;
		}
		loadedWorkspaceId = requestedWorkspace;
		loading = true;
		error = '';
		loadError = '';
		try {
			const loadedSets = await loadWorkspaceSocialSets(requestedWorkspace, force);
			if (requestSequence !== loadSequence || workspaceId !== requestedWorkspace) return;
			sets = loadedSets;
		} catch (cause) {
			if (requestSequence !== loadSequence || workspaceId !== requestedWorkspace) return;
			loadError =
				cause instanceof Error && cause.message ? cause.message : m.social_set_load_failed();
			error = loadError;
			return;
		} finally {
			if (requestSequence === loadSequence && workspaceId === requestedWorkspace) loading = false;
		}
		if (requestSequence !== loadSequence || workspaceId !== requestedWorkspace) return;
		if (selectedSetId) {
			// The publication already owns a destination snapshot. Loading the
			// reusable set must never replace that snapshot with current membership.
			return;
		}
		// A delayed default must not replace an account or bulk choice made while loading.
		if (autoApplyDefault && !explicitDestinationChoice) {
			const defaultSet = sets.find((set) => set.is_default) ?? null;
			if (defaultSet) {
				selectedSetId = defaultSet.id;
				onApply(defaultSet, { automatic: true });
			}
		}
	}

	function selectSet(id: string) {
		explicitDestinationChoice = true;
		selectedSetId = id;
		onApply(sets.find((set) => set.id === id) ?? null);
		pickerOpen = false;
	}

	const creation = new CreationAttempt<{ locale: string; region: string }>();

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
				settingsOptionsError =
					cause instanceof Error ? cause.message : m.compose_load_provider_options_failed();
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
			editorId = savedID;
			if (creating) selectedSetId = savedID;
			await loadSets();
			if (!socialSetMutationViewIsCurrent(view)) return;
			const saved = sets.find((set) => set.id === savedID) ?? null;
			if (creating && saved) onApply(saved);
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
			if (selectedSetId === view.editorId) {
				selectedSetId = '';
				onApply(null);
			}
			deleteOpen = false;
			startNewSet();
			await loadSets();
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

	function handleManageOpenChange(next: boolean) {
		manageOpen = next;
		if (!next) {
			resetSettingsEditor();
			return;
		}
		// The composer can save a set's default format, so edit the latest cached sets.
		const cached = queryClient.getQueryData<SocialSet[]>(openPostQueryKeys.socialSets(workspaceId));
		if (cached) sets = cached;
		if (selectedSetId) {
			const selected = sets.find((set) => set.id === selectedSetId);
			if (selected) {
				startEditing(selected);
				return;
			}
		}
		startNewSet();
	}

	function requestAccountToggle(account: SocialAccount) {
		explicitDestinationChoice = true;
		if (selectedAccountIds.includes(account.id) && customAccountIds.includes(account.id)) {
			pendingCustomAccount = account;
			pickerOpen = false;
			customAccountConfirmOpen = true;
			return;
		}
		onToggle?.(account);
	}

	function confirmCustomAccountRemoval(): DestructiveActionOutcome {
		if (!pendingCustomAccount) return { ok: false };
		onToggle?.(pendingCustomAccount);
		pendingCustomAccount = null;
		return { ok: true };
	}
</script>

<div class="min-w-0" data-testid="social-set-control">
	<Popover.Root bind:open={pickerOpen}>
		<Popover.Trigger>
			{#snippet child({ props })}
				<Button
					{...props}
					type="button"
					variant="outline"
					size="sm"
					class="h-11 max-w-[min(22rem,70vw,100%)] gap-2 px-2.5 md:h-9"
					aria-label={`${mode === 'filter' ? m.analytics_account_filter() : m.common_accounts()}: ${mode === 'filter' ? destinationLabel : destinationAccessibleValue}`}
					disabled={disabled || (loading && accounts.length === 0 && sets.length === 0)}
					data-testid="composer-account-control"
				>
					<span
						class={[
							'isolate flex shrink-0 items-center -space-x-1',
							!showsAccountCount && 'max-sm:[&>*:not(:first-child)]:hidden'
						]}
						aria-hidden="true"
					>
						{#each selectedAccounts.slice(0, 3) as account (account.id)}
							<SocialAccountAvatar
								name={accountLabel(account)}
								platform={account.platform}
								avatarUrl={account.account_avatar_url}
								size="sm"
								class="ring-1 ring-background"
								data-testid="composer-account-icon"
							/>
						{/each}
						{#if selectedAccounts.length > 3}
							<span class="z-10 ms-2 text-xs font-medium text-muted-foreground"
								>+{selectedAccounts.length - 3}</span
							>
						{/if}
					</span>
					<span class={['min-w-0 truncate', showsAccountCount && 'max-sm:sr-only']}
						>{destinationLabel}</span
					>
					{#if selectedSet?.is_default}
						<span
							class="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground"
							>{m.social_set_default()}</span
						>
					{/if}
					<ThemeIcon role="chevron-down" class="size-3.5 shrink-0 text-muted-foreground" />
				</Button>
			{/snippet}
		</Popover.Trigger>
		<Popover.Content
			class="social-set-picker flex max-h-[min(40rem,var(--bits-popover-content-available-height,85dvh))] w-[36rem] max-w-[calc(100vw-1rem)] flex-col overflow-hidden p-1.5"
			align="start"
		>
			<div class="shrink-0 space-y-2 px-2 py-1">
				<div>
					<div class="flex items-center justify-between gap-3">
						<p class="text-sm font-medium">
							{mode === 'filter' ? m.analytics_account_filter() : m.common_accounts()}
						</p>
						<p class="text-xs text-muted-foreground" role="status">
							{m.media_picker_selected_count({
								selected:
									mode === 'filter'
										? selectedAccountIds.length || accounts.length
										: selectedAccounts.length,
								maximum: accounts.length
							})}
						</p>
					</div>
				</div>
				{#if loading}<p class="text-xs text-muted-foreground" role="status">
						{m.common_loading()}
					</p>{/if}
				{#if accounts.length + sets.length >= 8 || pickerSearch}
					<Input
						type="search"
						bind:value={pickerSearch}
						aria-label={m.account_picker_search_sets()}
						placeholder={m.account_picker_search_sets()}
					/>
				{/if}
				{#if mode === 'filter'}
					<label class="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
						<Checkbox
							checked={selectedAccountIds.length === 0}
							aria-label={m.common_all_accounts()}
							onCheckedChange={() => {
								selectedSetId = '';
								onClearAll?.();
							}}
							{disabled}
						/>
						{m.common_all_accounts()}
					</label>
				{:else if onSelectAll && onClearAll}
					<!-- Composer destination list: all, subset, and none are distinct authored states. -->
					<AccountPickerSelectAll
						selectedCount={selectedAccounts.length}
						totalCount={accounts.length}
						onSelectAll={() => {
							explicitDestinationChoice = true;
							onSelectAll?.();
						}}
						onClearAll={() => {
							explicitDestinationChoice = true;
							onClearAll?.();
						}}
						{disabled}
					/>
				{/if}
			</div>

			<div
				class="social-set-picker-body min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
			>
				{#if loadError}
					<InlineNotice tone="error" size="compact" message={loadError} class="mx-2 my-1">
						{#snippet actions()}<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={loading}
								onclick={() => void loadSets(true)}>{m.common_retry()}</Button
							>{/snippet}
					</InlineNotice>
				{/if}

				{#if visibleSets.length > 0}
					<div class="border-t py-1" role="group" aria-label={m.social_set_select()}>
						{#each visibleSets as set (set.id)}
							<button
								type="button"
								class="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-start text-sm hover:bg-accent"
								onclick={() => selectSet(set.id)}
								aria-pressed={selectedSetId === set.id}
								{disabled}
							>
								<span class="min-w-0 flex-1 truncate">{set.name}</span>
								{#if set.is_default}
									<span
										class="shrink-0 rounded-sm bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground"
										>{m.social_set_default()}</span
									>
								{/if}
								<span
									class="isolate flex shrink-0 items-center -space-x-1 max-sm:[&>*:not(:first-child)]:hidden"
									aria-hidden="true"
								>
									{#each (set.accounts ?? []).slice(0, 4) as membership (membership.social_account_id)}
										{@const account = accounts.find(
											(candidate) => candidate.id === membership.social_account_id
										)}
										{#if account}
											<SocialAccountAvatar
												name={accountLabel(account)}
												platform={account.platform}
												avatarUrl={account.account_avatar_url}
												size="sm"
												class="ring-1 ring-popover"
											/>
										{/if}
									{/each}
									{#if (set.accounts ?? []).length > 4}
										<span class="z-10 ms-2 text-xs font-medium text-muted-foreground"
											>+{(set.accounts ?? []).length - 4}</span
										>
									{/if}
								</span>
								{#if selectedSetId === set.id}<ThemeIcon role="check" class="size-4" />{/if}
							</button>
						{/each}
					</div>
				{/if}

				<div class="border-t py-1" role="group" aria-label={m.common_accounts()}>
					<AccountPickerList
						{accounts}
						query={pickerSearch}
						showSearch={false}
						bounded={false}
						searchText={(account) =>
							`${accountLabel(account)} ${account.account_username} ${destinationPlatformName(account)}`}
					>
						{#snippet children(account)}
							{@const issues = accountIssues[account.id] ?? []}
							<AccountPickerRow
								name={accountLabel(account)}
								platform={account.platform}
								platformLabel={destinationPlatformName(account)}
								avatarUrl={account.account_avatar_url}
								detail={issues.length === 0
									? ''
									: issues.length === 1
										? m.compose_social_set_issue_one()
										: m.compose_social_set_issue_other({ count: issues.length })}
								selected={selectedAccountIds.includes(account.id)}
								disabled={disabled || !onToggle}
								{issues}
								constraint={accountConstraints[account.id]}
								custom={customAccountIds.includes(account.id)}
								customLabel={m.compose_custom_state()}
								onToggle={() => requestAccountToggle(account)}
								checkboxPosition="end"
								class="gap-2.5 rounded-md px-2 py-1.5 hover:bg-accent"
								data-testid="composer-account-row"
							/>
						{/snippet}
					</AccountPickerList>
				</div>
			</div>

			{#if mode !== 'filter'}
				<button
					type="button"
					{disabled}
					class="flex min-h-11 w-full shrink-0 items-center rounded-md border-t px-2 text-start text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
					onclick={() => {
						pickerOpen = false;
						handleManageOpenChange(true);
					}}
				>
					{m.social_set_manage()}
				</button>
			{/if}
		</Popover.Content>
	</Popover.Root>

	<Dialog.Root bind:open={manageOpen} onOpenChange={handleManageOpenChange}>
		<Dialog.Content
			mobileLayout="fullscreen"
			class="flex flex-col overflow-hidden sm:max-h-[min(44rem,90dvh)] sm:max-w-2xl"
		>
			<Dialog.Header class="pe-9">
				<Dialog.Title>{m.social_set_manage()}</Dialog.Title>
				<Dialog.Description class="sr-only">{m.social_set_description()}</Dialog.Description>
			</Dialog.Header>

			<div class="-m-1 min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain p-1">
				{#if error}
					<InlineNotice tone="error" message={error} />
				{/if}

				<div
					class="grid grid-cols-1 items-end gap-3 sm:auto-cols-fr sm:grid-flow-col sm:grid-cols-none"
				>
					{#if sets.length}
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
							onValueChange={(id) => {
								if (id === (editorId || '__new__')) return;
								const set = sets.find((item) => item.id === id);
								if (set) startEditing(set);
								else if (id === '__new__') startNewSet();
							}}
						/>
					{/if}
					<div class="min-w-0 space-y-1.5">
						<Label for="social-set-name">{m.social_set_name()}</Label>
						<Input id="social-set-name" bind:value={editorName} maxlength={80} required />
					</div>
				</div>
				<label class="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm">
					<Checkbox bind:checked={editorDefault} />
					<span>
						{m.social_set_use_default()}
						{#if editorDefault && sets.some((set) => set.is_default && set.id !== editorId)}
							<span class="block text-xs text-muted-foreground"
								>{m.social_set_use_default_hint()}</span
							>
						{/if}
					</span>
				</label>

				<fieldset class="min-w-0 space-y-2">
					<legend class="text-sm font-medium">{m.common_accounts()}</legend>
					<p class="text-xs text-muted-foreground">
						{#if accounts.some((account) => editorAccountIds.includes(account.id) && account.publishing_backend !== 'zernio' && needsSettingsFormat(account))}
							<span id="social-set-format-help">{m.social_set_default_format_hint()}</span>
						{/if}
						{m.social_set_media_settings_on_post()}
					</p>
					<AccountPickerList
						{accounts}
						bounded={false}
						columns="single"
						searchText={(account) =>
							`${accountLabel(account)} ${account.account_username} ${destinationPlatformName(account)}`}
					>
						{#snippet children(account)}
							{@const selected = editorAccountIds.includes(account.id)}
							{@const needsFormat = needsSettingsFormat(account)}
							{@const resolving = settingsResolveLoading && settingsEditorAccountId === account.id}
							<div class="border-t py-2">
								<div
									class="grid grid-cols-1 items-center gap-1.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,55%)] sm:gap-3"
								>
									<label class="flex min-h-11 min-w-0 cursor-pointer items-center gap-2.5 text-sm">
										<Checkbox
											checked={selected}
											onCheckedChange={() => toggleEditorAccount(account.id)}
										/>
										<SocialAccountIdentity
											class="min-w-0 flex-1"
											name={accountLabel(account)}
											platform={account.platform}
											platformLabel={destinationPlatformName(account)}
											avatarUrl={account.account_avatar_url}
										/>
									</label>
									{#if selected && account.publishing_backend !== 'zernio'}
										<div class="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-x-2">
											<div class="min-w-0 space-y-1">
												<Label for="social-set-format-{account.id}"
													>{m.social_set_default_format_label()}</Label
												>
												<AppSelect
													id="social-set-format-{account.id}"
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
												class="max-sm:size-11 max-sm:p-0"
												disabled={needsFormat || resolving}
												aria-describedby={needsFormat ? 'social-set-format-help' : undefined}
												onclick={() => openSettingsEditor(account)}
											>
												<ThemeIcon role="settings" class="size-4 sm:hidden" />
												<span class="max-sm:sr-only"
													>{resolving ? m.common_loading() : m.social_set_edit_settings()}</span
												>
											</Button>
										</div>
									{/if}
								</div>
								{#if settingsEditorAccountId === account.id}
									{#if settingsResolveError}
										<InlineNotice tone="error" message={settingsResolveError} />
									{:else if settingsResolveInfo}
										<InlineNotice tone="info" message={settingsResolveInfo} />
									{/if}
								{/if}
							</div>
						{/snippet}
					</AccountPickerList>
				</fieldset>
			</div>

			<Dialog.Footer class="shrink-0 flex-row items-center gap-2 border-t pt-3">
				{#if editorId}
					<Button
						type="button"
						variant="ghost"
						class="gap-2 text-destructive"
						onclick={() => (deleteOpen = true)}
					>
						<ThemeIcon role="delete" class="size-4" />
						{m.common_delete()}
					</Button>
				{/if}
				<Button
					type="button"
					class="ms-auto max-sm:flex-1"
					disabled={!editorName.trim() || saving}
					onclick={saveSet}
				>
					{saving ? m.common_saving() : m.common_save()}
				</Button>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Root>
</div>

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
	bind:open={customAccountConfirmOpen}
	title={m.compose_remove_custom_account_title({
		account: pendingCustomAccount ? destinationAccountLabel(pendingCustomAccount) : ''
	})}
	description={m.compose_remove_custom_account_body()}
	confirmLabel={m.compose_remove_custom_account_confirm()}
	onConfirm={confirmCustomAccountRemoval}
/>

<DestructiveConfirmDialog
	bind:open={deleteOpen}
	title={m.social_set_delete_title()}
	description={m.social_set_delete_description()}
	confirmLabel={m.common_delete()}
	onConfirm={deleteSet}
/>

<style>
	@media (max-height: 28rem) {
		:global(.social-set-picker) {
			overflow-y: auto;
		}
		.social-set-picker-body {
			min-height: 3rem;
		}
	}
</style>
