<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { writeThemeFile } from '@openpost/ui/themes/transfer';
	import { toast } from 'svelte-sonner';
	import { draft } from '#lib/theme/draft.svelte.ts';
	import {
		HOSTED,
		openPostLink,
		ownServer,
		rememberServer,
		shareLink,
		webOrigin
	} from '#lib/theme/links.ts';

	/** Takes the finished theme to a workspace: by link, or as a file when it carries fonts. */
	let { open = $bindable(false) }: { open?: boolean } = $props();

	let server = $state(HOSTED);
	let changing = $state(false);
	let address = $state('');
	let wrongAddress = $state(false);
	let link = $state('');
	let manual = $state('');
	let attempt = 0;

	const theme = $derived(draft.theme);
	const home = $derived(draft.home);
	const origin = $derived(home?.origin ?? server);
	const host = $derived(new URL(origin).host);
	const carriesFonts = $derived(draft.file().fonts.length > 0);

	$effect(() => {
		if (!open) return;
		wrongAddress = false;
		server = ownServer();
		changing = false;
	});

	// Ready before the click, so the browser does not take the new tab for a pop-up.
	$effect(() => {
		attempt++;
		manual = '';
		link = '';
		if (!open || carriesFonts) return;
		let current = true;
		void openPostLink(theme, origin, home?.themeID)
			.then((next) => {
				if (current) link = next;
			})
			.catch(() => {
				if (current) toast.error('Could not create a link. Download the theme instead.');
			});
		return () => (current = false);
	});

	function rename(event: Event & { currentTarget: HTMLInputElement }) {
		const name = event.currentTarget.value.trim();
		if (name) draft.change({ ...theme, name });
		else event.currentTarget.value = theme.name;
	}

	function changeServer(event: SubmitEvent) {
		event.preventDefault();
		const next = webOrigin(address);
		wrongAddress = !next;
		if (!next) return;
		server = next;
		rememberServer(next);
		changing = false;
	}

	async function copy() {
		const current = ++attempt;
		let url = '';
		try {
			url = await shareLink(theme);
			if (current !== attempt) return;
			await navigator.clipboard.writeText(url);
			if (current !== attempt) return;
			manual = '';
			toast.success('Link copied');
		} catch {
			if (current !== attempt) return;
			if (url) manual = url;
			else toast.error('Could not create a link. Download the theme instead.');
		}
	}

	function download() {
		const file = new Blob([writeThemeFile(draft.file())], { type: 'application/json' });
		const anchor = document.createElement('a');
		anchor.href = URL.createObjectURL(file);
		const name = theme.name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-|-$/g, '');
		anchor.download = `${name || 'theme'}.openpost-theme.json`;
		anchor.click();
		setTimeout(() => URL.revokeObjectURL(anchor.href), 10_000);
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>{home ? 'Save to OpenPost' : 'Use in OpenPost'}</Dialog.Title>
			<Dialog.Description>
				{#if carriesFonts}
					A link cannot carry your own fonts. Download the theme, then choose Import theme in
					Settings, Theme.
				{:else}
					Settings opens with this theme, and you decide there where to use it.
				{/if}
			</Dialog.Description>
		</Dialog.Header>

		<div class="grid gap-1.5">
			<Label for="theme-name">Name</Label>
			<Input id="theme-name" value={theme.name} maxlength={80} onchange={rename} />
		</div>

		{#if carriesFonts}
			<Button onclick={download}><ThemeIcon role="download" />Download theme</Button>
			<Button
				variant="outline"
				href="{origin}/settings?tab=appearance"
				target="_blank"
				rel="noreferrer"
			>
				Open settings<ThemeIcon role="external-link" />
			</Button>
		{:else}
			<Button
				href={link || undefined}
				disabled={!link}
				target="_blank"
				rel="noreferrer"
				class="max-w-full min-w-0"
				onclick={() => (open = false)}
			>
				<span class="truncate">Open <bdi>{host}</bdi></span><ThemeIcon role="external-link" />
			</Button>
			<div class="flex flex-wrap gap-2 [&>button]:flex-1">
				<Button variant="outline" onclick={copy}><ThemeIcon role="link" />Copy link</Button>
				<Button variant="outline" onclick={download}><ThemeIcon role="download" />Download</Button>
			</div>
			{#if manual}
				<div class="grid min-w-0 gap-1.5">
					<Label for="manual-link">Copy this link manually</Label>
					<Input
						id="manual-link"
						dir="ltr"
						readonly
						value={manual}
						onfocus={(event) => event.currentTarget.select()}
					/>
				</div>
			{/if}
		{/if}

		{#if !home}
			{#if changing}
				<form class="grid gap-1.5" onsubmit={changeServer}>
					<Label for="server-address">Your server</Label>
					<div class="flex gap-2">
						<Input
							id="server-address"
							type="text"
							inputmode="url"
							dir="ltr"
							placeholder="openpost.example.com"
							bind:value={address}
							aria-invalid={wrongAddress || undefined}
							oninput={() => (wrongAddress = false)}
						/>
						<Button type="submit" variant="outline">Use</Button>
					</div>
					{#if wrongAddress}
						<p class="text-xs text-destructive" role="alert">Enter a web address.</p>
					{/if}
				</form>
			{:else}
				<Button
					variant="link"
					size="sm"
					class="justify-self-start px-0 text-muted-foreground"
					onclick={() => {
						wrongAddress = false;
						address = server === HOSTED ? '' : server;
						changing = true;
					}}
				>
					{server === HOSTED ? 'I run my own OpenPost' : 'Use another server'}
				</Button>
			{/if}
		{/if}
	</Dialog.Content>
</Dialog.Root>
