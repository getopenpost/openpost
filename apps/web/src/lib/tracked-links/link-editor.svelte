<script lang="ts">
	import AppSelect from '#lib/components/app-select.svelte';
	import FormField from '#lib/components/form-field.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import AsyncActionButton from '#lib/components/async-action-button.svelte';
	import { Button } from '@openpost/ui/components/button';
	import * as Panel from '@openpost/ui/components/panel';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { shakeInvalid } from '@openpost/ui/motion';
	import { m } from '#lib/paraglide/messages.js';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import { runScopedMutation } from '#lib/query/run-mutation.ts';
	import { onDestroy, tick, untrack } from 'svelte';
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
		/** What a new link starts from, such as an address already pasted beside the list. */
		start?: string;
		onsaved?: (link: TrackedLink, created: boolean) => void;
		/** Opens domain setup above this panel, so the typed link is kept. */
		onmanagedomains?: () => void;
	}

	let {
		open = $bindable(false),
		workspaceId,
		library,
		link,
		start = '',
		onsaved,
		onmanagedomains
	}: Props = $props();

	type Part = 'organize' | 'utm' | 'expiry' | 'switch' | 'split';

	const changes = getOptionalUnsavedChanges();
	const changesKey = `tracked-link-${crypto.randomUUID()}`;

	let form = $state<HTMLFormElement | null>(null);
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
	/** Optional parts of the link the person asked for, or that it already uses. */
	let shown = $state<Part[]>([]);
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
		splits.every((split) => parseDestination(split.url) && validWeight(split.weight)) &&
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

	const tagged = $derived(Object.values(utm).some((value) => value.trim()));

	/** Parts that can still be added. A link either changes later or splits, never both. */
	const available = $derived(
		(
			[
				{ part: 'organize', label: m.links_organize() },
				{ part: 'utm', label: m.links_utm(), routes: true },
				{ part: 'expiry', label: m.settings_token_expiry() },
				{ part: 'switch', label: m.links_switch_add(), routes: true, not: 'split' },
				{ part: 'split', label: m.links_split(), routes: true, not: 'switch' }
			] satisfies { part: Part; label: string; routes?: boolean; not?: Part }[]
		).filter(
			(option: { part: Part; routes?: boolean; not?: Part }) =>
				!shown.includes(option.part) &&
				!(option.routes && link?.locked) &&
				!(option.not && shown.includes(option.not))
		)
	);

	const written = $derived(
		JSON.stringify([
			destination.trim(),
			slug.trim(),
			title,
			campaign,
			tags,
			utm,
			expires,
			switchAt,
			nextDestination,
			splits.length ? [mainWeight, splits.map(({ url, weight }) => [url, weight])] : []
		])
	);
	let saved = $state('');
	const dirty = $derived(open && written !== saved);

	$effect(() => {
		changes?.set(changesKey, dirty, link ? m.links_unsaved_edit() : m.links_unsaved_new());
	});
	onDestroy(() => changes?.clear(changesKey));

	function mayClose() {
		if (saving) return false;
		return dirty && changes ? changes.confirmDiscard('navigation', changesKey) : true;
	}

	const newSplit = () => ({ id: crypto.randomUUID(), url: '', weight: 50 });

	async function add(part: Part) {
		shown.push(part);
		if (part === 'split' && splits.length === 0) splits = [newSplit()];
		await tick();
		const section = form?.querySelector<HTMLElement>(`[data-part="${part}"]`);
		section
			?.querySelector<HTMLElement>(part === 'split' ? 'input[type="url"]' : 'input')
			?.focus({ preventScroll: true });
		section?.scrollIntoView({ block: 'nearest' });
	}

	/** Takes a part away together with what was typed in it. */
	async function remove(part: Part) {
		shown = shown.filter((item) => item !== part);
		if (part === 'organize') campaign = tags = '';
		else if (part === 'utm') {
			utm = emptyUTM();
			destination = applyUTM(destination, utm);
		} else if (part === 'expiry') expires = '';
		else if (part === 'switch') switchAt = nextDestination = '';
		else splits = [];
		await tick();
		form?.querySelector<HTMLElement>(`[data-add="${part}"]`)?.focus();
	}

	function removeSplit(id: string) {
		if (splits.length === 1) void remove('split');
		else splits = splits.filter((item) => item.id !== id);
	}

	function reset() {
		const main = link?.targets?.find((target) => target.url === link?.destination);
		destination = link?.destination ?? start;
		domain = link?.domain ?? choices[0]?.hostname ?? '';
		slug = '';
		title = link?.title ?? '';
		campaign = link?.campaign ?? '';
		tags = link?.tags.join(', ') ?? '';
		utm = destination ? readUTM(destination) : emptyUTM();
		expires = toLocalInput(link?.expires_at);
		switchAt = toLocalInput(link?.switch_at);
		nextDestination = link?.next_destination ?? '';
		mainWeight = main?.weight ?? 50;
		splits = (link?.targets ?? [])
			.filter((target) => target !== main)
			.map((target) => ({ id: crypto.randomUUID(), ...target }));
		shown = [
			...(campaign || tags ? (['organize'] as const) : []),
			...(Object.values(utm).some(Boolean) && !link?.locked ? (['utm'] as const) : []),
			...(expires ? (['expiry'] as const) : []),
			...((switchAt || nextDestination) && !link?.locked ? (['switch'] as const) : []),
			...(splits.length && !link?.locked ? (['split'] as const) : [])
		];
		saved = written;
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
	// Domain setup can disable the selected host while this panel stays open.
	$effect(() => {
		if (!open || link || !library || selectedDomain) return;
		domain = choices[0]?.hostname ?? '';
		slug = '';
	});

	/** Typing or pasting a destination that already carries UTM values fills the fields. */
	function destinationChanged() {
		utm = readUTM(destination);
		if (tagged && !shown.includes('utm')) shown.push('utm');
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
		if (saving || limitReached || (!link && !selectedDomain)) return;
		if (routingError || slugError) {
			await tick();
			if (!form) return;
			form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
			shakeInvalid(form);
			return;
		}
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

{#snippet removePart(part: Part, label: string)}
	<Button
		type="button"
		variant="ghost"
		size="icon-sm"
		class="absolute -end-1.5 -top-1.5 [@media(pointer:coarse)]:-end-2.5 [@media(pointer:coarse)]:-top-3 [@media(pointer:coarse)]:size-11"
		aria-label={m.media_upload_remove({ name: label })}
		onclick={() => remove(part)}
	>
		<ThemeIcon role="close" class="size-3.5" />
	</Button>
{/snippet}

{#snippet address()}
	<bdi class="break-all" dir="ltr">{link ? shortLabel(link) : ''}</bdi>
{/snippet}

<Panel.Root bind:open onBeforeClose={mayClose}>
	<Panel.Content>
		<LinkStage
			domain={link?.domain ?? domain}
			ending={link?.slug ?? customEnding}
			{stops}
			{tagged}
		/>
		<Panel.Header
			title={link ? m.links_edit() : m.links_new()}
			description={link ? address : undefined}
		/>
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
				<fieldset disabled={saving} class="grid min-w-0 gap-5">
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

					{#if !link && choices.length}
						<div class="grid gap-1">
							{#if choices.length > 1}
								<div class={['grid gap-4', !selectedDomain?.shared && 'sm:grid-cols-2']}>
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
									{#if selectedDomain && !selectedDomain.shared}{@render endingField()}{/if}
								</div>
								{@render domainSetup()}
							{:else}
								<div class="flex flex-wrap items-center justify-between gap-x-4">
									<p class="flex min-w-0 items-center gap-1.5 text-sm">
										<ThemeIcon role="link" class="size-4 shrink-0 text-muted-foreground" />
										<span class="sr-only">{m.links_domain_label()}</span>
										<bdi class="wrap-anywhere" dir="ltr">{choices[0].hostname}</bdi>
									</p>
									{@render domainSetup()}
								</div>
								{#if !choices[0].shared}{@render endingField()}{/if}
							{/if}
						</div>
					{:else if !link}{@render domainSetup()}{/if}

					<FormField id="link-title" label={m.workflows_sample_title()}>
						{#snippet children({ id })}
							<Input {id} maxlength={200} placeholder={m.common_optional()} bind:value={title} />
						{/snippet}
					</FormField>

					{#if shown.includes('organize')}
						<div class="part grid gap-4 sm:grid-cols-2" data-part="organize">
							{@render removePart('organize', m.links_organize())}
							<FormField id="link-campaign" label={m.workflows_utm_campaign()}>
								{#snippet children({ id })}
									<Input {id} maxlength={100} bind:value={campaign} />
								{/snippet}
							</FormField>
							<FormField id="link-tags" label={m.common_tags()}>
								{#snippet children({ id })}
									<Input {id} placeholder={m.links_tags_placeholder()} bind:value={tags} />
								{/snippet}
							</FormField>
						</div>
					{/if}

					{#if shown.includes('utm')}
						<fieldset class="part grid gap-3" data-part="utm">
							{@render removePart('utm', m.links_utm())}
							<legend class="sr-only">{m.links_utm()}</legend>
							<p class="text-sm font-medium" aria-hidden="true">{m.links_utm()}</p>
							<div class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2">
								{#each UTM_FIELDS as field (field)}
									<Label for={`link-utm-${field}`} class="font-normal text-muted-foreground">
										{utmLabels[field]()}
									</Label>
									<Input
										id={`link-utm-${field}`}
										autocapitalize="none"
										autocomplete="off"
										bind:value={utm[field]}
									/>
								{/each}
							</div>
							{#if parseDestination(destination) && tagged}
								<p class="text-xs break-all text-muted-foreground" dir="ltr">
									{applyUTM(destination, utm)}
								</p>
							{/if}
						</fieldset>
					{/if}

					{#if shown.includes('expiry')}
						<div class="part" data-part="expiry">
							{@render removePart('expiry', m.settings_token_expiry())}
							<FormField id="link-expires" label={m.settings_expires()}>
								{#snippet children({ id })}
									<Input {id} type="datetime-local" bind:value={expires} />
								{/snippet}
							</FormField>
						</div>
					{/if}

					{#if shown.includes('switch')}
						<fieldset class="part grid gap-4" data-part="switch">
							{@render removePart('switch', m.links_switch_add())}
							<legend class="sr-only">{m.links_switch_add()}</legend>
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
										inputmode="url"
										dir="ltr"
										placeholder="https://"
										bind:value={nextDestination}
										aria-describedby={describedBy}
										aria-invalid={invalid}
									/>
								{/snippet}
							</FormField>
						</fieldset>
					{/if}

					{#if shown.includes('split')}
						<fieldset class="part grid gap-3" data-part="split">
							{@render removePart('split', m.links_split())}
							<legend class="sr-only">{m.links_split()}</legend>
							<p class="text-sm font-medium" aria-hidden="true">{m.links_split()}</p>
							<div class="flex items-center gap-2">
								<p class="min-w-0 flex-1 truncate text-sm">{m.links_split_main()}</p>
								<Input
									type="number"
									min="1"
									max="100"
									class="w-20"
									aria-label={m.links_split_weight({ name: m.links_split_main() })}
									aria-invalid={(submitted && !validWeight(mainWeight)) || undefined}
									bind:value={mainWeight}
								/>
								<span class="-me-1.5 w-9 shrink-0"></span>
							</div>
							{#each splits as split, index (split.id)}
								{@const name = m.links_split_url({ number: index + 2 })}
								<div class="flex items-center gap-2">
									<Input
										type="url"
										inputmode="url"
										dir="ltr"
										class="min-w-0 flex-1"
										placeholder="https://"
										aria-label={name}
										aria-invalid={(submitted && !parseDestination(split.url)) || undefined}
										bind:value={split.url}
									/>
									<Input
										type="number"
										min="1"
										max="100"
										class="w-20"
										aria-label={m.links_split_weight({ name })}
										aria-invalid={(submitted && !validWeight(split.weight)) || undefined}
										bind:value={split.weight}
									/>
									<Button
										type="button"
										variant="ghost"
										size="icon"
										class="-me-1.5 w-9 shrink-0"
										aria-label={m.media_upload_remove({ name })}
										onclick={() => removeSplit(split.id)}
									>
										<ThemeIcon role="remove" class="size-4" />
									</Button>
								</div>
							{/each}
							{#if submitted && splitError}
								<p class="text-sm text-destructive" role="alert">{splitError}</p>
							{/if}
							<Button
								type="button"
								variant="outline"
								size="sm"
								class="justify-self-start"
								disabled={splits.length >= 9}
								onclick={() => (splits = [...splits, newSplit()])}
							>
								<ThemeIcon role="add" class="size-4" />
								{m.links_add_destination()}
							</Button>
						</fieldset>
					{/if}

					{#if available.length}
						<div
							class="-mx-2 flex flex-wrap gap-x-1"
							role="group"
							aria-label={m.common_more_options()}
						>
							{#each available as { part, label } (part)}
								<Button
									type="button"
									variant="ghost"
									size="sm"
									class="px-2 font-normal text-muted-foreground [@media(pointer:coarse)]:min-h-11"
									data-add={part}
									onclick={() => add(part)}
								>
									<ThemeIcon role="add" class="size-3.5" />
									{label}
								</Button>
							{/each}
						</div>
					{/if}
				</fieldset>
			</Panel.Body>
			<Panel.Footer>
				{#if error}<InlineNotice class="basis-full" tone="error" message={error} />{/if}
				{#if limitReached}
					<InlineNotice class="basis-full" tone="warning" message={m.links_limit_reached()} />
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
					disabled={limitReached || (!link && !selectedDomain)}
					label={link ? m.common_save() : m.links_create()}
				/>
			</Panel.Footer>
		</form>
	</Panel.Content>
</Panel.Root>

{#snippet endingField()}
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
{/snippet}

{#snippet domainSetup()}
	{#if onmanagedomains && library?.can_administer && library.cname}
		<Button
			type="button"
			variant="link"
			size="sm"
			class="justify-self-start px-0"
			disabled={saving}
			onclick={onmanagedomains}
		>
			{choices.some((choice) => !choice.shared) ? m.links_domains() : m.links_domain_use_own()}
		</Button>
	{/if}
{/snippet}

<style>
	.part {
		position: relative;
		transition:
			opacity 160ms ease-out,
			translate 220ms cubic-bezier(0.16, 1, 0.3, 1);
		@starting-style {
			opacity: 0;
			translate: 0 -0.375rem;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.part {
			transition: none;
		}
	}
</style>
