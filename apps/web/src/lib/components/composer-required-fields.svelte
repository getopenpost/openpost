<script lang="ts">
	import type { SocialAccount } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Checkbox } from '#lib/components/ui/checkbox/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Textarea } from '#lib/components/ui/textarea/index.ts';
	import AppSelect from './app-select.svelte';
	import SocialAccountAvatar from './social-account-avatar.svelte';
	import { formatSocialAccountName, getPlatformName } from '#lib/utils.ts';
	import { destinationAccountLabel as accountContextLabel } from './account-presentation';
	import { m } from '#lib/paraglide/messages.js';
	import { settingLabel, staticAudienceLabel } from '#lib/setting-label.ts';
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
	const totalItems = $derived(
		formatAccounts.length + requiredFields.length + (mediaAccounts.length > 0 ? 1 : 0)
	);
	const singleFormatAccount = $derived(
		formatAccounts.length === 1 && requiredFields.length === 0 && mediaAccounts.length === 0
	);
	const singleRequiredField = $derived(
		formatAccounts.length === 0 && requiredFields.length === 1 && mediaAccounts.length === 0
	);
	const visible = $derived(totalItems > 0);

	function accountLabel(account: SocialAccount): string {
		return (
			formatSocialAccountName(account.account_username, account.platform, account.alias) ||
			account.slug ||
			getPlatformName(account.platform)
		);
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
			label: staticAudienceLabel(setting, option) ?? option
		}));
	}
</script>

{#if visible}
	<section
		class="mb-5 rounded-xl border border-border/70 bg-muted/15 p-4"
		aria-labelledby="required-destination-fields-title"
	>
		<div class="mb-4 flex items-start justify-between gap-3">
			<div>
				<h2 id="required-destination-fields-title" class="text-sm font-semibold">
					{m.compose_required_details()}
				</h2>
			</div>
		</div>

		<div class={['grid gap-4', totalItems > 1 ? 'sm:grid-cols-2' : ''].filter(Boolean).join(' ')}>
			{#each formatAccounts as account (account.id)}
				{@const capability = resolvedByAccount[account.id]}
				<div
					class={singleFormatAccount
						? 'flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4'
						: ''}
				>
					<label
						class={[
							'flex items-center gap-2 text-sm font-medium',
							singleFormatAccount ? 'min-w-0 sm:flex-1' : ''
						]
							.filter(Boolean)
							.join(' ')}
						for="required-format-{account.id}"
					>
						<SocialAccountAvatar
							name={accountLabel(account)}
							platform={account.platform}
							avatarUrl={account.account_avatar_url}
							size="sm"
						/>
						<span class="min-w-0">
							{m.compose_format_for_account({ account: accountContextLabel(account) })}
							<span class="text-destructive" aria-hidden="true">*</span>
						</span>
					</label>
					<AppSelect
						value=""
						options={(capability.available_formats ?? [])
							.filter((format) => format.compatible)
							.map((format) => ({ value: format.output_profile, label: format.label }))}
						placeholder={m.common_choose_a_format()}
						ariaLabel={m.compose_format_for_account({ account: accountContextLabel(account) })}
						class={singleFormatAccount
							? 'h-11 w-full sm:w-auto sm:min-w-52 sm:shrink-0'
							: 'mt-1 h-11'}
						onValueChange={(value) => onFormatChange(account, value)}
					/>
				</div>
			{/each}

			{#each requiredFields as field (`${field.accountId}:${field.setting.key}`)}
				{@const account = accountById.get(field.accountId)}
				{#if account}
					{@const setting = field.setting}
					{@const missing = requiredFieldIsMissing(setting, valuesByAccount[account.id] ?? {})}
					{@const inlineSingleField =
						singleRequiredField && setting.type !== 'textarea' && setting.type !== 'boolean'}
					<div
						class={[
							setting.type === 'textarea' && totalItems > 1 ? 'sm:col-span-2' : '',
							inlineSingleField
								? 'flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4'
								: ''
						]
							.filter(Boolean)
							.join(' ')}
					>
						{#if setting.type === 'boolean'}
							<label
								class="flex min-h-11 items-center gap-3 rounded-md border bg-background px-3 py-2 text-sm"
							>
								<Checkbox
									checked={valuesByAccount[account.id]?.[setting.key] === true}
									onCheckedChange={(checked) => onChange(account, setting.key, checked)}
								/>
								<SocialAccountAvatar
									name={accountLabel(account)}
									platform={account.platform}
									avatarUrl={account.account_avatar_url}
									size="sm"
								/>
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
							<label
								class={[
									'flex items-center gap-2 text-sm font-medium',
									inlineSingleField ? 'min-w-0 sm:flex-1' : ''
								]
									.filter(Boolean)
									.join(' ')}
								for="required-{account.id}-{setting.key}"
							>
								<SocialAccountAvatar
									name={accountLabel(account)}
									platform={account.platform}
									avatarUrl={account.account_avatar_url}
									size="sm"
								/>
								<span class="min-w-0">
									{settingLabel(setting)} · {accountContextLabel(account)}
									<span class="text-destructive" aria-hidden="true">*</span>
								</span>
							</label>
							{#if setting.control === 'select' || setting.control === 'remote_picker' || setting.type === 'select'}
								<div class={inlineSingleField ? 'w-full sm:w-auto sm:min-w-52 sm:shrink-0' : ''}>
									<AppSelect
										value={valueAsString(account.id, setting.key)}
										options={optionsFor(account.id, setting)}
										placeholder={m.compose_choose_value({ field: settingLabel(setting) })}
										ariaLabel={`${settingLabel(setting)} · ${accountContextLabel(account)}`}
										class={inlineSingleField ? 'h-11 w-full sm:w-auto sm:min-w-52' : 'mt-1 h-11'}
										disabled={setting.control === 'remote_picker' &&
											(optionsLoadingAccountId === account.id ||
												optionsLoadingAccountIds?.has(account.id))}
										onValueChange={(value) => onChange(account, setting.key, value)}
									/>
									{#if setting.control === 'remote_picker' && optionErrorsByAccount[account.id]}
										<p class="mt-1 text-xs text-destructive">{optionErrorsByAccount[account.id]}</p>
									{/if}
								</div>
							{:else if setting.type === 'textarea'}
								<Textarea
									id="required-{account.id}-{setting.key}"
									value={valueAsString(account.id, setting.key)}
									class="mt-1 min-h-24"
									aria-invalid={missing}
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
									class={inlineSingleField ? 'h-11 w-full sm:w-64 sm:shrink-0' : 'mt-1 h-11'}
									aria-invalid={missing}
									oninput={(event) => onChange(account, setting.key, event.currentTarget.value)}
								/>
							{/if}
						{/if}
					</div>
				{/if}
			{/each}

			{#if mediaAccounts.length > 0}
				<div
					class={[
						'flex min-h-11 items-center justify-between gap-3 rounded-md border bg-background px-3 py-2',
						totalItems > 1 ? 'sm:col-span-2' : ''
					]
						.filter(Boolean)
						.join(' ')}
				>
					<div class="min-w-0">
						<p class="text-sm font-medium">{m.compose_media_required()}</p>
						<p class="truncate text-xs text-muted-foreground">
							{mediaAccounts.map(accountContextLabel).join(', ')}
						</p>
					</div>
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
		</div>
	</section>
{/if}
