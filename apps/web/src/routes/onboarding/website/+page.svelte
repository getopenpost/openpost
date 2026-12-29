<script lang="ts">
	import FounderNote from '#lib/components/founder-note.svelte';
	import { onDestroy, onMount } from 'svelte';
	import { get } from 'svelte/store';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import FormField from '#lib/components/form-field.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import Logo from '#lib/components/Logo.svelte';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { safeSameOriginRedirect } from '#lib/redirects.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import { websiteAddress } from '#lib/website-start/address.ts';
	import BrandFindings from '#lib/website-start/brand-findings.svelte';
	import FirstPosts from '#lib/website-start/first-posts.svelte';
	import { websiteStartSaver } from '#lib/website-start/save.ts';
	import { WebsiteStart } from '#lib/website-start/start.svelte.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';

	let start = $state.raw<WebsiteStart | null>(null);
	let save: ReturnType<typeof websiteStartSaver> | null = null;
	let loadError = $state('');
	let address = $state('');
	let touched = $state(false);
	let saving = $state(false);
	let saveError = $state('');
	let active = true;

	const fromBrand = $derived(page.url.searchParams.get('from') === 'brand');
	const addressError = $derived(websiteAddress(address) ? '' : m.website_start_invalid());
	const status = $derived.by(() => {
		if (start?.phase !== 'reading') return '';
		if (!start.has('page')) return m.website_start_step_open();
		if (!start.has('logo') || !start.has('colors') || !start.has('fonts'))
			return m.website_start_step_looks();
		if (!start.has('pages')) return m.website_start_step_pages();
		if (!start.has('voice')) return m.website_start_step_voice();
		return start.written ? m.website_start_step_posts() : m.website_start_step_lines();
	});

	/** Where the person was going before this page. A new workspace starts on Today, with its first steps. */
	function destination(): string {
		return fromBrand ? '/settings?tab=brand' : safeSameOriginRedirect(page.url, '/today');
	}

	async function open() {
		loadError = '';
		try {
			await workspaceCtx.initialize();
		} catch (cause) {
			loadError = toUserMessage(cause, m.workspace_load_failed());
			return;
		}
		if (!active) return;
		const workspace = workspaceCtx.currentWorkspace;
		if (!workspace) {
			await goto(resolveAppPath('/onboarding'), { replaceState: true });
			return;
		}
		const asked = websiteAddress(page.url.searchParams.get('site') ?? '');
		const reading = new WebsiteStart(workspace.id);
		save = websiteStartSaver(workspace.id, reading);
		address = asked;
		start = reading;
		if (!reading.restore(asked) && asked) void reading.read(asked);
	}

	onMount(() =>
		auth.subscribe((state) => {
			if (state.isLoading || start) return;
			if (state.isAuthenticated) void open();
			else
				void goto(
					resolveAppPath(
						`/login?redirect=${encodeURIComponent(`${page.url.pathname}${page.url.search}`)}`
					)
				);
		})
	);

	onDestroy(() => {
		active = false;
		start?.keep();
		start?.cancel();
	});

	// Findings and edits survive a reload. Typing waits for a pause before it is written down.
	$effect(() => {
		if (!start?.found.page) return;
		const reading = start;
		$state.snapshot(reading.found);
		const pause = setTimeout(() => reading.keep(), 300);
		return () => clearTimeout(pause);
	});

	function readAddress(event: SubmitEvent) {
		event.preventDefault();
		touched = true;
		const asked = websiteAddress(address);
		if (asked) void start?.read(asked);
	}

	async function leave() {
		start?.cancel();
		await goto(resolveAppPath(destination()));
	}

	async function keepAll() {
		if (!start || !save || saving) return;
		saving = true;
		saveError = '';
		const actorID = get(auth).user?.id;
		try {
			const { drafts } = await save();
			if (!active || get(auth).user?.id !== actorID) return;
			start.forget();
			const target = destination();
			start = null;
			await goto(resolveAppPath(target));
			showToast(drafts ? m.website_start_saved() : m.compose_changes_saved(), 'success');
		} catch (cause) {
			saveError = toUserMessage(cause, m.website_start_save_failed());
		} finally {
			saving = false;
		}
	}

	/** Touch keyboards would cover the form, so only a pointer device starts in the field. */
	function focusForTyping(field: HTMLElement) {
		if (window.matchMedia('(pointer: fine)').matches) field.focus({ preventScroll: true });
	}
</script>

<!-- A reload can come before the pause above is over. -->
<svelte:window onpagehide={() => start?.keep()} />

<svelte:head>
	<title>{appBranding.title(m.website_start_title())}</title>
</svelte:head>

{#if !start || start.phase === 'ask' || start.phase === 'failed'}
	<StandaloneShell
		title={m.website_start_title()}
		description={m.website_start_ask_body()}
		loading={!start && !loadError}
		loadingLabel={m.common_loading()}
	>
		{#if loadError}
			<InlineNotice tone="error" message={loadError}>
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={() => void open()}>{m.common_retry()}</Button
					>
				{/snippet}
			</InlineNotice>
		{:else}
			<form class="space-y-5" onsubmit={readAddress} novalidate>
				{#if start?.failure}
					<InlineNotice tone="warning" message={start.failure} />
				{/if}
				<FormField id="website" label={m.website_start_field()} error={addressError} {touched}>
					{#snippet children({ id, describedBy, invalid })}
						<Input
							{id}
							aria-describedby={describedBy}
							aria-invalid={invalid}
							bind:value={address}
							type="text"
							inputmode="url"
							autocomplete="url"
							autocapitalize="none"
							spellcheck={false}
							dir="ltr"
							maxlength={2000}
							placeholder={m.website_start_placeholder()}
							{@attach focusForTyping}
						/>
					{/snippet}
				</FormField>
				<div class="grid gap-2">
					<Button type="submit" size="lg">
						{start?.failure && address === start.found.address
							? m.common_retry()
							: m.website_start_read()}
					</Button>
					<Button type="button" variant="ghost" size="lg" onclick={() => void leave()}>
						{fromBrand ? m.common_cancel() : m.website_start_without()}
					</Button>
				</div>
			</form>
		{/if}
		<FounderNote compact />
	</StandaloneShell>
{:else}
	{@const reading = start.phase === 'reading'}
	<div class="flex min-h-dvh flex-col bg-background text-foreground">
		<header
			class="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-2 max-xl:pe-20 sm:px-6 max-xl:sm:pe-20"
		>
			<Logo width={36} height={28} />
			<Button
				variant="ghost"
				multiline
				class="min-w-0 shrink wrap-anywhere"
				onclick={() => void leave()}
				disabled={saving}
			>
				{fromBrand ? m.common_cancel() : m.website_start_without()}
			</Button>
		</header>
		<main
			class="mx-auto w-full max-w-5xl flex-1 px-4 pt-4 pb-10 sm:px-6 lg:pt-8"
			aria-busy={reading}
		>
			<h1 data-theme-type="title" data-app-title class="text-balance wrap-anywhere">
				{reading ? m.website_start_reading({ host: start.host }) : m.website_start_heading()}
			</h1>
			<p class="mt-1 mb-6 min-h-5 text-sm/5 text-muted-foreground lg:mb-8" role="status">
				{reading
					? status
					: start.found.complete
						? m.website_start_subheading()
						: m.website_start_interrupted()}
			</p>
			<div
				class="grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[21rem_minmax(0,1fr)] lg:items-start lg:gap-12"
			>
				<BrandFindings {start} />
				<FirstPosts {start} />
			</div>
			<FounderNote compact />
		</main>
		<div
			class="sticky bottom-0 z-10 border-t bg-background pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
		>
			<div class="mx-auto grid w-full max-w-5xl gap-2 px-4 sm:px-6">
				{#if saveError}<InlineNotice tone="error" message={saveError} />{/if}
				<div class="flex flex-wrap items-center justify-end gap-2">
					{#if reading}
						<Button variant="outline" size="lg" onclick={() => start?.stop()}>
							{m.website_start_stop()}
						</Button>
					{:else}
						<Button variant="ghost" size="lg" disabled={saving} onclick={() => start?.ask()}>
							{m.website_start_other()}
						</Button>
						<Button size="lg" disabled={saving} onclick={() => void keepAll()}>
							{#if saving}<ProtectedIcon
									icon="loading"
									class="size-4 animate-spin motion-reduce:animate-none"
								/>{/if}
							{saving ? m.common_saving() : m.website_start_confirm()}
						</Button>
					{/if}
				</div>
			</div>
		</div>
	</div>
{/if}
