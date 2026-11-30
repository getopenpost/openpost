<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import AppSelect from '$lib/components/app-select.svelte';
	import { Button } from '$lib/components/ui/button';
	import DestructiveConfirmDialog from '$lib/components/destructive-confirm-dialog.svelte';
	import Disclosure from '$lib/components/disclosure.svelte';
	import { getCurrentLocale, onLocaleChange } from '$lib/i18n';
	import { m } from '$lib/paraglide/messages';
	import { BUILT_IN_THEMES, type ThemeScheme } from '$lib/themes';
	import { themeCodePointLength } from './theme-editor-model';
	import { parseThemeExternalErrorMessage } from './theme-editor-presenter';
	import ThemeLibraryBuiltins from './theme-library-builtins.svelte';
	import ThemeLibraryCreateDialog from './theme-library-create-dialog.svelte';
	import ThemeLibraryOrganizationList from './theme-library-organization-list.svelte';
	import {
		builtInManifestReference,
		sameThemeReference,
		themeReferenceKey,
		WORKSHOP_REFERENCE,
		type ThemeReference
	} from './theme-library-model';
	import type { CreateThemeInput, ThemeLibraryItem } from './theme-library-types';

	const localBuiltInThemes: ThemeLibraryItem[] = BUILT_IN_THEMES.map((manifest) => ({
		manifest,
		reference: builtInManifestReference(manifest.id, manifest.revision),
		source: 'builtin',
		state: 'published'
	}));

	interface Props {
		builtInThemes?: ThemeLibraryItem[];
		organizationThemes?: ThemeLibraryItem[];
		organizationThemesLoading?: boolean;
		onLoadMoreOrganizationThemes?: () => void;
		loadingMoreOrganizationThemes?: boolean;
		selectedReference?: ThemeReference;
		workspaceReference?: ThemeReference;
		organizationDefaultReference?: ThemeReference;
		workspaceSelectionLocked?: boolean;
		scheme?: ThemeScheme;
		canManageOrganization?: boolean;
		canManageWorkspace?: boolean;
		busy?: boolean;
		onSelect?: (reference: ThemeReference) => void | Promise<void>;
		onInherit?: () => void | Promise<void>;
		onSetDefault?: (reference: ThemeReference) => void | Promise<void>;
		onCreate?: (input: CreateThemeInput) => void | Promise<void>;
		onEdit?: (themeID: string) => void | Promise<void>;
		onDelete?: (themeID: string) => void | Promise<void>;
		onToggleLock?: (locked: boolean) => void | Promise<void>;
	}

	let {
		builtInThemes = localBuiltInThemes,
		organizationThemes = [],
		organizationThemesLoading = false,
		onLoadMoreOrganizationThemes,
		loadingMoreOrganizationThemes = false,
		selectedReference = WORKSHOP_REFERENCE,
		workspaceReference,
		organizationDefaultReference = WORKSHOP_REFERENCE,
		workspaceSelectionLocked = false,
		scheme = 'light',
		canManageOrganization = false,
		canManageWorkspace = false,
		busy = false,
		onSelect,
		onInherit,
		onSetDefault,
		onCreate,
		onEdit,
		onDelete,
		onToggleLock
	}: Props = $props();
	let deleteCandidate = $state<ThemeLibraryItem | null>(null);
	let deleteDialogOpen = $state(false);
	let lockDialogOpen = $state(false);
	let createDialogOpen = $state(false);
	let createName = $state('');
	let createSourceReference = $state<ThemeReference>(WORKSHOP_REFERENCE);
	let createError = $state('');
	let activeLocale = $state(untrack(getCurrentLocale));
	let actionError = $state('');
	let pendingAction = $state(false);

	const effectiveBuiltInThemes = $derived(
		builtInThemes.length > 0 ? builtInThemes : localBuiltInThemes
	);
	const allItems = $derived([...effectiveBuiltInThemes, ...organizationThemes]);
	const copySourceItems = $derived(allItems.filter((item) => item.state !== 'draft'));
	const workshopReference = $derived(
		effectiveBuiltInThemes.find((item) => item.manifest.id === 'workshop')?.reference ??
			WORKSHOP_REFERENCE
	);
	const createSourceItem = $derived(
		copySourceItems.find((item) => sameThemeReference(item.reference, createSourceReference)) ??
			effectiveBuiltInThemes[0]!
	);
	// Published organization themes sit beside the built-ins; drafts stay in the management list.
	const assignableItems = $derived([
		...effectiveBuiltInThemes,
		...organizationThemes.filter((item) => item.state !== 'draft')
	]);
	const workspaceInherits = $derived(workspaceReference === undefined);
	const libraryBusy = $derived(busy || pendingAction);
	const pickerDisabled = $derived(
		!canManageWorkspace || workspaceSelectionLocked || !onSelect || libraryBusy
	);
	const createNameValid = $derived(
		themeCodePointLength(createName.trim()) >= 1 && themeCodePointLength(createName.trim()) <= 80
	);
	onMount(() => onLocaleChange((locale) => (activeLocale = locale)));
	const defaultName = $derived(
		allItems.find((item) => sameThemeReference(item.reference, organizationDefaultReference))
			?.manifest.name ?? m.theme_library_workshop({}, { locale: activeLocale })
	);

	async function deleteTheme() {
		if (!deleteCandidate || !onDelete) {
			return { ok: false, message: m.theme_library_delete_unavailable() };
		}
		try {
			await onDelete(deleteCandidate.manifest.id);
			deleteDialogOpen = false;
			deleteCandidate = null;
			return { ok: true };
		} catch (error) {
			return {
				ok: false,
				message: parseThemeExternalErrorMessage(error, m.theme_library_delete_failed())
			};
		}
	}

	async function confirmLock() {
		if (!onToggleLock) {
			return { ok: false, message: m.theme_library_settings_unavailable() };
		}
		try {
			await onToggleLock(true);
			lockDialogOpen = false;
			return { ok: true };
		} catch (error) {
			return {
				ok: false,
				message: parseThemeExternalErrorMessage(error, m.theme_library_lock_failed())
			};
		}
	}

	function openCreateDialog(source: ThemeReference) {
		createSourceReference = source;
		createName = '';
		createError = '';
		createDialogOpen = true;
	}

	async function createTheme() {
		const name = createName.trim();
		if (!onCreate || pendingAction || !createNameValid) return;
		pendingAction = true;
		createError = '';
		actionError = '';
		try {
			await onCreate({ name, source: createSourceReference });
			createDialogOpen = false;
			createName = '';
		} catch (error) {
			createError = parseThemeExternalErrorMessage(error, m.theme_library_create_failed());
		} finally {
			pendingAction = false;
		}
	}

	async function runAction(action: (() => void | Promise<void>) | undefined, fallback: string) {
		if (!action || pendingAction) return;
		pendingAction = true;
		actionError = '';
		try {
			await action();
		} catch (error) {
			actionError = parseThemeExternalErrorMessage(error, fallback);
		} finally {
			pendingAction = false;
		}
	}

	// Picking the organization default clears the workspace override so the
	// workspace keeps following the organization.
	function applyTheme(reference: ThemeReference) {
		const followDefault =
			sameThemeReference(reference, organizationDefaultReference) && !workspaceInherits;
		void runAction(
			followDefault ? onInherit : () => onSelect?.(reference),
			m.theme_library_workspace_change_failed()
		);
	}

	const defaultOptions = $derived(
		assignableItems.map((item) => ({
			value: themeReferenceKey(item.reference),
			label: item.manifest.name
		}))
	);

	function setDefault(key: string) {
		const item = assignableItems.find(
			(candidate) => themeReferenceKey(candidate.reference) === key
		);
		if (!item || sameThemeReference(item.reference, organizationDefaultReference)) return;
		void runAction(() => onSetDefault?.(item.reference), m.theme_library_default_change_failed());
	}
</script>

{#key activeLocale}
	<section
		class="space-y-8"
		aria-labelledby="theme-library-heading"
		aria-busy={libraryBusy}
		data-testid="theme-library"
	>
		<div class="space-y-4">
			<div>
				<h2 id="theme-library-heading" class="text-base font-semibold">
					{m.theme_library_heading()}
				</h2>
				<p id="theme-library-scope" class="mt-0.5 text-sm text-muted-foreground">
					{workspaceSelectionLocked ? m.theme_library_selection_locked() : m.theme_library_scope()}
				</p>
			</div>

			{#if actionError}
				<p
					class="rounded-[var(--theme-radius-md,var(--radius))] border border-destructive/35 bg-destructive/8 px-3 py-2 text-sm text-destructive"
					role="alert"
				>
					{actionError}
				</p>
			{/if}

			<ThemeLibraryBuiltins
				items={assignableItems}
				{selectedReference}
				{scheme}
				disabled={pickerDisabled}
				describedBy="theme-library-scope"
				onApply={applyTheme}
			/>
		</div>

		{#if canManageOrganization && !organizationThemesLoading}
			<ThemeLibraryOrganizationList
				items={organizationThemes}
				{organizationDefaultReference}
				{selectedReference}
				canManage={canManageOrganization}
				busy={libraryBusy}
				onCreate={onCreate ? () => openCreateDialog(workshopReference) : undefined}
				onEdit={(themeID) => void runAction(() => onEdit?.(themeID), m.theme_library_open_failed())}
				onDeleteRequest={(item) => {
					deleteCandidate = item;
					deleteDialogOpen = true;
				}}
			/>
			{#if onLoadMoreOrganizationThemes}
				<Button
					intent="ordinary"
					disabled={loadingMoreOrganizationThemes}
					onclick={onLoadMoreOrganizationThemes}>{m.theme_library_load_more()}</Button
				>
			{/if}
		{/if}

		{#if canManageOrganization}
			<Disclosure
				summary={m.theme_library_organization_settings()}
				class="border-t border-border pt-4"
			>
				<div class="divide-y divide-border">
					<div class="flex flex-wrap items-center justify-between gap-4 py-4">
						<div class="min-w-0">
							<p class="text-sm font-medium">{m.theme_library_organization_default()}</p>
							<p class="mt-0.5 text-xs text-muted-foreground">
								{m.theme_library_new_workspaces_default({ name: defaultName })}
							</p>
						</div>
						<AppSelect
							value={themeReferenceKey(organizationDefaultReference)}
							options={defaultOptions}
							ariaLabel={m.theme_library_organization_default()}
							class="min-h-11 w-full sm:w-52"
							disabled={!onSetDefault || libraryBusy}
							onValueChange={setDefault}
						/>
					</div>

					<div class="flex items-center justify-between gap-4 py-4">
						<div>
							<p class="text-sm font-medium">{m.theme_library_lock_workspace()}</p>
							<p class="mt-0.5 text-xs text-muted-foreground">
								{m.theme_library_lock_description()}
							</p>
						</div>
						<button
							type="button"
							role="switch"
							aria-checked={workspaceSelectionLocked}
							aria-label={m.theme_library_lock_label()}
							disabled={libraryBusy}
							class="group relative h-11 w-14 shrink-0 rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
							onclick={() => {
								if (workspaceSelectionLocked) {
									void runAction(() => onToggleLock?.(false), m.theme_library_unlock_failed());
									return;
								}
								lockDialogOpen = true;
							}}
						>
							<span
								class="absolute start-1 top-2 h-7 w-12 rounded-full border border-border bg-muted transition-colors group-aria-checked:bg-[var(--action-primary)]"
							>
								<span
									class="absolute start-1 top-1/2 size-5 -translate-y-1/2 rounded-full bg-background shadow-sm transition-transform group-aria-checked:translate-x-5 rtl:group-aria-checked:-translate-x-5"
								></span>
							</span>
						</button>
					</div>
				</div>
			</Disclosure>
		{/if}
	</section>

	<ThemeLibraryCreateDialog
		bind:open={createDialogOpen}
		bind:name={createName}
		bind:source={createSourceReference}
		sourceItem={createSourceItem}
		items={copySourceItems}
		busy={pendingAction}
		error={createError}
		valid={createNameValid}
		onSubmit={() => void createTheme()}
	/>

	<DestructiveConfirmDialog
		bind:open={deleteDialogOpen}
		title={deleteCandidate
			? m.theme_library_delete_title({ name: deleteCandidate.manifest.name })
			: m.theme_library_delete_fallback_title()}
		description={m.theme_library_delete_description()}
		confirmLabel={m.theme_library_delete_theme()}
		onConfirm={deleteTheme}
	/>

	<DestructiveConfirmDialog
		bind:open={lockDialogOpen}
		title={m.theme_library_lock_title()}
		description={m.theme_library_lock_confirm_description()}
		confirmLabel={m.theme_library_lock_confirm()}
		onConfirm={confirmLock}
	/>
{/key}
