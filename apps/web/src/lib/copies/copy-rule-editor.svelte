<!-- Chooses where new posts are copied from and to. Everything else has a good default. -->
<script lang="ts">
	import type { CrosspostOrigin, CrosspostRule, SocialAccount } from '@openpost/query-catalog';
	import { shakeInvalid } from '@openpost/ui/motion';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import * as Panel from '@openpost/ui/components/panel';
	import SegmentedControl from '@openpost/ui/components/segmented-control';
	import { onDestroy, tick, untrack } from 'svelte';
	import AccountPickerList from '#lib/components/account-picker/list.svelte';
	import AccountPickerRow from '#lib/components/account-picker/row.svelte';
	import AppSelect from '#lib/components/app-select.svelte';
	import AsyncActionButton from '#lib/components/async-action-button.svelte';
	import Disclosure from '#lib/components/disclosure.svelte';
	import FieldFeedback from '#lib/components/field-feedback.svelte';
	import FormField from '#lib/components/form-field.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { errorStatus } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { createCopyRule, latestCopyRule, updateCopyRule } from '#lib/query/crossposts.ts';
	import { runScopedMutation } from '#lib/query/run-mutation.ts';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import { formatAccountPlatformLabel, getPlatformName } from '#lib/utils.ts';
	import CopyFlow from './copy-flow.svelte';
	import {
		copyRuleInput,
		keepChoices,
		newCopyRule,
		plainTag,
		type CopyChoices
	} from './copy-rule-form.ts';
	import { accountName, copyRuleName, copySentence } from './copy-text.ts';

	interface Props {
		open?: boolean;
		workspaceID: string;
		/** The rule to change. Omit to create one. */
		rule?: CrosspostRule;
		/** The account a new rule starts from. */
		from?: string;
		accounts: readonly SocialAccount[];
		origins: readonly CrosspostOrigin[];
	}

	let {
		open = $bindable(false),
		workspaceID,
		rule,
		from = '',
		accounts,
		origins
	}: Props = $props();

	const changes = getOptionalUnsavedChanges();
	const changesKey = `copy-rule-${crypto.randomUUID()}`;
	const WAITS = [0, 10, 60] as const;

	let form = $state<HTMLFormElement | null>(null);
	let choices = $state<CopyChoices>(newCopyRule());
	/** The choices as they were opened or last read, and the version they belong to. */
	let opened = $state.raw<CopyChoices>(newCopyRule());
	let base = $state.raw<CrosspostRule | undefined>();
	let submitted = $state(false);
	let saving = $state(false);
	let error = $state('');
	let kept = $state(false);

	const origin = $derived(
		origins.find(({ account_id }) => account_id === choices.origin_account_id)
	);
	const byID = $derived(new Map(accounts.map((account) => [account.id, account])));
	const sources = $derived(
		origins
			.flatMap(({ account_id, available, unavailable }) => {
				const account = byID.get(account_id);
				return account
					? [
							{
								value: account_id,
								label: formatAccountPlatformLabel(
									accountName(account),
									getPlatformName(account.platform)
								),
								disabled: !available,
								reason: available ? undefined : unavailable
							}
						]
					: [];
			})
			.sort((a, b) => Number(a.disabled) - Number(b.disabled))
	);
	const destinations = $derived(accounts.filter(({ id }) => id !== choices.origin_account_id));
	const asks = $derived(choices.ask_first || Boolean(origin?.review_required));
	const sentence = $derived(
		choices.origin_account_id ? copySentence({ ...choices, ask_first: asks }, accounts) : ''
	);
	const waitLabel = (minutes: (typeof WAITS)[number]) =>
		minutes === 0
			? m.copies_wait_none()
			: minutes === 60
				? m.common_1_hour()
				: m.common_minutes({ minutes });
	const chosenOptions = $derived(
		[
			!origin?.note && (asks ? m.copies_mode_ask() : m.copies_mode_auto()),
			waitLabel(choices.delay_minutes),
			plainTag(choices.only_tag) && `#${plainTag(choices.only_tag)}`
		]
			.filter(Boolean)
			.join(' · ')
	);
	const fromError = $derived(byID.has(choices.origin_account_id) ? '' : m.copies_choose_from());
	const toError = $derived(
		choices.destination_account_ids.length ? '' : m.compose_choose_account_blocker()
	);
	const dirty = $derived(open && JSON.stringify(choices) !== JSON.stringify(opened));

	$effect(() => {
		changes?.set(changesKey, dirty, m.copies_unsaved());
	});
	onDestroy(() => changes?.clear(changesKey));

	/** An account that was removed cannot be kept, so it leaves the rule with the next save. */
	function choicesOf(saved: CrosspostRule): CopyChoices {
		const input = copyRuleInput(saved);
		return {
			...input,
			destination_account_ids: input.destination_account_ids.filter((id) => byID.has(id))
		};
	}

	function reset() {
		const available = origins.some((item) => item.account_id === from && item.available);
		base = rule;
		opened = rule ? choicesOf(rule) : newCopyRule(available ? from : '');
		choices = structuredClone(opened);
		submitted = saving = kept = false;
		error = '';
	}
	// Each opening starts from the saved rule; background refreshes never reset a choice.
	$effect(() => {
		if (open) untrack(reset);
	});

	function mayClose() {
		if (saving) return false;
		return dirty && changes ? changes.confirmDiscard('navigation', changesKey) : true;
	}

	function copyFrom(id: string) {
		choices.origin_account_id = id;
		choices.destination_account_ids = choices.destination_account_ids.filter((item) => item !== id);
	}

	function toggleDestination(id: string) {
		const chosen = choices.destination_account_ids;
		choices.destination_account_ids = chosen.includes(id)
			? chosen.filter((item) => item !== id)
			: [...chosen, id];
	}

	/** Someone else saved first. Their version comes in under the choices made here. */
	async function catchUp(stale: CrosspostRule) {
		const latest = await latestCopyRule(workspaceID, stale.id).catch(() => undefined);
		if (!latest || !open || base?.id !== latest.id) return;
		const next = choicesOf(latest);
		choices = keepChoices($state.snapshot(choices), opened, next);
		opened = next;
		base = latest;
		kept = true;
	}

	async function save() {
		submitted = true;
		if (saving) return;
		if (fromError || toError) {
			await tick();
			form
				?.querySelector<HTMLElement>(
					fromError ? '#copy-from' : '[data-copy-to] [role="checkbox"]:enabled'
				)
				?.focus();
			if (form) shakeInvalid(form);
			return;
		}
		const ws = workspaceID;
		const editing = base;
		const input = {
			...$state.snapshot(choices),
			ask_first: asks,
			only_tag: plainTag(choices.only_tag),
			skip_phrase: choices.skip_phrase.trim()
		};
		kept = false;
		await runScopedMutation({
			context: m.common_save_failed(),
			isCurrent: () => open && ws === workspaceID && base?.id === editing?.id,
			setBusy: (busy) => (saving = busy),
			setError: (message) => (error = message),
			run: async () => {
				try {
					return await (editing ? updateCopyRule(ws, editing, input) : createCopyRule(ws, input));
				} catch (cause) {
					if (editing && errorStatus(cause) === 409) await catchUp(editing);
					throw cause;
				}
			},
			onSuccess: () => {
				open = false;
			}
		});
	}
</script>

<Panel.Root bind:open onBeforeClose={mayClose}>
	<Panel.Content>
		<Panel.Header title={rule ? copyRuleName(rule, accounts) : m.copies_title()} />
		<form
			bind:this={form}
			class="contents"
			novalidate
			onsubmit={(event) => {
				event.preventDefault();
				void save();
			}}
		>
			<Panel.Body>
				<!-- A fieldset that is the grid itself keeps an old height when a row joins, and the accounts vanish. -->
				<fieldset disabled={saving} class="min-w-0">
					<div class="grid grid-cols-1 gap-5">
						<FormField
							id="copy-from"
							label={m.common_from()}
							error={fromError}
							touched={submitted}
							description={origin?.metered
								? m.copies_metered()
								: origin?.typical === 'hours'
									? m.copies_hours()
									: undefined}
						>
							{#snippet children({ id, describedBy, invalid })}
								<AppSelect
									{id}
									value={choices.origin_account_id}
									options={sources}
									placeholder={m.copies_choose_from()}
									contentClass="max-w-(--bits-select-anchor-width)"
									ariaDescribedBy={describedBy}
									ariaInvalid={invalid}
									onValueChange={copyFrom}
								/>
							{/snippet}
						</FormField>

						<div role="group" aria-labelledby="copy-to" class="min-w-0 space-y-2" data-copy-to>
							<p id="copy-to" class="text-sm font-medium">{m.media_to()}</p>
							<AccountPickerList
								accounts={destinations}
								columns="single"
								searchText={(account) =>
									`${accountName(account)} ${account.account_username} ${getPlatformName(account.platform)}`}
							>
								{#snippet children(account)}
									<AccountPickerRow
										name={accountName(account)}
										platform={account.platform}
										avatarUrl={account.account_avatar_url}
										selected={choices.destination_account_ids.includes(account.id)}
										onToggle={() => toggleDestination(account.id)}
									/>
								{/snippet}
							</AccountPickerList>
							<FieldFeedback id="copy-to-error" error={toError} touched={submitted} />
						</div>

						{#if sentence}
							<div class="space-y-3 rounded-lg bg-muted p-4 text-sm">
								<CopyFlow
									from={choices.origin_account_id}
									to={choices.destination_account_ids}
									{accounts}
								/>
								<p class="font-medium wrap-anywhere" aria-live="polite">{sentence}</p>
								{#if !rule}<p class="text-muted-foreground">{m.copies_double()}</p>{/if}
							</div>
						{/if}

						<!-- What a network does not say decides this choice, so it is not tucked away. -->
						{#if origin?.note}{@render mode()}{/if}

						<Disclosure summary={m.common_more_options()} description={chosenOptions}>
							<div class="grid grid-cols-1 gap-5 pt-1">
								{#if !origin?.note}{@render mode()}{/if}
								<FormField
									id="copy-wait"
									label={m.copies_wait()}
									description={m.copies_wait_hint()}
								>
									{#snippet children({ id, describedBy })}
										<AppSelect
											{id}
											value={String(choices.delay_minutes)}
											options={WAITS.map((minutes) => ({
												value: String(minutes),
												label: waitLabel(minutes)
											}))}
											ariaDescribedBy={describedBy}
											onValueChange={(value) =>
												(choices.delay_minutes =
													WAITS.find((minutes) => String(minutes) === value) ?? 0)}
										/>
									{/snippet}
								</FormField>
								<FormField id="copy-tag" label={m.copies_tag()} description={m.copies_tag_hint()}>
									{#snippet children({ id, describedBy })}
										<Input
											{id}
											dir="auto"
											maxlength={100}
											autocapitalize="none"
											autocomplete="off"
											spellcheck={false}
											placeholder={m.common_optional()}
											bind:value={choices.only_tag}
											aria-describedby={describedBy}
										/>
									{/snippet}
								</FormField>
								<FormField
									id="copy-skip"
									label={m.copies_skip()}
									description={m.copies_skip_hint()}
								>
									{#snippet children({ id, describedBy })}
										<Input
											{id}
											dir="auto"
											maxlength={100}
											autocomplete="off"
											placeholder={m.common_optional()}
											bind:value={choices.skip_phrase}
											aria-describedby={describedBy}
										/>
									{/snippet}
								</FormField>
							</div>
						</Disclosure>
					</div>
				</fieldset>
			</Panel.Body>
			<Panel.Footer>
				{#if error}
					<InlineNotice class="basis-full" tone="error">
						<p>{error}</p>
						{#if kept}<p>{m.copies_conflict_kept()}</p>{/if}
					</InlineNotice>
				{/if}
				<Panel.Close>
					{#snippet child({ props })}
						<Button {...props} type="button" variant="outline" disabled={saving}>
							{m.common_cancel()}
						</Button>
					{/snippet}
				</Panel.Close>
				<AsyncActionButton
					type="submit"
					intent="primary"
					state={saving ? 'pending' : 'idle'}
					label={rule ? m.common_save() : m.copies_start()}
				/>
			</Panel.Footer>
		</form>
	</Panel.Content>
</Panel.Root>

{#snippet mode()}
	<div class="space-y-2">
		<p class="text-sm font-medium">{m.copies_mode()}</p>
		<SegmentedControl
			label={m.copies_mode()}
			fill
			value={asks ? 'ask' : 'auto'}
			options={[
				{ value: 'auto', label: m.copies_mode_auto(), disabled: origin?.review_required },
				{ value: 'ask', label: m.copies_mode_ask() }
			]}
			onchange={(value) => (choices.ask_first = value === 'ask')}
		/>
		{#if origin?.note && (origin.review_required || !asks)}
			<p class="text-ui-start text-xs leading-5 text-muted-foreground" dir="auto">{origin.note}</p>
		{:else if asks}
			<p class="text-xs leading-5 text-muted-foreground">{m.copies_mode_ask_hint()}</p>
		{/if}
	</div>
{/snippet}
