<script lang="ts">
	import type { SocialAccount } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Input } from '@openpost/ui/components/input';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import AppSelect from './app-select.svelte';
	import SocialAccountAvatar from './social-account-avatar.svelte';
	import { formatSocialAccountName, getPlatformName } from '#lib/utils.ts';
	import { destinationAccountLabel as accountContextLabel } from './account-presentation';
	import { m } from '#lib/paraglide/messages.js';
	import { optionLabel, settingLabel } from '#lib/setting-label.ts';
	import type { ComposerSettings, ComposerSettingValue } from '#lib/components/compose/modes.ts';
	import {
		activeRequiredDestinationFields,
		requiredFieldIsMissing
	} from './compose/required-destination-fields';

	type ResolvedAccountCapability = components['schemas']['ResolvedAccountCapability'];
	type DestinationOption = components['schemas']['DestinationOption'];
	type SettingDefinition = components['schemas']['SettingDefinition'];

	interface Props {
		accounts: SocialAccount[];
		resolvedByAccount: Record<string, ResolvedAccountCapability>;
		valuesByAccount: Record<string, ComposerSettings>;
		optionGroupsByAccount: Record<string, Record<string, DestinationOption[]>>;
		optionErrorsByAccount?: Record<string, string>;
		optionsLoadingAccountId?: string;
		optionsLoadingAccountIds?: ReadonlySet<string>;
		onChange: (account: SocialAccount, key: string, value: ComposerSettingValue) => void;
		onFormatChange: (account: SocialAccount, outputProfile: string) => void;
		onAddMedia: () => void;
		mediaActionDisabled?: boolean;
	}

	let {
		accounts,
		resolvedByAccount,
		valuesByAccount,
		optionGroupsByAccount,
		optionErrorsByAccount = {},
		optionsLoadingAccountId = '',
		optionsLoadingAccountIds,
		onChange,
		onFormatChange,
		onAddMedia,
		mediaActionDisabled = false
	}: Props = $props();

	const accountById = $derived(new Map(accounts.map((account) => [account.id, account])));
	const requiredFields = $derived(
		activeRequiredDestinationFields(
			accounts.map((account) => account.id),
			resolvedByAccount,
			valuesByAccount
		)
	);
	const formatAccounts = $derived(
		accounts.filter((account) => resolvedByAccount[account.id]?.format_selection_required)
	);
	const mediaAccounts = $derived(
		accounts.filter((account) =>
			(resolvedByAccount[account.id]?.issues ?? []).some((issue) => issue.code === 'media_required')
		)
	);
	const visible = $derived(
		formatAccounts.length + requiredFields.length + mediaAccounts.length > 0
	);

	const rowClass = 'flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4';
	const labelClass = 'flex min-w-0 items-center gap-2 sm:flex-1';
	const controlClass = 'h-9 w-full sm:w-52 [@media(pointer:coarse)]:h-11';

	function accountLabel(account: SocialAccount): string {
		return (
			formatSocialAccountName(account.account_username, account.platform, account.alias) ||
			account.slug ||
			getPlatformName(account.platform)
		);
	}

	// One destination in view needs no name. Otherwise the avatar badge carries the network,
	// except where the full name is attribution (YouTube) or tells two routes apart (Zernio).
	const named = $derived(accounts.length > 1);
	function visibleLabel(text: string, account: SocialAccount): string {
		if (!named) return text;
		const full = account.platform === 'youtube' || account.publishing_backend === 'zernio';
		return `${text} · ${full ? accountContextLabel(account) : accountLabel(account)}`;
	}

	function valueAsString(accountId: string, key: string): string {
		const value = valuesByAccount[accountId]?.[key];
		return value === undefined || value === null ? '' : String(value);
	}

	function optionsFor(accountId: string, setting: SettingDefinition) {
		if (setting.options_source) {
			return (optionGroupsByAccount[accountId]?.[setting.options_source] ?? []).map((option) => ({
				value: option.value,
				label: option.label
			}));
		}
		return (setting.options ?? []).map((option) => ({
			value: option,
			label: optionLabel(setting, option)
		}));
	}
</script>

{#snippet identity(account: SocialAccount)}
	{#if named}
		<SocialAccountAvatar
			name={accountLabel(account)}
			platform={account.platform}
			avatarUrl={account.account_avatar_url}
			size="sm"
		/>
	{/if}
{/snippet}

{#snippet requiredMark(missing: boolean)}
	{#if missing}<span class="text-destructive" aria-hidden="true">*</span>{/if}
{/snippet}

{#if visible}
	<section class="space-y-2 border-t pt-3 text-sm" aria-label={m.compose_required_details()}>
		{#each formatAccounts as account (account.id)}
			{@const capability = resolvedByAccount[account.id]}
			{@const label = m.compose_format_for_account({ account: accountContextLabel(account) })}
			<div class={rowClass}>
				<div class={labelClass}>
					{@render identity(account)}
					<span class="min-w-0"
						>{named ? label : m.common_choose_a_format()} {@render requiredMark(true)}</span
					>
				</div>
				<AppSelect
					id="required-{account.id}-output_profile"
					value=""
					options={(capability.available_formats ?? [])
						.filter((format) => format.compatible)
						.map((format) => ({ value: format.output_profile, label: format.label }))}
					placeholder={m.common_choose_a_format()}
					ariaLabel={label}
					class={controlClass}
					onValueChange={(value) => onFormatChange(account, value)}
				/>
			</div>
		{/each}

		{#each requiredFields as field (`${field.accountId}:${field.setting.key}`)}
			{@const account = accountById.get(field.accountId)}
			{#if account}
				{@const setting = field.setting}
				{@const missing = requiredFieldIsMissing(setting, valuesByAccount[account.id] ?? {})}
				{@const label = `${settingLabel(setting)} · ${accountContextLabel(account)}`}
				{#if setting.type === 'boolean'}
					<label class="flex min-h-11 items-center gap-3">
						<Checkbox
							id="required-{account.id}-{setting.key}"
							checked={valuesByAccount[account.id]?.[setting.key] === true}
							onCheckedChange={(checked) => onChange(account, setting.key, checked)}
						/>
						{@render identity(account)}
						<span class="min-w-0">
							{settingLabel(setting)}
							<span
								class={account.platform === 'youtube' || account.publishing_backend === 'zernio'
									? 'block text-xs break-words text-muted-foreground'
									: 'sr-only'}>{accountContextLabel(account)}</span
							>
						</span>
					</label>
				{:else}
					<div class={setting.type === 'textarea' ? 'space-y-1.5' : rowClass}>
						<label class={labelClass} for="required-{account.id}-{setting.key}">
							{@render identity(account)}
							<span class="min-w-0"
								>{visibleLabel(settingLabel(setting), account)}
								{@render requiredMark(missing)}</span
							>
						</label>
						{#if setting.control === 'select' || setting.control === 'remote_picker' || setting.type === 'select'}
							{@const optionsError =
								setting.control === 'remote_picker' ? optionErrorsByAccount[account.id] : ''}
							<div class="w-full sm:w-auto sm:shrink-0">
								<AppSelect
									id="required-{account.id}-{setting.key}"
									value={valueAsString(account.id, setting.key)}
									options={optionsFor(account.id, setting)}
									placeholder={m.preview_choose_one()}
									ariaLabel={label}
									class={controlClass}
									disabled={setting.control === 'remote_picker' &&
										(optionsLoadingAccountId === account.id ||
											optionsLoadingAccountIds?.has(account.id))}
									onValueChange={(value) => onChange(account, setting.key, value)}
								/>
								{#if optionsError}
									<p class="mt-1 text-xs text-destructive">{optionsError}</p>
								{/if}
							</div>
						{:else if setting.type === 'textarea'}
							<Textarea
								id="required-{account.id}-{setting.key}"
								value={valueAsString(account.id, setting.key)}
								class="min-h-24"
								aria-required="true"
								oninput={(event) => onChange(account, setting.key, event.currentTarget.value)}
							/>
						{:else}
							<Input
								id="required-{account.id}-{setting.key}"
								type={setting.type === 'number'
									? 'number'
									: setting.type === 'url'
										? 'url'
										: 'text'}
								value={valueAsString(account.id, setting.key)}
								class={controlClass}
								aria-required="true"
								oninput={(event) => onChange(account, setting.key, event.currentTarget.value)}
							/>
						{/if}
					</div>
				{/if}
			{/if}
		{/each}

		{#if mediaAccounts.length > 0}
			<div class="flex min-h-11 items-center justify-between gap-3">
				<p class="min-w-0">
					<span class="flex items-center gap-1.5 font-medium text-action-destructive-foreground"
						><ProtectedIcon
							icon="warning"
							class="size-4 shrink-0"
						/>{m.compose_media_required()}</span
					>
					<span class="block truncate text-xs text-muted-foreground"
						>{mediaAccounts.map(accountContextLabel).join(', ')}</span
					>
				</p>
				<Button
					type="button"
					variant="outline"
					size="sm"
					class="shrink-0"
					disabled={mediaActionDisabled}
					aria-busy={mediaActionDisabled}
					onclick={onAddMedia}
				>
					{m.media_picker_add_media()}
				</Button>
			</div>
		{/if}
	</section>
{/if}
