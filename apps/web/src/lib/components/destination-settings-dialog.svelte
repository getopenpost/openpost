<script lang="ts">
	import type { SocialAccount } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { getAuthenticatedMediaByID } from '#lib/media-url.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import * as Panel from '@openpost/ui/components/panel';
	import { Input } from '@openpost/ui/components/input';
	import { Textarea } from '@openpost/ui/components/textarea';
	import Disclosure from '#lib/components/disclosure.svelte';
	import { countPlatformText, YOUTUBE_DESCRIPTION_MAX_BYTES } from '@openpost/platform-text';
	import AppSelect from './app-select.svelte';
	import DestinationOptionCombobox from './destination-option-combobox.svelte';
	import SocialAccountAvatar from './social-account-avatar.svelte';
	import { destinationPlatformName } from './account-presentation';
	import { formatSocialAccountName } from '#lib/utils.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { onDestroy, untrack } from 'svelte';
	import InlineNotice from './inline-notice.svelte';
	import SocialSetDefaultFormat from './social-set-default-format.svelte';
	import YoutubeLanguages from './compose/youtube-languages.svelte';
	import PollBuilder from './compose/poll-builder.svelte';
	import MediaTagEditor from './compose/media-tag-editor.svelte';
	import TagInput from './tag-input.svelte';
	import VideoCoverFramePicker, {
		type GeneratedCoverFrame
	} from './video-cover-frame-picker.svelte';
	import type { ComposerSettingValue } from '#lib/components/compose/modes.ts';
	import { requiredFieldIsMissing } from './compose/required-destination-fields';
	import { optionLabel, settingLabel } from '#lib/setting-label.ts';
	import { loadWorkspaceSocialSets } from '#lib/api/performance-cache.ts';
	import { parseComposerSettingsRecord } from './compose/publication-codec';
	import { splitSettings } from './compose/setting-priority';
	import SettingSwitch from './setting-switch.svelte';
	import DiscordEmbedEditor from './discord-embed-editor.svelte';
	import type { TextCardResult } from '#lib/text-cards.ts';
	import { textCardDefaultsFrom } from '#lib/text-cards.ts';
	import TextCardSettings from './text-card-settings.svelte';
	import SettingNoticeText from './setting-notice-text.svelte';
	import {
		conditionsMet,
		optionDisabledReason,
		requiresAnyOfUnmet,
		settingDisabledReason,
		settingIsDisabled,
		visibleNotices,
		type SettingNotice
	} from './compose/setting-rules';

	type SettingDefinition = components['schemas']['SettingDefinition'];
	type DestinationOption = components['schemas']['DestinationOption'];
	type SettingGroup = SettingDefinition['group'];
	type DestinationSettings = import('#lib/components/compose/modes.ts').ComposerSettings;

	interface DestinationMediaItem {
		id: string;
		label: string;
		mimeType: string;
	}

	interface Props {
		open?: boolean;
		initialSetting?: string;
		account: SocialAccount | null;
		settings: SettingDefinition[];
		values: DestinationSettings;
		mediaItems?: DestinationMediaItem[];
		coverImages?: Array<{ id: string; mimeType: string; size?: number }>;
		mediaValues?: Record<string, DestinationSettings>;
		optionGroups?: Record<string, DestinationOption[]>;
		optionNextCursors?: Record<string, string>;
		optionsLoading?: boolean;
		optionsError?: string;
		scopeLabel?: string;
		emptySettingsHint?: string;
		onAddMedia?: () => void;
		formatValue?: string;
		formatOptions?: Array<{ value: string; label: string }>;
		formatRequired?: boolean;
		/** Lets the user save the chosen format as the active Social Set's default. */
		socialSet?: { workspaceId: string; id: string };
		textCardSavedPreview?: TextCardResult;
		textCardText?: string;
		textCardAttachmentCount?: number;
		/** Provider notices; only `setting` placements render here. */
		notices?: SettingNotice[];
		/** Provider-reported name of the account this destination posts to. */
		postingAs?: string;
		onChange: (key: string, value: ComposerSettingValue) => void;
		onFormatChange?: (value: string) => void;
		onMediaChange?: (mediaId: string, key: string, value: ComposerSettingValue) => void;
		onOptionSearch?: (setting: SettingDefinition, search: string) => void;
		onOptionLoadMore?: (setting: SettingDefinition) => void;
		onRetry?: () => void;
		onCaptionUpload?: (file: File) => Promise<string>;
		onFileChange?: (
			setting: SettingDefinition,
			file: File,
			metadata?: GeneratedCoverFrame
		) => void | Promise<void>;
		onEditCover?: (
			setting: SettingDefinition,
			file: File,
			metadata: GeneratedCoverFrame
		) => Promise<void>;
		onRemove?: () => void;
	}

	let {
		open = $bindable(false),
		initialSetting,
		account,
		settings,
		values,
		mediaItems = [],
		coverImages = [],
		mediaValues = {},
		optionGroups = {},
		optionNextCursors = {},
		optionsLoading = false,
		optionsError = '',
		scopeLabel = '',
		emptySettingsHint = '',
		onAddMedia,
		formatValue = '',
		formatOptions = [],
		formatRequired = false,
		socialSet,
		textCardSavedPreview,
		textCardText = '',
		textCardAttachmentCount = 0,
		notices = [],
		postingAs = '',
		onChange,
		onFormatChange,
		onMediaChange,
		onOptionSearch,
		onOptionLoadMore,
		onRetry,
		onFileChange,
		onCaptionUpload,
		onEditCover,
		onRemove
	}: Props = $props();

	let searchBySetting = $state<Record<string, string>>({});
	let searchTimers = $state<Record<string, ReturnType<typeof setTimeout>>>({});
	let uploadingSettingKey = $state('');
	let uploadErrorBySetting = $state<Record<string, string>>({});
	let validationKey = $state('');
	let validationMessage = $state('');

	const accountName = $derived(
		account
			? formatSocialAccountName(account.account_username, account.platform, account.alias) ||
					account.slug ||
					destinationPlatformName(account)
			: ''
	);

	const groupOrder: SettingGroup[] = [
		'content',
		'conversation',
		'distribution',
		'disclosure',
		'media_accessibility'
	];
	const groupedSettings = $derived(
		groupOrder
			.map((group) => ({
				group,
				settings: settings.filter(
					(setting) =>
						setting.key !== 'text_card' &&
						!(setting.key === 'caption_tracks' && values.caption_media_id) &&
						!setting.key.startsWith('text_card_') &&
						setting.scope !== 'media_item' &&
						setting.group === group &&
						dependenciesMet(setting, values) &&
						parentAllows(setting) &&
						hasCoverSource(setting) &&
						(!setting.legacy || hasVisibleValue(setting, values)) &&
						(!setting.unavailable_reason ||
							isAlwaysRequired(setting) ||
							hasVisibleValue(setting, values))
				)
			}))
			.filter((entry) => entry.settings.length > 0)
	);
	const mediaSettings = $derived(settings.filter((setting) => setting.scope === 'media_item'));
	// The resolved catalogue owns the text-card defaults; the settings panel must
	// show them rather than restating a colour literal.
	const textCardDefaults = $derived(textCardDefaultsFrom(settings));
	const unavailableSettings = $derived(
		settings.filter(
			(setting) =>
				setting.unavailable_reason &&
				!setting.legacy &&
				!isAlwaysRequired(setting) &&
				(setting.scope === 'media_item'
					? mediaItems.length > 0 &&
						!mediaItems.some((item) => hasVisibleValue(setting, mediaValues[item.id] ?? {}))
					: dependenciesMet(setting, values) && !hasVisibleValue(setting, values))
		)
	);
	const needsBurnedInCaptions = $derived(
		mediaItems.some((item) => item.mimeType.startsWith('video/')) &&
			(['facebook.reel', 'instagram.reel'].includes(formatValue) ||
				settings.some((field) => field.control === 'captions_file' && field.unavailable_reason)) &&
			!settings.some((field) => field.key === 'caption_tracks' && !field.unavailable_reason)
	);
	const videoMediaItem = $derived(
		mediaItems.find((item) => item.mimeType.startsWith('video/')) ??
			(mediaItems.length === 1 ? mediaItems[0] : undefined)
	);

	function youtubeDescriptionInvalid(setting: SettingDefinition): boolean {
		if (account?.platform !== 'youtube' || setting.key !== 'description') return false;
		const text = valueAsString(setting.key).trim();
		return countPlatformText('youtube', text) > YOUTUBE_DESCRIPTION_MAX_BYTES || /[<>]/.test(text);
	}

	function valueAsString(key: string, scopedValues = values): string {
		const value = scopedValues[key];
		return value === undefined || value === null ? '' : String(value);
	}

	function valueAsBoolean(key: string, scopedValues = values): boolean {
		return Boolean(scopedValues[key]);
	}

	function hasVisibleValue(setting: SettingDefinition, scopedValues: DestinationSettings): boolean {
		const value = scopedValues[setting.key];
		if (value === undefined || value === null || value === '') return false;
		if (value === false) return setting.default === true;
		if (Array.isArray(value) && value.length === 0) return false;
		return value !== setting.default;
	}

	function isAlwaysRequired(setting: SettingDefinition): boolean {
		return setting.required && setting.required_policy !== 'when_available';
	}

	function dynamicOptions(setting: SettingDefinition): DestinationOption[] {
		if (!setting.options_source) return [];
		const query = searchBySetting[setting.key]?.trim().toLocaleLowerCase() ?? '';
		const options = optionGroups[setting.options_source] ?? [];
		if (!query) return options;
		return options.filter((option) => option.label.toLocaleLowerCase().includes(query));
	}

	function groupLabel(group: SettingGroup): string {
		switch (group) {
			case 'content':
				return m.settings_instance_content();
			case 'conversation':
				return m.compose_ai_objective_conversation();
			case 'distribution':
				return m.compose_setting_group_distribution();
			case 'disclosure':
				return m.compose_setting_group_disclosure();
			case 'media_accessibility':
				return m.compose_setting_group_media_accessibility();
		}
	}

	// A cover comes from the attached media, so there is nothing to choose before it is there.
	function hasCoverSource(setting: SettingDefinition): boolean {
		if (setting.required || hasVisibleValue(setting, values)) return true;
		const control = controlFor(setting);
		if (control === 'cover_frame') return Boolean(videoMediaItem);
		return control !== 'cover_index' || mediaItems.length > 0;
	}

	function dependenciesMet(setting: SettingDefinition, scopedValues: DestinationSettings): boolean {
		return conditionsMet(setting.dependencies, scopedValues);
	}

	// A parent toggle counts as on while any of its children is on. Posts saved
	// before the parent existed have only the child values, and the server
	// applies the same rule.
	function booleanOn(key: string): boolean {
		return (
			values[key] === true ||
			settings.some((child) => child.parent === key && Boolean(values[child.key]))
		);
	}

	function parentAllows(setting: SettingDefinition): boolean {
		return !setting.parent || booleanOn(setting.parent);
	}

	function hasChildren(key: string): boolean {
		return settings.some((setting) => setting.parent === key);
	}

	function changeBoolean(setting: SettingDefinition, checked: boolean): void {
		onChange(setting.key, checked);
		if (checked) return;
		for (const child of settings.filter((candidate) => candidate.parent === setting.key)) {
			onChange(child.key, false);
		}
	}

	const visibleSettings = $derived(groupedSettings.flatMap((entry) => entry.settings));

	// Placement follows the values the panel opened with, so a field never moves while it is edited.
	let openingValues = $state.raw<DestinationSettings>({});
	let openingMediaValues = $state.raw<Record<string, DestinationSettings>>({});
	let moreOpen = $state(false);
	const split = $derived(
		splitSettings(visibleSettings, settings, (setting) => hasVisibleValue(setting, openingValues))
	);
	const moreSettings = $derived(split.more);
	let openedFor = '';
	$effect.pre(() => {
		// A refreshed account or a saved value is not a new opening.
		const opening = open ? (account?.id ?? 'none') : '';
		if (opening === openedFor) return;
		openedFor = opening;
		if (!opening) return;
		untrack(() => {
			openingValues = $state.snapshot(values);
			openingMediaValues = $state.snapshot(mediaValues);
			moreOpen = moreSettings.some((setting) => setting.key === initialSetting);
		});
	});
	const moreGroups = $derived(
		groupedSettings
			.map((entry) => ({
				...entry,
				settings: entry.settings.filter((setting) => moreSettings.includes(setting))
			}))
			.filter((entry) => entry.settings.length > 0)
	);
	const hasMediaSettings = $derived(
		mediaSettings.length > 0 && mediaItems.length > 0 && Boolean(onMediaChange)
	);
	// Settings for single files repeat for each of them, so they wait too unless the post uses them.
	const mediaInMore = $derived(
		hasMediaSettings &&
			split.shown.length > 0 &&
			!mediaSettings.some(
				(setting) =>
					isAlwaysRequired(setting) ||
					mediaItems.some((item) => hasVisibleValue(setting, openingMediaValues[item.id] ?? {}))
			)
	);
	const moreSummary = $derived(
		[
			...new Set([
				...moreSettings.filter((setting) => !setting.parent).map(settingLabel),
				...(mediaInMore ? mediaSettings.map(settingLabel) : [])
			])
		].join(', ')
	);

	// Values this post started with, copied from the active Social Set.
	let setDefaults = $state.raw<{ name: string; values: DestinationSettings }>();
	$effect(() => {
		const target = socialSet;
		const accountId = account?.id;
		setDefaults = undefined;
		if (!open || !target || !accountId) return;
		let current = true;
		void loadWorkspaceSocialSets(target.workspaceId)
			.then((sets) => {
				const set = sets.find((candidate) => candidate.id === target.id);
				const membership = set?.accounts?.find((item) => item.social_account_id === accountId);
				if (!current || !set || !membership) return;
				setDefaults = {
					name: set.name,
					values: {
						...parseComposerSettingsRecord(membership.default_settings ?? {}),
						...parseComposerSettingsRecord(membership.default_segment_settings ?? {})
					}
				};
			})
			// The labels are a courtesy; the settings work without them.
			.catch(() => undefined);
		return () => (current = false);
	});

	function setDefault(setting: SettingDefinition): ComposerSettingValue | undefined {
		const value = setDefaults?.values[setting.key];
		return value === null || value === '' ? undefined : value;
	}

	function isMissing(setting: SettingDefinition): boolean {
		if (!setting.required || setting.type === 'boolean') return false;
		return requiredFieldIsMissing(setting, values);
	}
	const visibleSettingNotices = $derived(visibleNotices(notices, 'setting', values));

	function noticesAfter(key: string): SettingNotice[] {
		return visibleSettingNotices.filter((notice) => notice.after === key);
	}

	function requiresMessage(setting: SettingDefinition): string {
		return (
			setting.requires_any_of_message ||
			m.compose_setting_requires_one({ setting: settingLabel(setting) })
		);
	}

	// An unmet "turn on at least one" rule shows under the last visible option
	// of its group, so the message sits below the choices it asks for.
	function unmetRequirementsAfter(key: string): SettingDefinition[] {
		return visibleSettings.filter((setting) => {
			if (!requiresAnyOfUnmet(setting, values)) return false;
			const family = visibleSettings.filter(
				(candidate) =>
					candidate.key === setting.key ||
					candidate.parent === setting.key ||
					(setting.requires_any_of ?? []).includes(candidate.key)
			);
			return family.at(-1)?.key === key;
		});
	}

	function withOptionRules<T extends { value: string; label: string }>(
		setting: SettingDefinition,
		options: T[]
	): Array<T & { disabled?: boolean; reason?: string }> {
		return options.map((option) => {
			const reason = optionDisabledReason(setting, option.value, values);
			return reason === undefined ? option : { ...option, disabled: true, reason };
		});
	}

	function controlFor(setting: SettingDefinition): string {
		return setting.control || setting.type;
	}

	function missingRequiredSetting(): SettingDefinition | undefined {
		return groupedSettings
			.flatMap((entry) => entry.settings)
			.find((setting) => {
				if (!setting.required) return false;
				if (
					setting.required_policy === 'when_available' &&
					setting.options_source &&
					(optionGroups[setting.options_source]?.length ?? 0) === 0
				)
					return false;
				if (account?.publishing_backend === 'zernio')
					return requiredFieldIsMissing(setting, values);
				const value = values[setting.key];
				return value === undefined || value === null || String(value).trim() === '';
			});
	}

	function defaultSelectOption(setting: SettingDefinition): string {
		if (setting.default === undefined || setting.default === null) return '';
		const candidate = String(setting.default);
		return (setting.options ?? []).includes(candidate) ? candidate : '';
	}

	function selectOptionsFor(setting: SettingDefinition, authoredValue: string) {
		const options = setting.options ?? [];
		const defaultOption = defaultSelectOption(setting);
		const unavailableSaved =
			authoredValue && !options.includes(authoredValue)
				? [
						{
							value: authoredValue,
							label: optionLabel(setting, authoredValue),
							disabled: true,
							reason: m.compose_setting_option_unavailable()
						}
					]
				: [];
		return [
			...(setting.required || defaultOption
				? []
				: [{ value: '__none__', label: m.common_not_specified() }]),
			...unavailableSaved,
			...withOptionRules(
				setting,
				options.map((option) => ({
					value: option,
					label: optionLabel(setting, option)
				}))
			)
		];
	}

	function selectedChoices(key: string, scopedValues = values): string[] {
		const value = scopedValues[key];
		return (Array.isArray(value) ? value.map(String) : valueAsString(key, scopedValues).split(','))
			.map((item) => item.trim())
			.filter(Boolean);
	}

	function toggleChoice(setting: SettingDefinition, choice: string, checked: boolean): void {
		const current = selectedChoices(setting.key);
		const next = checked ? [...current, choice] : current.filter((item) => item !== choice);
		onChange(setting.key, [...new Set(next)].join(', '));
	}

	function isMultipleRemotePicker(setting: SettingDefinition): boolean {
		return setting.key === 'mention_user_ids' || setting.key === 'mention_role_ids';
	}

	function changeRemotePicker(setting: SettingDefinition, value: string): void {
		if (!isMultipleRemotePicker(setting)) {
			onChange(setting.key, value === '__none__' ? '' : value);
			return;
		}
		const selected = selectedChoices(setting.key);
		if (!selected.includes(value)) onChange(setting.key, [...selected, value]);
	}

	function removeRemoteChoice(setting: SettingDefinition, value: string): void {
		onChange(
			setting.key,
			selectedChoices(setting.key).filter((item) => item !== value)
		);
	}

	function finish(): void {
		if (formatRequired && formatOptions.length > 1 && onFormatChange) {
			validationKey = '__format__';
			validationMessage = m.common_is_required({ field: m.compose_destination_format() });
		} else {
			const missing = missingRequiredSetting();
			const unmet = missing
				? undefined
				: visibleSettings.find((setting) => requiresAnyOfUnmet(setting, values));
			if (unmet) {
				// The inline message under the group already explains the rule.
				revealSetting(unmet.key);
				return;
			}
			if (!missing) {
				validationKey = '';
				validationMessage = '';
				open = false;
				return;
			}
			validationKey = missing.key;
			validationMessage = m.compose_destination_setting_required({
				setting: settingLabel(missing),
				platform: account ? destinationPlatformName(account) : ''
			});
			if (missing.unavailable_reason) {
				validationMessage += ` ${missing.unavailable_reason}`;
			} else if (
				missing.options_source &&
				!optionsLoading &&
				(optionGroups[missing.options_source]?.length ?? 0) === 0
			) {
				validationMessage += ` ${m.compose_no_provider_options({ setting: settingLabel(missing) })}`;
			}
		}
		revealSetting(validationKey);
	}

	function revealSetting(key: string): void {
		if (moreSettings.some((setting) => setting.key === key)) moreOpen = true;
		requestAnimationFrame(() => {
			document
				.getElementById(key === '__format__' ? 'destination-format' : `destination-setting-${key}`)
				?.focus();
		});
	}

	$effect(() => {
		if (!open) {
			validationKey = '';
			validationMessage = '';
		}
	});

	$effect(() => {
		if (!validationKey || validationKey === '__format__') return;
		if (missingRequiredSetting()?.key !== validationKey) {
			validationKey = '';
			validationMessage = '';
		}
	});

	/** Short answers sit beside their label; anything written or picked from pictures gets the width. */
	function isRow(setting: SettingDefinition): boolean {
		const control = controlFor(setting);
		if (setting.unavailable_reason || setting.type === 'textarea') return false;
		if (['cover_index', 'optional_boolean'].includes(control)) return true;
		if (control === 'remote_picker') return !isMultipleRemotePicker(setting);
		return setting.type === 'select' || setting.type === 'number' || control === 'language'
			? !['cover_frame', 'chips'].includes(control)
			: false;
	}

	function inputType(setting: SettingDefinition): 'number' | 'url' | 'text' {
		if (setting.type === 'number') return 'number';
		if (setting.type === 'url' || setting.control === 'quote_url') return 'url';
		return 'text';
	}

	function acceptsFor(setting: SettingDefinition): string {
		const configured = setting.constraints?.accept ?? [];
		if (configured.length > 0) return configured.join(',');
		if (['thumbnail_media_id', 'cover_media_id'].includes(setting.key)) return 'image/*';
		return '';
	}

	function supportsGeneratedCover(setting: SettingDefinition): boolean {
		return ['thumbnail_media_id', 'cover_media_id'].includes(setting.key);
	}

	function coverAccepted(setting: SettingDefinition, mime: string, size = 0) {
		const accepted = setting.constraints?.accept;
		if (accepted?.length && !accepted.includes(mime)) return false;
		return account?.platform !== 'facebook' || size <= 10 * 1024 * 1024;
	}

	function chooseCover(key: string, id: string) {
		uploadErrorBySetting[key] = '';
		onChange(key, id);
	}

	async function uploadSelectedFile(setting: SettingDefinition, file: File) {
		if (!onFileChange || uploadingSettingKey) return;
		if (supportsGeneratedCover(setting) && !coverAccepted(setting, file.type, file.size)) {
			uploadErrorBySetting[setting.key] = m.compose_destination_file_upload_failed();
			return;
		}
		uploadErrorBySetting = { ...uploadErrorBySetting, [setting.key]: '' };
		uploadingSettingKey = setting.key;
		try {
			await onFileChange(setting, file);
		} catch {
			uploadErrorBySetting = {
				...uploadErrorBySetting,
				[setting.key]: m.compose_destination_file_upload_failed()
			};
		} finally {
			uploadingSettingKey = '';
		}
	}

	function updateOptionSearch(setting: SettingDefinition, search: string) {
		searchBySetting = { ...searchBySetting, [setting.key]: search };
		if (!onOptionSearch) return;
		clearTimeout(searchTimers[setting.key]);
		if (!search && setting.control === 'user_picker') {
			delete searchTimers[setting.key];
			return;
		}
		searchTimers[setting.key] = setTimeout(() => {
			delete searchTimers[setting.key];
			onOptionSearch(setting, search);
		}, 250);
	}

	onDestroy(() => {
		for (const timer of Object.values(searchTimers)) clearTimeout(timer);
	});
</script>

{#snippet settingName(setting: SettingDefinition)}
	{@const control = controlFor(setting)}
	{@const inherited = setDefault(setting)}
	{@const fromSet = inherited !== undefined && valueAsString(setting.key) === String(inherited)}
	<div class="flex min-w-0 flex-wrap items-baseline gap-x-2">
		{#if control === 'cover_frame' || control === 'structured_editor'}
			<p class="text-sm font-medium">{settingLabel(setting)}</p>
		{:else}
			<label class="text-sm font-medium" for="destination-setting-{setting.key}">
				{settingLabel(setting)}
			</label>
		{/if}
		{#if isMissing(setting)}
			<span class="text-xs text-destructive">{m.settings_sso_mode_required()}</span>
		{:else if fromSet && setDefaults}
			<span class="text-xs text-muted-foreground">
				{m.compose_setting_from_set({ set: setDefaults.name })}
			</span>
		{:else if inherited !== undefined}
			<Button
				type="button"
				variant="link"
				size="sm"
				class="h-auto p-0 text-xs text-muted-foreground [@media(pointer:coarse)]:min-h-11"
				aria-label={m.editor_control_reset({ name: settingLabel(setting) })}
				onclick={() => onChange(setting.key, inherited)}
			>
				{m.common_reset()}
			</Button>
		{/if}
	</div>
{/snippet}

{#snippet settingField(setting: SettingDefinition)}
	{@const remoteOptions = dynamicOptions(setting)}
	{@const control = controlFor(setting)}
	{@const row = isRow(setting)}
	<div
		class={[
			setting.parent && 'ms-6',
			row &&
				'grid items-center gap-x-4 gap-y-1.5 min-[22rem]:grid-cols-[minmax(0,1fr)_minmax(0,13rem)] [&>p]:col-span-full'
		]}
	>
		{#if setting.unavailable_reason}
			<p
				id="destination-setting-{setting.key}"
				tabindex="-1"
				class="text-sm font-medium text-foreground"
			>
				{settingLabel(setting)}
			</p>
			<p class="mt-1 text-xs text-muted-foreground">
				{setting.unavailable_reason}
			</p>
			{#if setting.key === 'privacy_level' && account?.publishing_backend === 'zernio' && onRetry}
				<Button
					type="button"
					class="mt-2"
					variant="outline"
					size="sm"
					onclick={onRetry}
					disabled={optionsLoading}
				>
					<ThemeIcon role="refresh" class="size-3.5" />
					{m.common_retry()}
				</Button>
			{/if}
			{#if hasVisibleValue(setting, values)}
				<code class="mt-2 block rounded-md bg-muted px-2 py-1 text-xs break-all">
					{valueAsString(setting.key)}
				</code>
			{/if}
		{:else if control === 'optional_boolean'}
			{@render settingName(setting)}
			<AppSelect
				id="destination-setting-{setting.key}"
				ariaLabel={settingLabel(setting)}
				class="h-9 w-full [@media(pointer:coarse)]:h-11"
				value={valueAsString(setting.key) || 'inherit'}
				options={[
					{ value: 'inherit', label: m.common_not_specified() },
					{ value: 'true', label: m.common_yes() },
					{ value: 'false', label: m.common_no() }
				]}
				onValueChange={(value) =>
					onChange(setting.key, value === 'inherit' ? null : value === 'true')}
			/>
		{:else if setting.type === 'boolean'}
			{@const blocked = settingIsDisabled(setting, values)}
			{#if setting.required}
				<label class="flex min-h-11 items-center gap-3 text-sm">
					<Checkbox
						id="destination-setting-{setting.key}"
						class="size-5"
						checked={booleanOn(setting.key)}
						disabled={blocked && !booleanOn(setting.key)}
						aria-describedby={blocked ? `destination-setting-${setting.key}-disabled` : undefined}
						onCheckedChange={(checked) => changeBoolean(setting, checked)}
					/>
					<span>{settingLabel(setting)}</span>
				</label>
			{:else}
				<SettingSwitch
					id="destination-setting-{setting.key}"
					class="min-h-9 py-1"
					label={settingLabel(setting)}
					checked={booleanOn(setting.key)}
					disabled={blocked && !booleanOn(setting.key)}
					control={blocked
						? { 'aria-describedby': `destination-setting-${setting.key}-disabled` }
						: undefined}
					onCheckedChange={(checked) => changeBoolean(setting, checked)}
				/>
			{/if}
			{#if blocked}
				<p
					id="destination-setting-{setting.key}-disabled"
					class="mt-1 text-xs text-muted-foreground"
				>
					{settingDisabledReason(setting, values) || m.compose_setting_blocked()}
				</p>
			{/if}
		{:else}
			{@render settingName(setting)}

			{#if control === 'poll'}
				<div class="mt-2">
					<PollBuilder
						id="destination-setting-{setting.key}"
						value={valueAsString(setting.key)}
						constraints={setting.constraints}
						onChange={(value) => onChange(setting.key, value)}
					/>
				</div>
			{:else if setting.key === 'localizations' || setting.key === 'caption_tracks'}
				{#key account?.id}
					<YoutubeLanguages
						field={setting.key}
						{values}
						{onChange}
						{onCaptionUpload}
						onUploading={(active) => (uploadingSettingKey = active ? setting.key : '')}
					/>
				{/key}
			{:else if control === 'structured_editor' && setting.key === 'embed'}
				<DiscordEmbedEditor
					id="destination-setting-{setting.key}"
					value={valueAsString(setting.key)}
					onChange={(value) => onChange(setting.key, value)}
				/>
			{:else if control === 'cover_index'}
				{#if mediaItems.length > 0}
					<AppSelect
						id="destination-setting-{setting.key}"
						value={valueAsString(setting.key) || '__none__'}
						ariaLabel={settingLabel(setting)}
						options={[
							{ value: '__none__', label: m.common_none() },
							...mediaItems.map((item, index) => ({
								value: String(index),
								label: item.label
							}))
						]}
						onValueChange={(value) =>
							onChange(setting.key, value === '__none__' ? '' : Number(value))}
						class="h-9 w-full [@media(pointer:coarse)]:h-11"
					/>
				{:else}
					<p class="mt-1 text-xs text-muted-foreground">{m.compose_add_media()}</p>
				{/if}
			{:else if control === 'remote_picker'}
				<div class={row ? 'min-w-0' : 'mt-1.5'}>
					{#if isMultipleRemotePicker(setting) && selectedChoices(setting.key).length > 0}
						<div class="mb-2 flex flex-wrap gap-2">
							{#each selectedChoices(setting.key) as selected (selected)}
								{@const selectedLabel =
									(optionGroups[setting.options_source ?? ''] ?? []).find(
										(option) => option.value === selected
									)?.label ?? selected}
								<Button
									type="button"
									variant="outline"
									size="sm"
									class="min-h-11"
									aria-label={m.compose_remove_tag({ tag: selectedLabel })}
									onclick={() => removeRemoteChoice(setting, selected)}
								>
									{selectedLabel}
									<ThemeIcon role="remove" class="ms-1 size-3" />
								</Button>
							{/each}
						</div>
					{/if}
					<DestinationOptionCombobox
						id="destination-setting-{setting.key}"
						value={isMultipleRemotePicker(setting)
							? ''
							: valueAsString(setting.key) || (setting.required ? '' : '__none__')}
						label={settingLabel(setting)}
						placeholder={m.preview_choose_one()}
						searchPlaceholder={m.compose_search_options()}
						emptyLabel={m.compose_no_provider_options({
							setting: settingLabel(setting)
						})}
						loadingLabel={m.compose_loading_provider_options()}
						disabled={Boolean(setting.unavailable_reason)}
						loading={optionsLoading}
						onValueChange={(value) => changeRemotePicker(setting, value)}
						onSearch={(search) => updateOptionSearch(setting, search)}
						options={[
							...(setting.required || isMultipleRemotePicker(setting)
								? []
								: [{ value: '__none__', label: m.common_none() }]),
							...withOptionRules(
								setting,
								remoteOptions.map((option) => ({
									value: option.value,
									label: option.label
								}))
							)
						]}
						class="w-full"
					/>
					{#if setting.options_source && optionNextCursors[setting.options_source]}
						<Button
							class="mt-2 min-h-11 w-full"
							variant="outline"
							disabled={optionsLoading}
							onclick={() => onOptionLoadMore?.(setting)}
						>
							{m.compose_load_more_provider_options()}
						</Button>
					{/if}
				</div>
			{:else if setting.type === 'select' && !setting.options?.length && !setting.options_source}
				<p class="mt-1 text-xs text-muted-foreground">
					{m.compose_no_provider_options({ setting: settingLabel(setting) })}
				</p>
			{:else if setting.type === 'select'}
				{@const authoredSelectValue = valueAsString(setting.key)}
				{@const defaultOption = defaultSelectOption(setting)}
				{@const effectiveSelectValue =
					authoredSelectValue || defaultOption || (setting.required ? '' : '__none__')}
				<AppSelect
					id="destination-setting-{setting.key}"
					ariaLabel={settingLabel(setting)}
					value={effectiveSelectValue}
					placeholder={m.preview_choose_one()}
					disabled={Boolean(setting.unavailable_reason)}
					onValueChange={(value) => onChange(setting.key, value === '__none__' ? '' : value)}
					options={selectOptionsFor(setting, authoredSelectValue)}
					class="h-9 w-full [@media(pointer:coarse)]:h-11"
				/>
			{:else if control === 'chips' && setting.options?.length}
				<div
					class="mt-2 flex flex-wrap gap-x-4 gap-y-1"
					role="group"
					aria-label={settingLabel(setting)}
				>
					{#each setting.options as choice (choice)}
						<label class="flex min-h-11 items-center gap-2 text-sm">
							<Checkbox
								checked={selectedChoices(setting.key).includes(choice)}
								onCheckedChange={(checked) => toggleChoice(setting, choice, checked)}
							/>
							{optionLabel(setting, choice)}
						</label>
					{/each}
				</div>
			{:else if control === 'language' && (setting.key === 'language' || (setting.type === 'text' && ['default_language', 'caption_language'].includes(setting.key)))}
				<Input
					id="destination-setting-{setting.key}"
					class="h-9 [@media(pointer:coarse)]:h-11"
					value={valueAsString(setting.key)}
					placeholder="en"
					oninput={(event) => onChange(setting.key, event.currentTarget.value)}
				/>
			{:else if ['tags', 'language', 'user_picker', 'media_tags'].includes(control)}
				{@const lookup =
					setting.options_source === 'instagram_professional_accounts' && onOptionSearch}
				<TagInput
					id="destination-setting-{setting.key}"
					value={valueAsString(setting.key)}
					placeholder={lookup ? m.compose_instagram_lookup_placeholder() : undefined}
					usernameLookup={lookup
						? {
								search: (query) => updateOptionSearch(setting, query),
								match: remoteOptions[0],
								loading: Boolean(searchTimers[setting.key]) || optionsLoading,
								error: Boolean(optionsError)
							}
						: undefined}
					onChange={(value) => onChange(setting.key, value)}
				/>
			{:else if control === 'cover_frame' && videoMediaItem}
				{#key videoMediaItem.id}
					<VideoCoverFramePicker
						mediaId={videoMediaItem.id}
						value={values[setting.key]}
						mode="timestamp"
						label={settingLabel(setting)}
						onTimestampChange={(timestampMs) => onChange(setting.key, timestampMs)}
					/>
				{/key}
			{:else if ['media_picker', 'captions_file'].includes(control) && onFileChange}
				<Input
					id="destination-setting-{setting.key}"
					class="mt-1.5 h-9 file:me-3 [@media(pointer:coarse)]:h-11"
					type="file"
					accept={acceptsFor(setting)}
					disabled={Boolean(uploadingSettingKey)}
					onchange={(event) => {
						const file = event.currentTarget.files?.[0];
						if (file) void uploadSelectedFile(setting, file);
						if (supportsGeneratedCover(setting)) event.currentTarget.value = '';
					}}
				/>
				{#if uploadingSettingKey === setting.key}
					<p class="mt-1 text-xs text-muted-foreground" aria-live="polite">
						{m.compose_destination_file_uploading()}
					</p>
				{:else if uploadErrorBySetting[setting.key]}
					<p class="mt-1 text-xs text-destructive" role="alert">
						{uploadErrorBySetting[setting.key]}
					</p>
				{/if}
				{#if setting.key === 'caption_media_id' && values.caption_media_id}
					<Button
						type="button"
						class="min-h-11"
						variant="ghost"
						onclick={() => {
							onChange('caption_media_id', '');
						}}>{m.common_remove()}</Button
					>
				{/if}
				{#if supportsGeneratedCover(setting)}
					{#if account?.platform === 'facebook'}
						<p class="mt-1 text-xs text-muted-foreground">
							{m.compose_facebook_cover_hint()}
						</p>
					{/if}
					{@const choices = coverImages.filter((item) =>
						coverAccepted(setting, item.mimeType, item.size)
					)}
					{#if choices.length || values[setting.key]}
						<div class="mt-2 flex flex-wrap items-center gap-2">
							{#each choices as item, index (item.id)}
								<Button
									type="button"
									class="size-14 min-h-14 overflow-hidden p-0 aria-pressed:ring-2 aria-pressed:ring-primary aria-pressed:ring-offset-2"
									variant="outline"
									aria-pressed={item.id === values[setting.key]}
									aria-label={m.compose_cover_from_post({ number: index + 1 })}
									disabled={Boolean(uploadingSettingKey)}
									onclick={() => chooseCover(setting.key, item.id)}
								>
									<img
										src={getAuthenticatedMediaByID(item.id)}
										class="size-full object-cover"
										alt=""
									/>
								</Button>
							{/each}
							{#if values[setting.key]}
								<Button
									type="button"
									class="min-h-11"
									variant="ghost"
									disabled={Boolean(uploadingSettingKey)}
									onclick={() => chooseCover(setting.key, '')}>{m.common_remove()}</Button
								>
							{/if}
						</div>
					{/if}
				{/if}
				{#if supportsGeneratedCover(setting) && videoMediaItem}
					{#key [videoMediaItem.id, values[setting.key]].join(':')}
						<VideoCoverFramePicker
							mediaId={videoMediaItem.id}
							value={values[setting.key]}
							mode="image"
							label={settingLabel(setting)}
							onFileChange={(file, metadata) => onFileChange?.(setting, file, metadata)}
							onEditFrame={onEditCover
								? (file, metadata) => onEditCover!(setting, file, metadata)
								: undefined}
						/>
					{/key}
				{/if}
			{:else if setting.type === 'textarea' || control === 'follow_up'}
				<Textarea
					id="destination-setting-{setting.key}"
					class={account?.platform === 'youtube' && setting.key === 'description'
						? 'mt-1.5 max-h-48 min-h-24 overflow-y-auto'
						: 'mt-1.5 min-h-16'}
					value={valueAsString(setting.key)}
					aria-invalid={youtubeDescriptionInvalid(setting)}
					aria-describedby={account?.platform === 'youtube' && setting.key === 'description'
						? /[<>]/.test(valueAsString(setting.key))
							? 'youtube-description-usage youtube-description-character-error'
							: 'youtube-description-usage'
						: undefined}
					disabled={Boolean(setting.unavailable_reason)}
					oninput={(event) => onChange(setting.key, event.currentTarget.value)}
				/>
				{#if account?.platform === 'youtube' && setting.key === 'description'}
					<p
						id="youtube-description-usage"
						class="mt-1 text-xs"
						class:text-destructive={youtubeDescriptionInvalid(setting)}
						class:text-muted-foreground={!youtubeDescriptionInvalid(setting)}
					>
						{m.compose_description_bytes({
							count: countPlatformText('youtube', valueAsString(setting.key)),
							limit: YOUTUBE_DESCRIPTION_MAX_BYTES
						})}
					</p>
					{#if /[<>]/.test(valueAsString(setting.key))}
						<p id="youtube-description-character-error" class="mt-1 text-xs text-destructive">
							{m.compose_description_angle_brackets()}
						</p>
					{/if}
				{/if}
			{:else}
				<Input
					id="destination-setting-{setting.key}"
					class={[!row && 'mt-1.5', 'h-9 [@media(pointer:coarse)]:h-11']}
					type={inputType(setting)}
					value={valueAsString(setting.key)}
					min={setting.constraints?.minimum}
					max={setting.constraints?.maximum}
					maxlength={setting.constraints?.max_length}
					disabled={Boolean(setting.unavailable_reason)}
					oninput={(event) => onChange(setting.key, event.currentTarget.value)}
				/>
			{/if}
		{/if}

		{#if !setting.unavailable_reason && setting.help}
			<p class="mt-1 text-xs text-muted-foreground">{setting.help}</p>
		{/if}
	</div>
	{#each unmetRequirementsAfter(setting.key) as parent (parent.key)}
		<InlineNotice tone="error" size="compact" message={requiresMessage(parent)} />
	{/each}
	{#each noticesAfter(setting.key) as notice (notice.key)}
		<InlineNotice tone="info" size="compact">
			<p><SettingNoticeText {notice} /></p>
		</InlineNotice>
	{/each}
{/snippet}

{#snippet mediaItemSettings()}
	<section class="space-y-3" aria-labelledby="setting-group-media-items">
		<h3 id="setting-group-media-items" class="text-sm font-semibold text-foreground">
			{m.compose_setting_group_media_accessibility()}
		</h3>

		<div class="space-y-3">
			{#each mediaItems as item, mediaIndex (item.id)}
				{@const scopedValues = mediaValues[item.id] ?? {}}
				{@const applicableSettings = mediaSettings.filter(
					(setting) =>
						dependenciesMet(setting, scopedValues) &&
						(!setting.unavailable_reason ||
							isAlwaysRequired(setting) ||
							hasVisibleValue(setting, scopedValues))
				)}
				{#if applicableSettings.length > 0}
					<fieldset class="space-y-3 rounded-md border p-3">
						<legend class="max-w-full truncate px-1 text-xs font-semibold text-foreground">
							{mediaIndex + 1}. {item.label}
						</legend>
						<div class="grid gap-4">
							{#each applicableSettings as setting (setting.key)}
								{@const remoteOptions = dynamicOptions(setting)}
								{@const control = controlFor(setting)}
								<div>
									{#if setting.unavailable_reason}
										<p class="text-sm font-medium text-foreground">{settingLabel(setting)}</p>
										<p class="mt-1 text-xs text-muted-foreground">
											{setting.unavailable_reason}
										</p>
										{#if hasVisibleValue(setting, scopedValues)}
											<code class="mt-2 block rounded-md bg-muted px-2 py-1 text-xs break-all">
												{valueAsString(setting.key, scopedValues)}
											</code>
										{/if}
									{:else if setting.type === 'boolean'}
										<label class="flex min-h-11 items-center gap-3 text-sm">
											<Checkbox
												class="size-5"
												checked={valueAsBoolean(setting.key, scopedValues)}
												disabled={Boolean(setting.unavailable_reason)}
												onCheckedChange={(checked) =>
													onMediaChange?.(item.id, setting.key, checked)}
											/>
											<span>{settingLabel(setting)}</span>
										</label>
									{:else}
										<label
											class="text-sm font-medium"
											for="destination-media-{item.id}-{setting.key}"
										>
											{settingLabel(setting)}
											{#if setting.required}
												<span class="text-destructive" aria-hidden="true">*</span>
											{/if}
										</label>

										{#if control === 'remote_picker'}
											<DestinationOptionCombobox
												id="destination-media-{item.id}-{setting.key}"
												value={valueAsString(setting.key, scopedValues) ||
													(setting.required ? '' : '__none__')}
												label={settingLabel(setting)}
												placeholder={m.preview_choose_one()}
												searchPlaceholder={m.compose_search_options()}
												emptyLabel={m.compose_no_provider_options({
													setting: settingLabel(setting)
												})}
												loadingLabel={m.compose_loading_provider_options()}
												disabled={Boolean(setting.unavailable_reason)}
												loading={optionsLoading}
												onValueChange={(value) =>
													onMediaChange?.(item.id, setting.key, value === '__none__' ? '' : value)}
												onSearch={(search) => updateOptionSearch(setting, search)}
												options={[
													...(setting.required
														? []
														: [{ value: '__none__', label: m.common_none() }]),
													...remoteOptions.map((option) => ({
														value: option.value,
														label: option.label
													}))
												]}
												class="mt-1 w-full"
											/>
										{:else if setting.type === 'select'}
											{@const mediaDefaultOption = defaultSelectOption(setting)}
											<AppSelect
												id="destination-media-{item.id}-{setting.key}"
												ariaLabel={settingLabel(setting)}
												value={valueAsString(setting.key, scopedValues) ||
													mediaDefaultOption ||
													(setting.required ? '' : '__none__')}
												placeholder={m.preview_choose_one()}
												disabled={Boolean(setting.unavailable_reason)}
												onValueChange={(value) =>
													onMediaChange?.(item.id, setting.key, value === '__none__' ? '' : value)}
												options={[
													...(setting.required || mediaDefaultOption
														? []
														: [{ value: '__none__', label: m.common_none() }]),
													...(setting.options ?? []).map((option) => ({
														value: option,
														label: optionLabel(setting, option)
													}))
												]}
												class="mt-1 h-11 w-full"
											/>
										{:else if control === 'media_tags'}
											<MediaTagEditor
												id="destination-media-{item.id}-{setting.key}"
												value={valueAsString(setting.key, scopedValues)}
												valueKey={setting.key === 'product_tags' ? 'product_id' : 'username'}
												maximum={setting.constraints?.max_items ?? 20}
												coordinatesRequired={setting.key === 'user_tags'}
												disabled={Boolean(setting.unavailable_reason)}
												onChange={(value) => onMediaChange?.(item.id, setting.key, value)}
											/>
										{:else if ['tags', 'language', 'chips', 'user_picker'].includes(control)}
											<TagInput
												id="destination-media-{item.id}-{setting.key}"
												value={valueAsString(setting.key, scopedValues)}
												onChange={(value) => onMediaChange?.(item.id, setting.key, value)}
											/>
										{:else if setting.type === 'textarea'}
											<Textarea
												id="destination-media-{item.id}-{setting.key}"
												class="mt-1 min-h-24"
												value={valueAsString(setting.key, scopedValues)}
												maxlength={setting.constraints?.max_length}
												disabled={Boolean(setting.unavailable_reason)}
												oninput={(event) =>
													onMediaChange?.(item.id, setting.key, event.currentTarget.value)}
											/>
										{:else}
											<Input
												id="destination-media-{item.id}-{setting.key}"
												class="mt-1 h-11"
												type={inputType(setting)}
												value={valueAsString(setting.key, scopedValues)}
												min={setting.constraints?.minimum}
												max={setting.constraints?.maximum}
												maxlength={setting.constraints?.max_length}
												disabled={Boolean(setting.unavailable_reason)}
												oninput={(event) =>
													onMediaChange?.(item.id, setting.key, event.currentTarget.value)}
											/>
										{/if}
									{/if}

									{#if !setting.unavailable_reason && setting.help}
										<p class="mt-1 text-xs text-muted-foreground">{setting.help}</p>
									{/if}
								</div>
							{/each}
						</div>
					</fieldset>
				{/if}
			{/each}
		</div>
	</section>
{/snippet}

<Panel.Root bind:open>
	<Panel.Content
		onOpenAutoFocus={(event) => {
			if (!initialSetting) return;
			const field = document.getElementById(`destination-setting-${initialSetting}`);
			if (!field) return;
			event.preventDefault();
			field.focus({ preventScroll: true });
			field.scrollIntoView({
				block: 'center',
				behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
					? 'instant'
					: 'smooth'
			});
		}}
	>
		<Panel.Header
			title={account
				? m.compose_account_settings({ platform: destinationPlatformName(account) })
				: m.compose_platform_settings()}
		>
			{#snippet description()}
				{#if account}
					<span class="mt-1 flex min-w-0 items-center gap-2">
						<SocialAccountAvatar
							name={accountName}
							platform={account.platform}
							avatarUrl={account.account_avatar_url}
							size="sm"
						/>
						<span class="min-w-0 truncate text-foreground">{accountName}</span>
					</span>
				{/if}
				{#if postingAs}
					<span class="block">{m.compose_posting_to({ name: postingAs })}</span>
				{/if}
				{#if scopeLabel}
					<span class="block font-medium text-foreground">{scopeLabel}</span>
				{/if}
			{/snippet}
		</Panel.Header>
		<Panel.Body class="content-start gap-5">
			{#if emptySettingsHint}
				<InlineNotice tone="info" message={emptySettingsHint}>
					{#snippet actions()}
						{#if onAddMedia}
							<Button type="button" variant="outline" size="sm" onclick={onAddMedia}>
								<ThemeIcon role="image" class="size-3.5" />
								{m.media_picker_add_media()}
							</Button>
						{/if}
					{/snippet}
				</InlineNotice>
			{/if}
			{#if optionsError}
				<InlineNotice tone="error" message={optionsError}>
					{#snippet actions()}
						{#if onRetry}
							<Button type="button" variant="outline" size="sm" onclick={onRetry}>
								<ThemeIcon role="refresh" class="size-3.5" />
								{m.common_retry()}
							</Button>
						{/if}
					{/snippet}
				</InlineNotice>
			{/if}

			{#if formatOptions.length > 1 && onFormatChange}
				<section class="space-y-2" aria-labelledby="destination-format-heading">
					<h3 id="destination-format-heading" class="text-sm font-semibold">
						{m.compose_destination_format()}
						{#if formatRequired}<span class="text-destructive" aria-hidden="true">*</span>{/if}
					</h3>
					<AppSelect
						id="destination-format"
						value={formatRequired ? '' : formatValue}
						options={formatOptions}
						placeholder={m.common_choose_a_format()}
						ariaLabel={m.compose_destination_format()}
						class="h-9 [@media(pointer:coarse)]:h-11"
						onValueChange={(value) => {
							validationKey = '';
							validationMessage = '';
							onFormatChange?.(value);
						}}
					/>
					{#if socialSet && account && !formatRequired}
						<SocialSetDefaultFormat
							workspaceId={socialSet.workspaceId}
							socialSetId={socialSet.id}
							accountId={account.id}
							outputProfile={formatValue}
						/>
					{/if}
				</section>
			{/if}

			{#if account && settings.some((setting) => setting.key === 'text_card') && formatValue !== 'instagram.reel'}
				<TextCardSettings
					savedPreview={textCardSavedPreview}
					{account}
					{values}
					defaults={textCardDefaults}
					outputProfile={formatValue}
					text={textCardText}
					attachmentCount={textCardAttachmentCount}
					{onChange}
				/>
			{/if}
			{#if needsBurnedInCaptions}
				<p class="text-xs text-muted-foreground">{m.compose_captions_burn_in()}</p>
			{/if}
			{#if split.shown.length > 0}
				<div class="grid gap-4">
					{#each split.shown as setting (setting.key)}
						{@render settingField(setting)}
					{/each}
				</div>
			{/if}

			{#if hasMediaSettings && !mediaInMore}
				{@render mediaItemSettings()}
			{/if}

			{#if moreGroups.length > 0 || mediaInMore}
				<Disclosure
					bind:open={moreOpen}
					summary={m.common_more_options()}
					description={moreOpen ? '' : moreSummary}
					summaryClass="items-start [&>svg]:mt-1"
					class="border-t pt-1"
				>
					<div class="grid gap-6 pb-1">
						{#each moreGroups as entry (entry.group)}
							<section class="grid gap-4" aria-labelledby="setting-group-{entry.group}">
								<h3
									id="setting-group-{entry.group}"
									class="text-xs font-medium text-muted-foreground"
								>
									{groupLabel(entry.group)}
								</h3>
								{#each entry.settings as setting (setting.key)}
									{@render settingField(setting)}
								{/each}
							</section>
						{/each}
						{#if mediaInMore}
							{@render mediaItemSettings()}
						{/if}
					</div>
				</Disclosure>
			{/if}

			{#if unavailableSettings.length > 0}
				<Disclosure
					summary={`${m.accounts_provider_unavailable()} (${unavailableSettings.length})`}
					summaryClass="text-muted-foreground"
				>
					<ul class="space-y-3 pb-2">
						{#each unavailableSettings as setting (setting.key)}
							<li>
								<p class="text-sm font-medium">{settingLabel(setting)}</p>
								<p class="text-xs text-muted-foreground">{setting.unavailable_reason}</p>
							</li>
						{/each}
					</ul>
				</Disclosure>
			{/if}
		</Panel.Body>

		<Panel.Footer>
			{#if validationMessage}
				<InlineNotice tone="error" class="w-full flex-none! text-start" message={validationMessage}>
					{#snippet actions()}
						{#if onRetry && settings.some((setting) => setting.key === validationKey && setting.options_source && !optionGroups[setting.options_source]?.length)}
							<Button type="button" variant="outline" size="sm" onclick={onRetry}>
								<ThemeIcon role="refresh" class="size-3.5" />
								{m.common_retry()}
							</Button>
						{/if}
					{/snippet}
				</InlineNotice>
			{/if}
			{#if onRemove}
				<Button
					type="button"
					variant="destructive"
					class="h-11 sm:me-auto sm:h-9"
					onclick={onRemove}
				>
					{m.compose_delete_destination()}
				</Button>
			{/if}
			<Button
				type="button"
				class="h-11 sm:h-9"
				onclick={finish}
				disabled={Boolean(uploadingSettingKey)}
			>
				{m.common_done()}
			</Button>
		</Panel.Footer>
	</Panel.Content>
</Panel.Root>
