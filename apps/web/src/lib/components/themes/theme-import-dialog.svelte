<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { onDestroy } from 'svelte';
	import * as Dialog from '@openpost/ui/components/dialog';
	import * as Select from '@openpost/ui/components/select';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import {
		readThemeText,
		ThemeFileError,
		withThemeFonts,
		type ThemeFile,
		type ThemeFileProblem,
		type ThemeManifest
	} from '@openpost/ui/themes/index';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import SettingSwitch from '#lib/components/setting-switch.svelte';
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { themeOrganizationThemeOptions } from '#lib/query/themes.ts';
	import { themeTryOn } from '#lib/themes/try-on.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import { organizationThemes } from './organization-theme-list.svelte.ts';
	import {
		assignWorkspaceTheme,
		importTheme,
		themeResourceIDs,
		themeResourceURL,
		type ThemeScope
	} from './theme-actions';
	import { themeUsage } from './theme-library-model';
	import ThemeThumbnail from './theme-thumbnail.svelte';
	import { UI_SITE } from './ui-site';

	export interface IncomingTheme {
		file: ThemeFile;
		/** The organization theme it was made from. */
		themeID?: string;
	}

	interface Props {
		open: boolean;
		/** A theme that arrived in the address, or nothing to ask for one. */
		incoming: IncomingTheme | undefined;
		scope: ThemeScope;
		workspaceName: string;
		/** This workspace may pick its own theme. */
		canUse: boolean;
		/** The theme this workspace wears now. */
		wornID: string | undefined;
	}

	let {
		open = $bindable(),
		incoming = $bindable(),
		scope,
		workspaceName,
		canUse,
		wornID
	}: Props = $props();

	const NEW = 'new';
	let link = $state('');
	let problem = $state('');
	let saving = $state(false);
	let input = $state<HTMLInputElement | null>(null);

	let name = $state('');
	let savedAs = $state(NEW);
	let allowed = $state(false);
	let use = $state(true);

	const themes = organizationThemes(
		() => scope,
		() => open
	);
	const target = $derived(themes.items.find(({ reference }) => reference.id === savedAs));
	const targetTheme = createQuery(() => ({
		...themeOrganizationThemeOptions(scope.workspaceID, scope.organizationID, savedAs),
		enabled: open && savedAs !== NEW
	}));
	const replaced = $derived(savedAs === NEW ? undefined : targetTheme.data);
	// A changed copy keeps the uploaded fonts of the theme it was made from.
	const homeID = $derived(
		themes.items.find(({ reference }) => reference.id === incoming?.themeID)?.reference.id ?? ''
	);
	const homeTheme = createQuery(() => ({
		...themeOrganizationThemeOptions(scope.workspaceID, scope.organizationID, homeID),
		enabled: open && Boolean(homeID)
	}));
	const known = $derived(themeResourceIDs(replaced, homeID ? homeTheme.data : undefined));
	const nameTaken = $derived(
		themes.items.some(
			(theme) => theme.reference.id !== savedAs && sameName(theme.name, name.trim())
		)
	);
	const alreadyWorn = $derived(savedAs !== NEW && savedAs === wornID);

	// Files that came along are read from memory until the theme is saved.
	const fontURLs = $derived(
		new Map(
			(incoming?.file.fonts ?? []).map(({ id, data }) => {
				const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
				return [id, URL.createObjectURL(new Blob([bytes], { type: 'font/woff2' }))] as const;
			})
		)
	);
	$effect(() => {
		const urls = fontURLs;
		return () => release(urls);
	});
	/** A theme that was just saved is shown from these until it has been read back. */
	function release(urls: Map<string, string>) {
		setTimeout(() => urls.forEach((url) => URL.revokeObjectURL(url)), 60_000);
	}
	// The ones the organization already holds are read once, then shown the same way.
	let heldURLs = $state.raw(new Map<string, string>());
	$effect(() => {
		const { organizationID } = scope;
		const theme = incoming?.file.theme;
		const wanted = [...(theme?.fonts ?? []), ...(theme?.assets ?? [])].filter(({ id }) =>
			known.has(id)
		);
		if (wanted.length === 0) return;
		let current = true;
		const urls = new Map<string, string>();
		void Promise.all(
			wanted.map(async ({ id }) => {
				const response = await fetch(themeResourceURL(organizationID, id));
				if (response.ok) urls.set(id, URL.createObjectURL(await response.blob()));
			})
		)
			// A preview without its font is still a preview. The saved theme keeps the font.
			.catch(() => undefined)
			.then(() => {
				if (current) heldURLs = urls;
			});
		return () => {
			current = false;
			release(urls);
		};
	});
	const address = (id: string) => (known.has(id) ? heldURLs.get(id) : fontURLs.get(id));

	let look = 0;
	const worn = $derived.by((): ThemeManifest | undefined => {
		if (!incoming) return undefined;
		const { theme } = incoming.file;
		const here = withThemeFonts(theme, ({ id }) => address(id) !== undefined);
		return {
			...here,
			id: 'import',
			revision: String(++look),
			fonts: here.fonts.map((font) => ({ ...font, sourceUrl: address(font.id)! })),
			assets: theme.assets
				.filter(({ id }) => address(id) !== undefined)
				.map((asset) => ({ ...asset, sourceUrl: address(asset.id)! }))
		};
	});
	const newFonts = $derived(
		families(incoming?.file.theme.fonts.filter(({ id }) => fontURLs.has(id) && !known.has(id)))
	);
	const missingFonts = $derived(
		families(incoming?.file.theme.fonts.filter(({ id }) => !fontURLs.has(id) && !known.has(id)))
	);

	function families(fonts: ThemeManifest['fonts'] = []) {
		return [...new Set(fonts.map(({ family }) => family))].join(', ');
	}

	function sameName(left: string, right: string) {
		return left.toLowerCase() === right.toLowerCase();
	}

	/** "My theme", or "My theme 2" when the organization already has one. */
	function freeName(wanted: string): string {
		const taken = (candidate: string) =>
			themes.items.some((theme) => sameName(theme.name, candidate));
		if (!taken(wanted)) return wanted;
		let count = 2;
		while (taken(`${wanted.slice(0, 76)} ${count}`)) count++;
		return `${wanted.slice(0, 76)} ${count}`;
	}

	// A theme that arrives starts over: the one it was made from is replaced, any other is new.
	let started: IncomingTheme | undefined;
	$effect(() => {
		const theme = incoming;
		if (!open || !theme || started === theme || themes.loading) return;
		started = theme;
		savedAs = homeID || NEW;
		name = homeID ? theme.file.theme.name : freeName(theme.file.theme.name);
		allowed = false;
		use = true;
	});

	// The app itself wears the theme, so the dialog and the page behind it are the preview.
	$effect(() => {
		if (open && worn) themeTryOn.show(scope.workspaceID, worn);
	});
	onDestroy(() => {
		if (themeTryOn.current?.manifest.id === 'import') themeTryOn.clear();
	});

	function close() {
		if (saving) return;
		open = false;
		if (themeTryOn.current?.manifest.id === 'import') themeTryOn.clear();
		started = undefined;
		incoming = undefined;
		link = '';
		problem = '';
	}

	function explain(cause: ThemeFileProblem) {
		if (cause === 'newer-version') return m.theme_import_newer();
		if (cause === 'too-large') return m.theme_import_too_large();
		if (cause === 'incomplete') return m.theme_import_damaged();
		return m.theme_import_not_a_theme();
	}

	async function take(source: string) {
		problem = '';
		try {
			const themeID = /[#&]id=([\w-]+)/.exec(source.trim())?.[1];
			incoming = { file: await readThemeText(source), themeID };
			link = '';
		} catch (error) {
			problem = explain(error instanceof ThemeFileError ? error.problem : 'not-a-theme');
		}
	}

	async function takeFile(file: File | undefined) {
		if (file) await take(await file.text());
		if (input) input.value = '';
	}

	async function save() {
		if (!incoming || !worn || saving) return;
		const { workspaceID } = scope;
		const shown = worn;
		const theme = { ...incoming.file.theme, name: name.trim() };
		const wear = alreadyWorn || (canUse && use);
		saving = true;
		problem = '';
		try {
			const reference = await importTheme(scope, { ...incoming.file, theme }, known, replaced);
			// The saved theme already looks like this. Keep it on until it has been read back.
			if (wear)
				themeTryOn.keep(workspaceID, {
					...shown,
					id: reference.id,
					revision: String(reference.version)
				});
			let message = m.theme_import_done({ theme: theme.name });
			if (wear && !alreadyWorn) {
				try {
					await assignWorkspaceTheme(scope, workspaceID, reference);
					message = m.theme_library_changed({ theme: theme.name });
				} catch (error) {
					// The theme is saved, so the dialog has nothing left to do.
					themeTryOn.clear();
					showToast(toUserMessage(error, m.theme_library_workspace_change_failed()), 'error');
				}
			}
			saving = false;
			close();
			showToast(message, 'success');
		} catch (error) {
			problem = toUserMessage(error, m.theme_library_create_failed());
		} finally {
			saving = false;
		}
	}

	const ready = $derived(
		Boolean(incoming) &&
			Boolean(name.trim()) &&
			!nameTaken &&
			!themes.loading &&
			(!newFonts || allowed) &&
			(savedAs === NEW || Boolean(replaced)) &&
			(!homeID || !homeTheme.isPending)
	);
</script>

<Dialog.Root bind:open={() => open, (next) => (next ? (open = true) : close())}>
	<Dialog.Content class="sm:max-w-md" data-testid="theme-import">
		{#if incoming}
			{@const { theme } = incoming.file}
			<Dialog.Header>
				<Dialog.Title>{m.theme_import_title()}</Dialog.Title>
			</Dialog.Header>
			<div class="grid grid-cols-2 gap-3" aria-hidden="true">
				{#each theme.supportedSchemes as scheme (scheme)}
					<div class="overflow-hidden rounded-lg border border-border">
						<ThemeThumbnail preview={worn?.schemes[scheme]} />
					</div>
				{/each}
			</div>
			<form
				id="theme-import-form"
				class="grid gap-4"
				onsubmit={(event) => {
					event.preventDefault();
					if (ready) void save();
				}}
			>
				{#if themes.items.length > 0}
					<div class="grid gap-1.5">
						<Label for="theme-import-target">{m.video_editor_export_sequence_destination()}</Label>
						<Select.Root type="single" bind:value={savedAs} disabled={saving}>
							<Select.Trigger id="theme-import-target" class="w-full">
								<TruncatedText
									text={target
										? m.video_editor_media_recovery_replacement_title({ name: target.name })
										: m.theme_studio_new_theme()}
								/>
							</Select.Trigger>
							<Select.Content>
								<Select.Item value={NEW}>{m.theme_studio_new_theme()}</Select.Item>
								<Select.Separator />
								{#each themes.items as { reference, name: themeName } (reference.id)}
									<Select.Item value={reference.id}
										>{m.video_editor_media_recovery_replacement_title({
											name: themeName
										})}</Select.Item
									>
								{/each}
							</Select.Content>
						</Select.Root>
						{#if target && target.assigned_workspace_count > 0}
							<p class="text-sm text-muted-foreground">
								{themeUsage(target.assigned_workspace_count)}
							</p>
						{/if}
					</div>
				{/if}
				<div class="grid gap-1.5">
					<Label for="theme-import-name">{m.media_sort_name()}</Label>
					<Input
						id="theme-import-name"
						dir="auto"
						maxlength={80}
						autocomplete="off"
						bind:value={name}
						disabled={saving}
						aria-invalid={nameTaken}
						aria-describedby={nameTaken ? 'theme-import-name-error' : undefined}
					/>
					{#if nameTaken}
						<p id="theme-import-name-error" class="text-sm text-destructive" role="alert">
							{m.theme_import_name_taken()}
						</p>
					{/if}
				</div>
				{#if newFonts}
					<Label class="flex items-start gap-2.5 text-sm leading-5 font-normal">
						<Checkbox bind:checked={allowed} disabled={saving} class="mt-0.5" />
						<span>{m.theme_import_font_rights({ fonts: newFonts })}</span>
					</Label>
				{/if}
				{#if missingFonts}
					<p class="text-sm text-muted-foreground">
						{m.theme_import_fonts_missing({ fonts: missingFonts })}
					</p>
				{/if}
				{#if canUse && !alreadyWorn}
					<SettingSwitch
						id="theme-import-use"
						class="py-0"
						label={m.theme_import_use({ workspace: workspaceName })}
						bind:checked={use}
						disabled={saving}
					/>
				{/if}
			</form>
			{#if problem}<InlineNotice tone="error" size="compact" message={problem} />{/if}
			<Dialog.Footer>
				<Button variant="outline" onclick={close} disabled={saving}>{m.common_cancel()}</Button>
				<Button type="submit" form="theme-import-form" disabled={!ready || saving}>
					{saving ? m.common_saving() : savedAs === NEW ? m.theme_import_add() : m.common_replace()}
				</Button>
			</Dialog.Footer>
		{:else}
			<Dialog.Header>
				<Dialog.Title>{m.theme_import_title()}</Dialog.Title>
				<Dialog.Description>
					<a class="underline underline-offset-4" href={UI_SITE} target="_blank" rel="noopener"
						>{m.theme_import_make({ site: 'ui.openpo.st' })}</a
					>
				</Dialog.Description>
			</Dialog.Header>
			<input
				bind:this={input}
				type="file"
				accept=".json,application/json"
				hidden
				aria-hidden="true"
				tabindex="-1"
				data-testid="theme-import-file"
				onchange={(event) => takeFile(event.currentTarget.files?.[0])}
			/>
			<button
				type="button"
				class="flex flex-col items-center gap-1.5 rounded-lg border border-dashed border-border px-4 py-8 text-sm transition-colors hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
				onclick={() => input?.click()}
				ondragover={(event) => event.preventDefault()}
				ondrop={(event) => {
					event.preventDefault();
					void takeFile(event.dataTransfer?.files[0]);
				}}
			>
				<ThemeIcon role="upload" class="size-4 text-muted-foreground" />
				{m.theme_import_choose()}
			</button>
			<form
				class="grid gap-1.5"
				onsubmit={(event) => {
					event.preventDefault();
					void take(link);
				}}
			>
				<Label for="theme-import-link">{m.theme_import_link()}</Label>
				<div class="flex gap-2">
					<Input
						id="theme-import-link"
						dir="ltr"
						autocomplete="off"
						spellcheck="false"
						bind:value={link}
						oninput={() => (problem = '')}
					/>
					<Button type="submit" variant="outline" disabled={!link.trim()}
						>{m.video_editor_definition_import()}</Button
					>
				</div>
			</form>
			{#if problem}<InlineNotice tone="error" size="compact" message={problem} />{/if}
		{/if}
	</Dialog.Content>
</Dialog.Root>
