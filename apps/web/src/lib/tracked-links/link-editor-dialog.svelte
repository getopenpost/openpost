<script lang="ts">
	import AppSelect from '#lib/components/app-select.svelte';
	import Disclosure from '#lib/components/disclosure.svelte';
	import FormField from '#lib/components/form-field.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import AsyncActionButton from '#lib/components/async-action-button.svelte';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Input } from '@openpost/ui/components/input';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { runScopedMutation } from '#lib/query/run-mutation.ts';
	import { untrack } from 'svelte';
	import LinkStage from './link-stage.svelte';
	import {
		createLinks,
		updateLink,
		type TrackedLink,
		type TrackedLinkInput,
		type TrackedLinkLibrary
	} from '#lib/query/tracked-links.ts';
	import {
		domainChoices,
		fromLocalInput,
		linksRemaining,
		shortLabel,
		toLocalInput
	} from './format.ts';
	import {
		applyUTM,
		emptyUTM,
		parseDestination,
		readUTM,
		UTM_FIELDS,
		type UTMField
	} from './utm.ts';

	interface Props {
		open?: boolean;
		workspaceId: string;
		library?: TrackedLinkLibrary;
		/** The link to edit. Omit to create one. */
		link?: TrackedLink;
		onsaved?: (link: TrackedLink, created: boolean) => void;
		/** Opens domain setup above this dialog, so the typed link is kept. */
		onmanagedomains?: () => void;
	}

	let {
		open = $bindable(false),
		workspaceId,
		library,
		link,
		onsaved,
		onmanagedomains
	}: Props = $props();

	let destination = $state('');
	let domain = $state('');
	let slug = $state('');
	let title = $state('');
	let campaign = $state('');
	let tags = $state('');
	let utm = $state(emptyUTM());
	let expires = $state('');
	let switchAt = $state('');
	let nextDestination = $state('');
	let mainWeight = $state(50);
	let splits = $state<{ id: string; url: string; weight: number }[]>([]);
	let submitted = $state(false);
	let saving = $state(false);
	let error = $state('');
	let requestId = '';
	let requestBody = '';

	const choices = $derived(domainChoices(library));
	const selectedDomain = $derived(choices.find((choice) => choice.hostname === domain));
	const customEnding = $derived(
		!link && selectedDomain && !selectedDomain.shared ? slug.trim() : ''
	);
	const remaining = $derived(linksRemaining(library));
	const limitReached = $derived(!link && remaining === 0);
	const destinationError = $derived(
		parseDestination(destination) ? '' : m.links_destination_invalid()
	);
	const slugError = $derived(
		customEnding && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(customEnding)
			? m.links_slug_invalid()
			: ''
	);
	const switchError = $derived(
		Boolean(switchAt) === Boolean(nextDestination.trim()) &&
			(!nextDestination.trim() || parseDestination(nextDestination))
			? ''
			: m.links_switch_invalid()
	);
	const validWeight = (weight: number) => weight >= 1 && weight <= 100;
	const splitError = $derived(
		splits.length && (switchAt || nextDestination.trim())
			? m.links_split_or_switch()
			: splits.every((split) => parseDestination(split.url) && validWeight(split.weight)) &&
				  (splits.length === 0 || validWeight(mainWeight))
				? ''
				: m.links_split_invalid()
	);
	/** Every place this link sends people, for the drawing above the form. */
	const stops = $derived([
		{ url: destination, weight: splits.length ? mainWeight : undefined },
		...(splits.length
			? splits
			: nextDestination.trim() || switchAt
				? [{ url: nextDestination, later: true }]
				: [])
	]);
	const utmLabels = {
		source: m.workflows_utm_source,
		medium: m.workflows_utm_medium,
		campaign: m.workflows_utm_campaign,
		term: m.workflows_utm_term,
		content: m.workflows_utm_content
	} satisfies Record<UTMField, () => string>;

	function reset() {
		const main = link?.targets?.find((target) => target.url === link?.destination);
		destination = link?.destination ?? '';
		domain = link?.domain ?? choices[0]?.hostname ?? '';
		slug = '';
		title = link?.title ?? '';
		campaign = link?.campaign ?? '';
		tags = link?.tags.join(', ') ?? '';
		utm = link ? readUTM(link.destination) : emptyUTM();
		expires = toLocalInput(link?.expires_at);
		switchAt = toLocalInput(link?.switch_at);
		nextDestination = link?.next_destination ?? '';
		mainWeight = main?.weight ?? 50;
		splits = (link?.targets ?? [])
			.filter((target) => target !== main)
			.map((target) => ({ id: crypto.randomUUID(), ...target }));
		submitted = false;
		saving = false;
		error = '';
		requestId = crypto.randomUUID();
		requestBody = '';
	}

	// Each opening starts from the saved link; background refreshes never reset typing.
	$effect(() => {
		if (open) untrack(reset);
	});
	// Domain setup can disable the selected host while this dialog stays open.
	$effect(() => {
		if (!open || link || !library || selectedDomain) return;
		domain = choices[0]?.hostname ?? '';
		slug = '';
	});

	/** Typing or pasting a destination that already carries UTM values fills the fields. */
	function destinationChanged() {
		utm = readUTM(destination);
	}

	/** The picker drops seconds, so an untouched time keeps its saved value. */
	const pickedTime = (value: string, saved: string | undefined) =>
		value === toLocalInput(saved) ? saved : fromLocalInput(value);

	/** Where visitors go. A locked link must return its saved routing unchanged. */
	function routing(main: string) {
		if (link?.locked)
			return {
				switch_at: link.switch_at,
				next_destination: link.next_destination,
				targets: link.targets
			};
		return {
			switch_at: pickedTime(switchAt, link?.switch_at),
			next_destination: parseDestination(nextDestination)?.href,
			targets: splits.length
				? [
						{ url: main, weight: mainWeight },
						...splits.map((split) => ({
							url: parseDestination(split.url)?.href ?? split.url,
							weight: split.weight
						}))
					]
				: undefined
		};
	}

	function input(): TrackedLinkInput {
		const main = link?.locked ? link.destination : applyUTM(destination, utm);
		const customSlug = link ? link.slug : customEnding;
		return {
			destination: main,
			domain: domain || undefined,
			slug: customSlug || undefined,
			title: title.trim(),
			campaign: campaign.trim(),
			tags: [
				...new Set(
					tags
						.split(',')
						.map((tag) => tag.trim())
						.filter(Boolean)
				)
			],
			expires_at: pickedTime(expires, link?.expires_at),
			...routing(main)
		};
	}

	async function save() {
		submitted = true;
		const routingError = !link?.locked && (destinationError || switchError || splitError);
		if (saving || limitReached || routingError || slugError || (!link && !selectedDomain)) return;
		const body = input();
		const editing = link;
		const serialized = JSON.stringify(body);
		// A changed form is a new request; an unchanged retry must reconcile with the first one.
		if (requestBody && requestBody !== serialized) requestId = crypto.randomUUID();
		requestBody = serialized;
		await runScopedMutation({
			context: editing ? m.common_save_failed() : m.links_create_failed(),
			isCurrent: () => open,
			setBusy: (busy) => (saving = busy),
			setError: (message) => (error = message),
			run: async () => {
				if (editing)
					return updateLink(workspaceId, editing.id, {
						...body,
						revision: editing.revision,
						status: editing.status
					});
				const [created] = await createLinks(workspaceId, [body], requestId);
				if (!created) throw new Error(m.links_create_failed());
				return created;
			},
			onSuccess: (saved) => {
				open = false;
				onsaved?.(saved, !editing);
			}
		});
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		class="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-lg"
		showCloseButton={!saving}
		escapeKeydownBehavior={saving ? 'ignore' : 'close'}
		interactOutsideBehavior={saving ? 'ignore' : 'close'}
	>
		<LinkStage
			domain={link?.domain ?? domain}
			ending={link?.slug ?? customEnding}
			{stops}
			tagged={Object.values(utm).some((value) => value.trim())}
		/>
		<Dialog.Header>
			<Dialog.Title>{link ? m.links_edit() : m.links_new()}</Dialog.Title>
			{#if link}
				<Dialog.Description class="break-all" dir="ltr">{shortLabel(link)}</Dialog.Description>
			{/if}
		</Dialog.Header>
		<form
			class="flex min-h-0 flex-1 flex-col gap-4"
			novalidate
			onsubmit={(event) => {
				event.preventDefault();
				void save();
			}}
		>
			<div class="-mx-1 min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-1">
				<fieldset disabled={saving} class="min-w-0 space-y-4">
					<FormField
						id="link-destination"
						required={!link?.locked}
						label={m.links_destination()}
						error={destinationError}
						touched={submitted}
						description={link?.locked ? m.links_locked_reason() : undefined}
					>
						{#snippet children({ id, describedBy, invalid })}
							<Input
								{id}
								type="url"
								inputmode="url"
								dir="ltr"
								autocomplete="off"
								placeholder="https://"
								readonly={link?.locked}
								bind:value={destination}
								oninput={destinationChanged}
								aria-describedby={describedBy}
								aria-invalid={invalid}
							/>
						{/snippet}
					</FormField>

					{#if !link}
						<div class="space-y-2">
							{#if choices.length > 0}
								<div class={['grid gap-4', !selectedDomain?.shared && 'sm:grid-cols-2']}>
									{#if choices.length === 1}
										<div class="min-w-0 space-y-1">
											<p class="text-xs font-medium text-muted-foreground">
												{m.links_domain_label()}
											</p>
											<p class="flex items-center gap-1.5 text-sm font-medium">
												<ThemeIcon role="link" class="size-4 shrink-0 text-muted-foreground" /><bdi
													class="wrap-anywhere"
													dir="ltr">{choices[0].hostname}</bdi
												>
											</p>
										</div>
									{:else}
										<FormField id="link-domain" label={m.links_domain_label()}>
											{#snippet children({ id })}
												<AppSelect
													{id}
													bind:value={domain}
													options={choices.map(({ hostname }) => ({
														value: hostname,
														label: hostname
													}))}
												/>
											{/snippet}
										</FormField>
									{/if}
									{#if selectedDomain && !selectedDomain.shared}
										<FormField
											id="link-slug"
											label={m.links_ending()}
											error={slugError}
											touched={submitted || Boolean(slug)}
										>
											{#snippet children({ id, describedBy, invalid })}
												<Input
													{id}
													dir="ltr"
													autocomplete="off"
													autocapitalize="none"
													spellcheck={false}
													maxlength={100}
													placeholder={m.image_ai_automatic()}
													bind:value={slug}
													aria-describedby={describedBy}
													aria-invalid={invalid}
												/>
											{/snippet}
										</FormField>
									{/if}
								</div>
							{/if}
							{#if onmanagedomains && library?.can_administer && library.cname}
								<Button
									type="button"
									variant="link"
									size="sm"
									class="px-0"
									disabled={saving}
									onclick={onmanagedomains}
								>
									{choices.some((choice) => !choice.shared)
										? m.links_domains()
										: m.links_domain_use_own()}
								</Button>
							{/if}
						</div>
					{/if}
					<FormField id="link-title" label={m.workflows_sample_title()}>
						{#snippet children({ id })}
							<Input {id} maxlength={200} placeholder={m.common_optional()} bind:value={title} />
						{/snippet}
					</FormField>

					<div class="divide-y border-y">
						<Disclosure
							summary={m.links_organize()}
							open={Boolean(link?.campaign || link?.tags.length)}
						>
							<div class="grid gap-3 pb-3 sm:grid-cols-2">
								<FormField id="link-campaign" label={m.workflows_utm_campaign()}>
									{#snippet children({ id })}
										<Input
											{id}
											maxlength={100}
											placeholder={m.common_optional()}
											bind:value={campaign}
										/>
									{/snippet}
								</FormField>
								<FormField id="link-tags" label={m.common_tags()}>
									{#snippet children({ id })}
										<Input {id} placeholder={m.links_tags_placeholder()} bind:value={tags} />
									{/snippet}
								</FormField>
							</div>
						</Disclosure>
						{#if !link?.locked}
							<Disclosure
								summary={m.links_utm()}
								open={Object.values(link ? readUTM(link.destination) : {}).some(Boolean)}
							>
								<div class="grid gap-3 pb-3 sm:grid-cols-2">
									{#each UTM_FIELDS as field (field)}
										<FormField id={`link-utm-${field}`} label={utmLabels[field]()}>
											{#snippet children({ id })}
												<Input {id} autocapitalize="none" bind:value={utm[field]} />
											{/snippet}
										</FormField>
									{/each}
								</div>
								{#if parseDestination(destination) && Object.values(utm).some(Boolean)}
									<p class="pb-3 text-xs break-all text-muted-foreground" dir="ltr">
										{applyUTM(destination, utm)}
									</p>
								{/if}
							</Disclosure>
						{/if}

						<Disclosure
							summary={m.links_routing()}
							open={Boolean(link?.expires_at || link?.switch_at || link?.targets) ||
								(submitted && Boolean(switchError || splitError))}
						>
							<div class="space-y-4 pb-3">
								<FormField id="link-expires" label={m.settings_expires()}>
									{#snippet children({ id })}
										<Input {id} type="datetime-local" bind:value={expires} />
									{/snippet}
								</FormField>
								{#if !link?.locked}
									<fieldset class="space-y-4 border-t pt-4">
										<legend class="sr-only">{m.links_switch()}</legend>
										<FormField id="link-switch-at" label={m.links_switch()}>
											{#snippet children({ id })}
												<Input {id} type="datetime-local" bind:value={switchAt} />
											{/snippet}
										</FormField>
										<FormField
											id="link-next-destination"
											label={m.links_next_destination()}
											error={switchError}
											touched={submitted}
										>
											{#snippet children({ id, describedBy, invalid })}
												<Input
													{id}
													type="url"
													dir="ltr"
													placeholder="https://"
													bind:value={nextDestination}
													aria-describedby={describedBy}
													aria-invalid={invalid}
												/>
											{/snippet}
										</FormField>
									</fieldset>
									<fieldset class="space-y-3 border-t pt-4">
										<legend class="sr-only">{m.links_split()}</legend>
										<p class="text-sm font-medium" aria-hidden="true">{m.links_split()}</p>
										{#if splits.length}
											<div class="flex items-center gap-2">
												<p class="min-w-0 flex-1 truncate text-sm">{m.links_split_main()}</p>
												<Input
													type="number"
													min="1"
													max="100"
													class="w-20"
													aria-label={m.links_split_weight({ name: m.links_split_main() })}
													bind:value={mainWeight}
												/>
												<span class="w-9 shrink-0"></span>
											</div>
											{#each splits as split, index (split.id)}
												<div class="flex items-center gap-2">
													<Input
														type="url"
														dir="ltr"
														class="min-w-0 flex-1"
														placeholder="https://"
														aria-label={m.links_split_url({ number: index + 2 })}
														bind:value={split.url}
													/>
													<Input
														type="number"
														min="1"
														max="100"
														class="w-20"
														aria-label={m.links_split_weight({
															name: m.links_split_url({ number: index + 2 })
														})}
														bind:value={split.weight}
													/>
													<Button
														type="button"
														variant="ghost"
														size="icon"
														class="w-9 shrink-0"
														aria-label={m.common_remove()}
														onclick={() => (splits = splits.filter((item) => item.id !== split.id))}
													>
														<ThemeIcon role="remove" class="size-4" />
													</Button>
												</div>
											{/each}
											{#if submitted && splitError}
												<p class="text-sm text-destructive" role="alert">{splitError}</p>
											{/if}
										{/if}
										<Button
											type="button"
											variant="outline"
											size="sm"
											disabled={splits.length >= 9}
											onclick={() =>
												(splits = [...splits, { id: crypto.randomUUID(), url: '', weight: 50 }])}
										>
											<ThemeIcon role="add" class="size-4" />
											{m.links_add_destination()}
										</Button>
									</fieldset>
								{/if}
							</div>
						</Disclosure>
					</div>
				</fieldset>
			</div>
			{#if error}<InlineNotice tone="error" message={error} />{/if}
			{#if limitReached}<InlineNotice tone="warning" message={m.links_limit_reached()} />{/if}
			<Dialog.Footer class="shrink-0 flex-row flex-wrap justify-end">
				<Button type="button" variant="outline" disabled={saving} onclick={() => (open = false)}>
					{m.common_cancel()}
				</Button>
				<AsyncActionButton
					type="submit"
					intent="primary"
					state={saving ? 'pending' : 'idle'}
					disabled={limitReached || (!link && !selectedDomain)}
					label={link ? m.common_save() : m.links_create()}
				/>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
