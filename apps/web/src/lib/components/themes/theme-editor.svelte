<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { Input } from '@openpost/ui/components/input';
	import * as Dialog from '@openpost/ui/components/dialog';
	import * as Select from '@openpost/ui/components/select';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { EditorHistory } from '#lib/editor-history.ts';
	import { getCurrentLocale, onLocaleChange } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { writeClipboardText } from '#lib/clipboard.ts';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import {
		BUNDLED_THEME_FONTS,
		BUNDLED_THEME_FONT_IDS,
		DEFAULT_BUILT_IN_THEME,
		THEME_ICON_PACK_IDS,
		resolveBuiltInTheme,
		themeColorIssues,
		type ThemeIconPackId,
		type ThemeManifest,
		type ThemeMotionRecipeName,
		type ThemeScheme,
		type ThemeSchemeManifest,
		type ThemeTypographyRole,
		type WebResolvedTheme,
		type WebThemeRuntime
	} from '@openpost/ui/themes/index';
	import ThemePreview, {
		THEME_PREVIEW_SCENES,
		type ThemePreviewScene,
		type ThemePreviewViewport
	} from './theme-preview.svelte';
	import {
		THEME_EDITOR_SECTIONS,
		parseThemeManifest,
		randomizeThemeManifest,
		resetThemeSection,
		serializeThemeManifest,
		takeThemeCodePoints,
		themeCodePointLength,
		themeEditorFingerprint,
		updateThemeSectionValue,
		type ThemeEditorSection
	} from './theme-editor-model';
	import ThemeEditorResourcesPanel from './theme-editor-resources-panel.svelte';
	import ThemeEditorRevisionsPanel from './theme-editor-revisions-panel.svelte';
	import ThemeEditorTokenPanel from './theme-editor-token-panel.svelte';
	import ThemeEditorEssentials from './theme-editor-essentials.svelte';
	import ThemeEditorReadability from './theme-editor-readability.svelte';
	import { updateDitherAccent } from './theme-editor-accent';
	import {
		parseThemeEditorValidationMessage,
		parseThemeExternalErrorMessage,
		themeSchemeLabel,
		themeValidationIssueMessage
	} from './theme-editor-presenter';
	import type {
		ThemeAssetUploadInput,
		ThemeEditorPanel,
		ThemeFontUploadInput,
		ThemeRevisionItem,
		ThemeValidationIssue
	} from './theme-editor-types';

	interface Props {
		initialTheme: ThemeManifest;
		baselineTheme?: ThemeManifest;
		revisions?: ThemeRevisionItem[];
		validationIssues?: ThemeValidationIssue[];
		canPublish?: boolean;
		busy?: boolean;
		previewResourceURL?: (resourceID: string, draft: ThemeManifest) => string;
		onSave?: (theme: ThemeManifest) => ThemeManifest | void | Promise<ThemeManifest | void>;
		onPublish?: (theme: ThemeManifest) => ThemeManifest | void | Promise<ThemeManifest | void>;
		onRollback?: (revision: number) => ThemeManifest | Promise<ThemeManifest>;
		onReload?: () => ThemeManifest | Promise<ThemeManifest>;
		onClose?: () => void;
		/** Publication state shown under the name, such as "Published" or "Draft". */
		status?: string;
		onUploadFont?: (
			file: File,
			input: ThemeFontUploadInput,
			currentDraft: ThemeManifest
		) => ThemeManifest | Promise<ThemeManifest>;
		onUploadAsset?: (
			file: File,
			input: ThemeAssetUploadInput,
			currentDraft: ThemeManifest
		) => ThemeManifest | Promise<ThemeManifest>;
		onRemoveResource?: (
			resourceID: string,
			currentDraft: ThemeManifest
		) => ThemeManifest | Promise<ThemeManifest>;
		// Test seam for the live preview. When omitted the preview uses the real
		// browser runtime; tests inject stub loaders so font/asset staging does
		// not depend on network resources the test env cannot provide.
		runtime?: WebThemeRuntime;
	}

	let {
		initialTheme,
		baselineTheme,
		revisions = [],
		validationIssues = [],
		canPublish = false,
		busy = false,
		previewResourceURL,
		onSave,
		onPublish,
		onRollback,
		onReload,
		onClose,
		status = '',
		onUploadFont,
		onUploadAsset,
		onRemoveResource,
		runtime
	}: Props = $props();

	let draft = $state(untrack(() => cloneTheme(initialTheme)));
	let savedFingerprint = $state(untrack(() => themeEditorFingerprint(initialTheme)));
	let loadedIdentity = $state('');
	type StudioTab = 'essentials' | 'fine-tune' | 'resources' | 'code' | 'history';
	let tab = $state<StudioTab>('essentials');
	const editorMode = $derived(tab === 'code' ? 'manifest' : 'guided');
	let panel: ThemeEditorPanel = $state('colors');
	let scheme: ThemeScheme = $state(untrack(() => initialTheme.supportedSchemes[0] ?? 'light'));
	let scene: ThemePreviewScene = $state('dashboard');
	let viewport: ThemePreviewViewport = $state('desktop');
	let manifestSource = $state(untrack(() => serializeThemeManifest(initialTheme)));
	let manifestError = $state('');
	let statusMessage = $state('');
	let operationError = $state('');
	let pendingOperation:
		| 'save'
		| 'publish'
		| 'rollback'
		| 'reload'
		| 'upload-font'
		| 'upload-asset'
		| 'remove-resource'
		| null = $state(null);
	let randomSeed = $state(42017);
	let historyVersion = $state(0);
	let rollbackCandidate = $state<ThemeRevisionItem | null>(null);
	let rollbackDialogOpen = $state(false);
	let reloadDialogOpen = $state(false);
	let removeSchemeDialogOpen = $state(false);
	let activeLocale = $state(untrack(getCurrentLocale));
	let history = new EditorHistory<ThemeManifest>(cloneTheme, 100);
	const unsavedChanges = getOptionalUnsavedChanges();

	const baseline = $derived(baselineTheme ?? initialTheme);
	const dirty = $derived(themeEditorFingerprint(draft) !== savedFingerprint);
	const manifestSourceDirty = $derived(
		editorMode === 'manifest' && manifestSource !== serializeThemeManifest(draft)
	);
	const hasUnsavedWork = $derived(dirty || manifestSourceDirty);
	const canUndo = $derived.by(() => {
		void historyVersion;
		return history.canUndo;
	});
	const canRedo = $derived.by(() => {
		void historyVersion;
		return history.canRedo;
	});
	const schemeManifest = $derived(draft.schemes[scheme]);
	const effectivePreviewScheme = $derived(scheme);
	const schemeLabel = $derived(themeSchemeLabel(scheme, activeLocale));
	const effectivePreviewSchemeLabel = $derived(
		themeSchemeLabel(effectivePreviewScheme, activeLocale)
	);
	// The runtime refuses unreadable colours. Hold the last readable draft while they are repaired,
	// so one bad colour never swaps the preview for another theme.
	const readablePreviews: Partial<Record<ThemeScheme, WebResolvedTheme>> = {};
	const previewTheme = $derived.by(() => {
		const next = resolvePreview(draft, effectivePreviewScheme);
		const manifest = draft.schemes[effectivePreviewScheme];
		if (!manifest || next.fallbackReason) return next;
		if (themeColorIssues(manifest).length > 0)
			return readablePreviews[effectivePreviewScheme] ?? next;
		// SAFETY: a snapshot is a plain copy of the same resolved theme; only the proxies are gone.
		readablePreviews[effectivePreviewScheme] = $state.snapshot(next) as WebResolvedTheme;
		return next;
	});
	const previewFallbackMessage = $derived.by(() => {
		const options = { locale: activeLocale } as const;
		return previewTheme.fallbackReason === 'unsupported-scheme'
			? m.theme_editor_preview_unsupported(
					{
						name: draft.name,
						scheme: effectivePreviewSchemeLabel
					},
					options
				)
			: previewTheme.fallbackReason === 'unsafe-resource' ||
				  previewTheme.fallbackReason === 'resource-failed'
				? m.theme_editor_preview_unsafe_resource({}, options)
				: m.theme_editor_preview_fallback({}, options);
	});
	const localValidationError = $derived.by(() => {
		try {
			parseThemeManifest(serializeThemeManifest(draft));
			return '';
		} catch (error) {
			return parseThemeEditorValidationMessage(error, activeLocale);
		}
	});
	// The readability line under the controls names these and can fix them.
	const readabilityShown = $derived(tab === 'essentials' || tab === 'fine-tune');
	const unreadable = $derived(
		draft.supportedSchemes.some((id) => {
			const candidate = draft.schemes[id];
			return candidate && themeColorIssues(candidate).length > 0;
		})
	);
	const issueCount = $derived(
		validationIssues.length + (manifestError ? 1 : 0) + (localValidationError ? 1 : 0)
	);
	const editorBusy = $derived(busy || pendingOperation !== null);

	const panelLabels: Record<ThemeEditorPanel, string> = $derived.by(() => {
		const options = { locale: activeLocale } as const;
		return {
			colors: m.theme_editor_panel_color({}, options),
			typography: m.theme_editor_panel_type({}, options),
			spacing: m.theme_editor_panel_spacing({}, options),
			shape: m.theme_editor_panel_geometry({}, options),
			elevation: m.theme_editor_panel_depth({}, options),
			motion: m.common_motion({}, options),
			shell: m.theme_editor_panel_shell({}, options),
			components: m.theme_editor_panel_components({}, options),
			icons: m.theme_editor_panel_icons({}, options),
			assets: m.theme_editor_panel_assets({}, options),
			revisions: m.theme_editor_panel_revisions({}, options)
		};
	});
	const guidedPanels: ThemeEditorPanel[] = [...THEME_EDITOR_SECTIONS, 'icons'];
	const studioTabs: { id: StudioTab; label: string }[] = $derived.by(() => {
		const options = { locale: activeLocale } as const;
		return [
			{ id: 'essentials', label: m.theme_studio_tab_essentials({}, options) },
			{ id: 'fine-tune', label: m.theme_studio_tab_fine_tune({}, options) },
			{ id: 'resources', label: m.theme_editor_panel_assets({}, options) },
			{ id: 'code', label: m.theme_token_type_code({}, options) },
			{ id: 'history', label: m.theme_editor_panel_revisions({}, options) }
		];
	});
	onMount(() => onLocaleChange((locale) => (activeLocale = locale)));
	$effect(() => {
		const identity = `${initialTheme.id}:${initialTheme.revision}`;
		if (identity === loadedIdentity) return;
		loadedIdentity = identity;
		draft = cloneTheme(initialTheme);
		savedFingerprint = themeEditorFingerprint(initialTheme);
		scheme = initialTheme.supportedSchemes[0] ?? 'light';
		manifestSource = serializeThemeManifest(initialTheme);
		manifestError = '';
		statusMessage = '';
		operationError = '';
		pendingOperation = null;
		history = new EditorHistory<ThemeManifest>(cloneTheme, 100);
		historyVersion += 1;
	});

	$effect(() => {
		if (editorMode === 'guided') manifestSource = serializeThemeManifest(draft);
	});

	$effect(() => {
		unsavedChanges?.set('theme-editor', hasUnsavedWork, m.settings_unsaved_changes());
		return () => unsavedChanges?.clear('theme-editor');
	});

	onMount(() => {
		const system: ThemeScheme = window.matchMedia('(prefers-color-scheme: dark)').matches
			? 'dark'
			: 'light';
		if (draft.schemes[system]) scheme = system;
	});

	function resolvePreview(
		theme: ThemeManifest,
		requestedScheme: ThemeScheme,
		forceFallback = false
	): WebResolvedTheme {
		if (forceFallback) {
			return {
				...resolveBuiltInTheme(DEFAULT_BUILT_IN_THEME.id, requestedScheme),
				source: 'fallback',
				fallbackReason: 'invalid-manifest'
			};
		}
		const selected = theme.schemes[requestedScheme];
		if (!selected) {
			return {
				...resolveBuiltInTheme(DEFAULT_BUILT_IN_THEME.id, requestedScheme),
				source: 'fallback',
				fallbackReason: 'unsupported-scheme'
			};
		}
		if (
			!previewResourceURL &&
			[...theme.fonts, ...theme.assets].some((resource) => resource.sourceUrl.startsWith('asset:'))
		) {
			return {
				...resolveBuiltInTheme(DEFAULT_BUILT_IN_THEME.id, requestedScheme),
				source: 'fallback',
				fallbackReason: 'unsafe-resource'
			};
		}
		const resolvedTheme: WebResolvedTheme = {
			id: theme.id,
			revision: theme.revision,
			name: theme.name,
			iconPack: theme.iconPack,
			source: 'organization',
			requestedScheme,
			scheme: requestedScheme,
			manifest: selected,
			fonts: theme.fonts.map((font) => ({
				...font,
				sourceUrl: previewResourceURL?.(font.id, theme) ?? font.sourceUrl
			})),
			assets: theme.assets.map((asset) => ({
				...asset,
				sourceUrl: previewResourceURL?.(asset.id, theme) ?? asset.sourceUrl
			}))
		};
		if (previewResourceURL) resolvedTheme.webResourceScope = 'editor-preview';
		return resolvedTheme;
	}

	function cloneTheme(theme: ThemeManifest): ThemeManifest {
		return structuredClone($state.snapshot(theme));
	}

	function isThemeEditorSection(value: ThemeEditorPanel): value is ThemeEditorSection {
		return THEME_EDITOR_SECTIONS.some((section) => section === value);
	}

	function isThemeIconPackId(value: string): value is ThemeIconPackId {
		return THEME_ICON_PACK_IDS.some((iconPack) => iconPack === value);
	}

	function applyDraft(label: string, next: ThemeManifest, coalesceKey?: string) {
		const before = cloneTheme(draft);
		draft = history.execute(before, {
			label,
			coalesceKey,
			apply: () => cloneTheme(next),
			revert: () => cloneTheme(before)
		});
		historyVersion += 1;
		manifestError = '';
		statusMessage = label;
	}

	function updateMetadata(key: 'name' | 'description', value: string) {
		const maximum = key === 'name' ? 80 : 240;
		applyDraft(
			key === 'name' ? m.theme_editor_renamed() : m.theme_editor_description_updated(),
			{ ...cloneTheme(draft), [key]: takeThemeCodePoints(value, maximum) },
			`theme-${key}`
		);
	}

	function updateValue<
		Section extends ThemeEditorSection,
		Key extends keyof ThemeSchemeManifest[Section]
	>(section: Section, key: Key, value: ThemeSchemeManifest[Section][Key]) {
		const next = updateThemeSectionValue(cloneTheme(draft), scheme, section, key, value);
		applyDraft(
			m.theme_editor_section_updated({ section: panelLabels[section].toLowerCase() }),
			next,
			`${scheme}-${section}-${String(key)}`
		);
	}

	function updateTypographyRole(
		role: ThemeTypographyRole,
		key: keyof ThemeSchemeManifest['typography'][ThemeTypographyRole],
		value: string | string[] | number
	) {
		const next = cloneTheme(draft);
		const manifest = next.schemes[scheme];
		if (!manifest) return;
		manifest.typography[role] = {
			...manifest.typography[role],
			[key]: value
		};
		applyDraft(m.theme_editor_type_updated(), next, `${scheme}-typography-${role}-${key}`);
	}

	function updateFontFamily(role: ThemeTypographyRole, family: string) {
		const bundledFont = BUNDLED_THEME_FONT_IDS.map((id) => BUNDLED_THEME_FONTS[id]).find(
			(font) => font.family === family
		);
		const next = cloneTheme(draft);
		const manifest = next.schemes[scheme];
		if (!manifest) return;
		manifest.typography[role].family = family;
		manifest.typography[role].fallbacks = bundledFont?.fallbacks ?? [
			'system-ui',
			'-apple-system',
			'sans-serif'
		];
		if (!bundledFont) {
			const uploadedWeights = draft.fonts
				.filter((font) => font.family === family && font.style === 'normal')
				.map((font) => font.weight)
				.sort((left, right) => left - right);
			if (!uploadedWeights.includes(manifest.typography[role].weight) && uploadedWeights[0]) {
				manifest.typography[role].weight = uploadedWeights[0];
			}
		}
		applyDraft(m.theme_editor_typeface_changed(), next, `${scheme}-typography-${role}-family`);
	}

	function updateMotionRecipe(
		recipe: ThemeMotionRecipeName,
		key: keyof ThemeSchemeManifest['motion'][ThemeMotionRecipeName],
		value: string | number
	) {
		const next = cloneTheme(draft);
		const manifest = next.schemes[scheme];
		if (!manifest) return;
		manifest.motion[recipe] = {
			...manifest.motion[recipe],
			[key]: value
		};
		applyDraft(m.theme_editor_motion_updated(), next, `${scheme}-motion-${recipe}-${key}`);
	}

	function updateIconPack(value: string) {
		if (!isThemeIconPackId(value)) return;
		applyDraft(m.theme_editor_icon_pack_changed(), {
			...cloneTheme(draft),
			iconPack: value
		});
	}

	function undo() {
		draft = history.undo(cloneTheme(draft));
		historyVersion += 1;
		statusMessage = history.redoLabel
			? m.theme_editor_undid({ change: history.redoLabel })
			: m.theme_editor_undo_done();
	}

	function redo() {
		draft = history.redo(cloneTheme(draft));
		historyVersion += 1;
		statusMessage = history.undoLabel
			? m.theme_editor_redid({ change: history.undoLabel })
			: m.theme_editor_redo_done();
	}

	function resetSection() {
		if (!isThemeEditorSection(panel)) return;
		const sectionBaseline = cloneTheme(baseline);
		sectionBaseline.schemes[scheme] ??= structuredClone(
			resolveBuiltInTheme(DEFAULT_BUILT_IN_THEME.id, scheme).manifest
		);
		applyDraft(
			m.theme_editor_section_reset({ section: panelLabels[panel].toLowerCase() }),
			resetThemeSection(cloneTheme(draft), sectionBaseline, scheme, panel)
		);
	}

	function resetTheme() {
		applyDraft(m.theme_editor_reset_theme(), cloneTheme(baseline));
	}

	function randomizeAll() {
		applyDraft(
			m.theme_editor_theme_randomized(),
			randomizeThemeManifest(cloneTheme(draft), scheme, randomSeed)
		);
		randomSeed += 1;
	}

	function addScheme() {
		if (draft.schemes[scheme]) return;
		const workshop = resolveBuiltInTheme(DEFAULT_BUILT_IN_THEME.id, scheme).manifest;
		const next = cloneTheme(draft);
		next.schemes[scheme] = structuredClone(workshop);
		next.supportedSchemes = (['light', 'dark'] as const).filter(
			(candidate) => candidate === scheme || next.supportedSchemes.includes(candidate)
		);
		applyDraft(m.theme_editor_scheme_added({ scheme: schemeLabel }), next);
	}

	function removeScheme() {
		if (draft.supportedSchemes.length <= 1 || !draft.schemes[scheme]) return;
		const next = cloneTheme(draft);
		delete next.schemes[scheme];
		next.supportedSchemes = next.supportedSchemes.filter((candidate) => candidate !== scheme);
		applyDraft(m.theme_editor_scheme_removed({ scheme: schemeLabel }), next);
		removeSchemeDialogOpen = false;
	}

	function applyManifestSource(): boolean {
		try {
			const parsed = parseThemeManifest(manifestSource);
			if (parsed.id !== draft.id) {
				throw new Error(m.theme_editor_id_managed({}, { locale: activeLocale }));
			}
			if (parsed.revision !== draft.revision) {
				throw new Error(m.theme_editor_revision_managed({}, { locale: activeLocale }));
			}
			applyDraft(m.theme_editor_manifest_applied(), parsed);
			manifestSource = serializeThemeManifest(parsed);
			manifestError = '';
			return true;
		} catch (error) {
			manifestError = parseThemeEditorValidationMessage(error, activeLocale);
			return false;
		}
	}

	function selectTab(next: StudioTab) {
		if (next === tab) return;
		if (tab === 'code' && manifestSourceDirty && !applyManifestSource()) return;
		tab = next;
		if (next === 'code') manifestSource = serializeThemeManifest(draft);
	}

	function onKeydown(event: KeyboardEvent) {
		if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
		const key = event.key.toLowerCase();
		if (key === 's') {
			event.preventDefault();
			if (onSave && dirty && !manifestSourceDirty && !editorBusy) void save();
			return;
		}
		if (key !== 'z' && key !== 'y') return;
		const target = event.target;
		if (
			target instanceof HTMLElement &&
			(target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
		)
			return;
		event.preventDefault();
		if (editorBusy) return;
		if (key === 'y' || event.shiftKey) {
			if (canRedo) redo();
		} else if (canUndo) undo();
	}

	async function copyManifest() {
		try {
			await writeClipboardText(
				editorMode === 'manifest' ? manifestSource : serializeThemeManifest(draft)
			);
			operationError = '';
			statusMessage = m.theme_editor_manifest_copied();
		} catch {
			// Keep the distinct copy for a browser with no clipboard API at all;
			// the shared helper only reaches this when its fallback also failed.
			operationError =
				'navigator' in globalThis && globalThis.navigator.clipboard
					? m.theme_editor_manifest_copy_failed()
					: m.theme_editor_clipboard_unavailable();
		}
	}

	function adoptServerTheme(theme: ThemeManifest, message: string) {
		draft = structuredClone(theme);
		savedFingerprint = themeEditorFingerprint(theme);
		manifestSource = serializeThemeManifest(theme);
		history = new EditorHistory<ThemeManifest>(structuredClone, 100);
		historyVersion += 1;
		manifestError = '';
		operationError = '';
		statusMessage = message;
	}

	async function save() {
		if (!onSave || pendingOperation) return;
		pendingOperation = 'save';
		operationError = '';
		try {
			const result = await onSave(cloneTheme(draft));
			if (result) draft = cloneTheme(result);
			savedFingerprint = themeEditorFingerprint(draft);
			manifestSource = serializeThemeManifest(draft);
			statusMessage = m.common_draft_saved();
		} catch (error) {
			operationError = parseThemeExternalErrorMessage(
				error,
				m.theme_editor_draft_save_failed({}, { locale: activeLocale }),
				activeLocale
			);
		} finally {
			pendingOperation = null;
		}
	}

	async function publish() {
		if (!onPublish || pendingOperation) return;
		pendingOperation = 'publish';
		operationError = '';
		try {
			const result = await onPublish(cloneTheme(draft));
			if (result) draft = cloneTheme(result);
			savedFingerprint = themeEditorFingerprint(draft);
			manifestSource = serializeThemeManifest(draft);
			statusMessage = m.theme_editor_theme_published();
		} catch (error) {
			operationError = parseThemeExternalErrorMessage(
				error,
				m.theme_editor_publish_failed({}, { locale: activeLocale }),
				activeLocale
			);
		} finally {
			pendingOperation = null;
		}
	}

	async function rollback(revision: number): Promise<boolean> {
		if (!onRollback || pendingOperation) return false;
		pendingOperation = 'rollback';
		operationError = '';
		try {
			const result = await onRollback(revision);
			adoptServerTheme(result, m.theme_editor_revision_restored({ revision }));
			return true;
		} catch (error) {
			operationError = parseThemeExternalErrorMessage(
				error,
				m.theme_editor_restore_failed({}, { locale: activeLocale }),
				activeLocale
			);
			return false;
		} finally {
			pendingOperation = null;
		}
	}

	async function confirmRollback() {
		if (!rollbackCandidate) return;
		if (await rollback(rollbackCandidate.revision)) {
			rollbackDialogOpen = false;
			rollbackCandidate = null;
		}
	}

	async function reload(): Promise<boolean> {
		if (!onReload || pendingOperation) return false;
		pendingOperation = 'reload';
		try {
			const result = await onReload();
			adoptServerTheme(result, m.theme_editor_theme_reloaded());
			return true;
		} catch (error) {
			operationError = parseThemeExternalErrorMessage(
				error,
				m.theme_editor_reload_failed({}, { locale: activeLocale }),
				activeLocale
			);
			return false;
		} finally {
			pendingOperation = null;
		}
	}

	async function confirmReload() {
		if (await reload()) reloadDialogOpen = false;
	}

	function previewSceneLabel(value: ThemePreviewScene): string {
		return {
			shell: m.theme_preview_scene_shell(),
			dashboard: m.theme_preview_scene_dashboard(),
			cards: m.theme_preview_scene_cards(),
			composer: m.theme_preview_scene_composer(),
			calendar: m.common_calendar(),
			settings: m.common_settings(),
			forms: m.theme_preview_scene_forms(),
			tables: m.theme_preview_scene_tables(),
			dialog: m.theme_editor_dialog(),
			notices: m.theme_preview_scene_notices(),
			empty: m.theme_preview_scene_empty(),
			loading: m.theme_preview_scene_loading(),
			'image-editor': m.theme_preview_scene_image_editor(),
			'video-editor': m.theme_preview_scene_video_editor()
		}[value];
	}

	function previewViewportLabel(value: ThemePreviewViewport): string {
		return value === 'desktop'
			? m.theme_editor_desktop()
			: value === 'phone'
				? m.theme_editor_phone_width()
				: m.theme_editor_small_phone_width();
	}
</script>

<svelte:window onkeydown={onKeydown} />

{#key activeLocale}
	<div
		class="theme-editor flex min-h-dvh flex-col bg-background lg:h-dvh lg:min-h-0"
		data-testid="theme-editor"
		aria-busy={editorBusy}
		inert={pendingOperation ? true : undefined}
	>
		<header
			class="sticky top-0 z-20 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-background/96 px-3 py-2 backdrop-blur-sm sm:px-4"
		>
			{#if onClose}
				<Button
					size="icon"
					intent="quiet"
					onclick={onClose}
					aria-label={m.common_back()}
					disabled={editorBusy}><ThemeIcon role="arrow-left" class="size-4" /></Button
				>
			{/if}
			<div class="min-w-[10rem] flex-1">
				<Input
					value={draft.name}
					oninput={(event) => updateMetadata('name', event.currentTarget.value)}
					aria-label={m.theme_library_theme_name()}
					class="h-8 border-transparent bg-transparent px-1 text-base font-semibold shadow-none hover:border-border focus-visible:px-2"
				/>
				<p class="truncate px-1 text-xs text-muted-foreground" data-testid="theme-editor-status">
					{hasUnsavedWork
						? m.common_unsaved_changes()
						: status || m.common_revision({ revision: draft.revision })}
					{#if issueCount > 0}
						<span class="text-destructive"
							>· {issueCount === 1
								? m.compose_destination_issue_count_one()
								: m.common_issues({ count: issueCount })}</span
						>{/if}
				</p>
			</div>

			<div class="order-last flex w-full flex-wrap items-center gap-2 lg:order-none lg:w-auto">
				<div
					class="flex items-center rounded-[var(--theme-radius-md,var(--radius))] bg-muted p-0.5"
					role="radiogroup"
					aria-label={m.theme_editor_preview_scheme()}
				>
					{#each ['light', 'dark'] as const as candidate (candidate)}
						<button
							type="button"
							role="radio"
							aria-checked={scheme === candidate}
							class="min-h-8 rounded-[var(--theme-radius-sm,var(--radius))] px-3 text-xs font-medium text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-checked:bg-background aria-checked:text-foreground aria-checked:shadow-sm"
							onclick={() => (scheme = candidate)}
						>
							{candidate === 'light' ? m.sidebar_appearance_light() : m.common_dark()}
						</button>
					{/each}
				</div>
				<Select.Root
					type="single"
					value={scene}
					onValueChange={(value) => value && (scene = value as ThemePreviewScene)}
					><Select.Trigger size="sm" class="min-w-32" aria-label={m.theme_editor_preview_scene()}
						>{previewSceneLabel(scene)}</Select.Trigger
					><Select.Content
						>{#each THEME_PREVIEW_SCENES as value (value)}<Select.Item {value}
								>{previewSceneLabel(value)}</Select.Item
							>{/each}</Select.Content
					></Select.Root
				>
				<div
					class="flex items-center rounded-[var(--theme-radius-md,var(--radius))] bg-muted p-0.5 max-sm:hidden"
					role="radiogroup"
					aria-label={m.theme_editor_preview_viewport()}
				>
					{#each ['desktop', 'phone', 'phone-small'] as const as candidate (candidate)}
						<button
							type="button"
							role="radio"
							aria-checked={viewport === candidate}
							aria-label={previewViewportLabel(candidate)}
							title={previewViewportLabel(candidate)}
							class="min-h-8 rounded-[var(--theme-radius-sm,var(--radius))] px-2.5 text-xs font-medium text-muted-foreground tabular-nums focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-checked:bg-background aria-checked:text-foreground aria-checked:shadow-sm"
							onclick={() => (viewport = candidate)}
						>
							{candidate === 'desktop'
								? m.theme_editor_desktop()
								: candidate === 'phone'
									? '390'
									: '320'}
						</button>
					{/each}
				</div>
			</div>

			<div class="flex items-center gap-1.5">
				<Button
					size="icon"
					intent="quiet"
					onclick={undo}
					disabled={!canUndo || editorBusy}
					aria-label={m.common_undo()}
					title={m.common_undo()}><ThemeIcon role="undo" class="size-4" /></Button
				>
				<Button
					size="icon"
					intent="quiet"
					onclick={redo}
					disabled={!canRedo || editorBusy}
					aria-label={m.common_redo()}
					title={m.common_redo()}><ThemeIcon role="redo" class="size-4" /></Button
				>
				<DropdownMenu.Root>
					<DropdownMenu.Trigger>
						{#snippet child({ props })}
							<Button
								{...props}
								size="icon"
								intent="quiet"
								aria-label={m.common_more_actions()}
								disabled={editorBusy}><ThemeIcon role="more-horizontal" class="size-4" /></Button
							>
						{/snippet}
					</DropdownMenu.Trigger>
					<DropdownMenu.Content class="w-56" align="end">
						<DropdownMenu.Item onclick={randomizeAll} disabled={!schemeManifest}>
							<ThemeIcon role="sparkles" class="size-4" />{m.theme_editor_randomize_theme()}
						</DropdownMenu.Item>
						<DropdownMenu.Item onclick={() => void copyManifest()}>
							<ThemeIcon role="copy" class="size-4" />{m.theme_editor_copy_manifest()}
						</DropdownMenu.Item>
						<DropdownMenu.Separator />
						<DropdownMenu.Item onclick={resetTheme}>
							<ThemeIcon role="history" class="size-4" />{m.theme_editor_reset_theme()}
						</DropdownMenu.Item>
						{#if onReload}
							<DropdownMenu.Item onclick={() => (reloadDialogOpen = true)}>
								<ThemeIcon role="refresh" class="size-4" />{m.theme_editor_reload_latest()}
							</DropdownMenu.Item>
						{/if}
					</DropdownMenu.Content>
				</DropdownMenu.Root>
				<Button
					size="sm"
					intent="ordinary"
					onclick={() => void save()}
					disabled={!onSave || !dirty || manifestSourceDirty || editorBusy}
					>{m.common_save_draft()}</Button
				>
				<Button
					size="sm"
					intent="focal"
					onclick={() => void publish()}
					disabled={!onPublish ||
						!canPublish ||
						editorBusy ||
						manifestSourceDirty ||
						issueCount > 0}
					>{pendingOperation === 'publish'
						? m.theme_editor_publishing()
						: m.theme_editor_publish()}</Button
				>
			</div>
		</header>

		<div class="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(22rem,26rem)_minmax(0,1fr)]">
			<aside
				class="flex min-h-0 min-w-0 flex-col border-border max-lg:border-t lg:border-e"
				aria-label={m.theme_editor_sections()}
			>
				<div
					class="flex gap-0.5 overflow-x-auto border-b border-border px-3 py-2"
					role="tablist"
					aria-label={m.theme_editor_sections()}
				>
					{#each studioTabs as candidate (candidate.id)}
						<button
							type="button"
							role="tab"
							id={`theme-tab-${candidate.id}`}
							aria-selected={tab === candidate.id}
							aria-controls="theme-tab-panel"
							class="min-h-9 shrink-0 rounded-[var(--theme-radius-sm,var(--radius))] px-2 text-[0.8125rem] font-medium whitespace-nowrap text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-selected:bg-muted aria-selected:text-foreground"
							onclick={() => selectTab(candidate.id)}
						>
							{candidate.label}
						</button>
					{/each}
				</div>

				<div
					id="theme-tab-panel"
					role="tabpanel"
					aria-labelledby={`theme-tab-${tab}`}
					class={[
						'min-h-0 flex-1 overflow-y-auto',
						tab === 'essentials' ? 'pb-4' : 'space-y-5 p-4'
					]}
				>
					{#if operationError}
						<InlineNotice
							tone="error"
							size="compact"
							class={tab === 'essentials' ? 'm-4' : undefined}
							message={operationError}
						>
							{#snippet actions()}
								{#if onReload}
									<Button
										size="sm"
										intent="ordinary"
										onclick={() => (reloadDialogOpen = true)}
										disabled={editorBusy}>{m.theme_editor_reload_latest()}</Button
									>
								{/if}
							{/snippet}
						</InlineNotice>
					{/if}

					{#if tab === 'essentials'}
						<ThemeEditorEssentials
							theme={draft}
							{scheme}
							disabled={editorBusy}
							onApply={applyDraft}
							onUploadFont={onUploadFont ? () => selectTab('resources') : undefined}
						/>
						<section class="grid gap-1.5 px-4 pt-5">
							<div class="flex items-center justify-between gap-3">
								<label for="theme-description" class="text-sm font-semibold"
									>{m.theme_editor_description()}</label
								>
								<span class="text-xs text-muted-foreground tabular-nums"
									>{themeCodePointLength(draft.description)}/240</span
								>
							</div>
							<Textarea
								id="theme-description"
								value={draft.description}
								rows={2}
								oninput={(event) => updateMetadata('description', event.currentTarget.value)}
								placeholder={m.theme_editor_description_placeholder()}
								class="min-h-16 resize-y"
							/>
						</section>
					{:else if tab === 'fine-tune'}
						<div class="space-y-3">
							<p class="text-xs leading-relaxed text-muted-foreground">
								{m.theme_studio_fine_tune_description({ scheme: schemeLabel })}
							</p>
							<div class="flex items-center gap-2">
								<Select.Root
									type="single"
									value={panel}
									onValueChange={(value) => value && (panel = value as ThemeEditorPanel)}
								>
									<Select.Trigger class="flex-1" aria-label={m.theme_editor_sections()}
										>{panelLabels[panel]}</Select.Trigger
									>
									<Select.Content>
										{#each guidedPanels as candidate (candidate)}
											<Select.Item value={candidate}>{panelLabels[candidate]}</Select.Item>
										{/each}
									</Select.Content>
								</Select.Root>
								{#if isThemeEditorSection(panel) && schemeManifest}
									<Button size="sm" intent="quiet" onclick={resetSection} disabled={editorBusy}
										>{m.video_editor_settings_reset_section()}</Button
									>
								{/if}
							</div>
						</div>
						{#if !schemeManifest}
							<div
								class="rounded-[var(--theme-radius-lg,var(--radius))] border border-border bg-muted/55 p-4"
							>
								<p class="text-sm font-medium">
									{m.theme_editor_scheme_unsupported({ scheme: schemeLabel })}
								</p>
								<p class="mt-1 text-sm leading-relaxed text-muted-foreground">
									{m.theme_editor_scheme_unsupported_description({ scheme: schemeLabel })}
								</p>
								<Button class="mt-3" size="sm" intent="primary" onclick={addScheme}
									>{m.theme_editor_add_scheme({ scheme: schemeLabel })}</Button
								>
							</div>
						{:else}
							<ThemeEditorTokenPanel
								panel={panel as ThemeEditorSection | 'icons'}
								theme={draft}
								manifest={schemeManifest}
								onUpdateValue={updateValue}
								onUpdateAccent={(hue) =>
									applyDraft(
										m.theme_editor_section_updated({ section: panelLabels.colors.toLowerCase() }),
										updateDitherAccent(cloneTheme(draft), hue),
										'dither-accent'
									)}
								onUpdateTypography={updateTypographyRole}
								onUpdateFontFamily={updateFontFamily}
								onUpdateMotion={updateMotionRecipe}
								onUpdateIconPack={updateIconPack}
								locale={activeLocale}
							/>
							{#if draft.supportedSchemes.length > 1}
								<div class="border-t border-border pt-4">
									<Button
										size="sm"
										intent="destructive"
										onclick={() => (removeSchemeDialogOpen = true)}
									>
										{m.theme_editor_remove_scheme({ scheme: schemeLabel })}
									</Button>
								</div>
							{/if}
						{/if}
					{:else if tab === 'resources'}
						<ThemeEditorResourcesPanel
							theme={draft}
							busy={editorBusy}
							actions={{
								uploadFont: onUploadFont,
								uploadAsset: onUploadAsset,
								remove: onRemoveResource
							}}
							onAdopt={adoptServerTheme}
							onError={(message) => (operationError = message)}
							onPendingChange={(operation) => (pendingOperation = operation)}
							locale={activeLocale}
						/>
					{:else if tab === 'code'}
						<section class="space-y-3" aria-labelledby="manifest-heading">
							<div>
								<h2 id="manifest-heading" class="text-sm font-semibold">
									{m.theme_editor_full_manifest()}
								</h2>
								<p class="mt-1 text-xs leading-relaxed text-muted-foreground">
									{m.theme_editor_full_manifest_description()}
								</p>
							</div>
							<div class="flex gap-2">
								<Button size="sm" intent="quiet" onclick={() => void copyManifest()}
									>{m.common_copy()}</Button
								><Button
									size="sm"
									intent="primary"
									onclick={applyManifestSource}
									disabled={!manifestSourceDirty}>{m.theme_editor_apply_manifest()}</Button
								>
							</div>
							<Textarea
								bind:value={manifestSource}
								class="min-h-[60vh] resize-y font-mono text-xs"
								aria-label={m.theme_editor_manifest_json()}
								aria-invalid={Boolean(manifestError)}
								spellcheck={false}
							/>
							{#if manifestSourceDirty && !manifestError}
								<p class="text-xs text-muted-foreground" role="status">
									{m.theme_editor_apply_before_save()}
								</p>
							{/if}
							{#if manifestError}<p class="text-sm text-destructive" role="alert">
									{manifestError}
								</p>{/if}
						</section>
					{:else}
						<ThemeEditorRevisionsPanel
							{revisions}
							onRestore={(revision) => {
								rollbackCandidate = revision;
								rollbackDialogOpen = true;
							}}
						/>
					{/if}
				</div>
				{#if readabilityShown}
					<ThemeEditorReadability theme={draft} disabled={editorBusy} onApply={applyDraft} />
				{/if}
			</aside>

			<section
				class="flex min-w-0 flex-col gap-2 bg-muted/40 p-3 max-lg:order-first max-lg:h-[24rem] sm:p-4 lg:min-h-0"
				aria-label={m.theme_editor_product_preview()}
			>
				{#if previewTheme.fallbackReason}<InlineNotice
						tone="warning"
						size="compact"
						message={previewFallbackMessage}
					>
						{#snippet actions()}
							{#if previewTheme.fallbackReason === 'unsupported-scheme'}
								<Button size="sm" intent="ordinary" onclick={addScheme}
									>{m.theme_editor_add_scheme({ scheme: schemeLabel })}</Button
								>
							{/if}
						{/snippet}
					</InlineNotice>{/if}
				{#if validationIssues.length > 0}<InlineNotice
						tone="error"
						size="compact"
						label={m.theme_editor_validation_issues()}
					>
						<div class="grid gap-1">
							{#each validationIssues as issue (`${issue.path}:${issue.message}`)}<p
									class="text-xs"
								>
									<span class="font-mono font-semibold">{issue.path}</span>
									{themeValidationIssueMessage(activeLocale)}
								</p>{/each}
						</div>
					</InlineNotice>{/if}
				{#if localValidationError && !(unreadable && readabilityShown)}<InlineNotice
						tone="error"
						size="compact"
						message={m.theme_editor_draft_incomplete({ error: localValidationError })}
					/>{/if}
				<div class="min-h-0 flex-1">
					<ThemePreview
						theme={previewTheme}
						{scene}
						{viewport}
						fill
						class="h-full bg-transparent p-0 sm:p-0"
						label={m.theme_editor_preview_label({
							name: draft.name,
							scheme: effectivePreviewSchemeLabel,
							scene: previewSceneLabel(scene)
						})}
						locale={activeLocale}
						interactive
						{runtime}
					/>
				</div>
			</section>
		</div>

		<div class="sr-only" aria-live="polite">{statusMessage}</div>
	</div>

	<Dialog.Root bind:open={rollbackDialogOpen}>
		<Dialog.Content
			showCloseButton={false}
			class="sm:max-w-md"
			aria-busy={pendingOperation === 'rollback'}
		>
			<Dialog.Header>
				<Dialog.Title>
					{m.theme_editor_restore_title({
						revision: rollbackCandidate?.label ?? m.theme_editor_this_revision()
					})}
				</Dialog.Title>
				<Dialog.Description>{m.theme_editor_restore_description()}</Dialog.Description>
			</Dialog.Header>
			<Dialog.Footer>
				<Button
					intent="quiet"
					disabled={pendingOperation === 'rollback'}
					onclick={() => (rollbackDialogOpen = false)}>{m.common_cancel()}</Button
				>
				<Button
					intent="primary"
					disabled={pendingOperation === 'rollback'}
					onclick={() => void confirmRollback()}
				>
					{pendingOperation === 'rollback'
						? m.theme_editor_restoring()
						: m.theme_editor_restore_revision()}
				</Button>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Root>

	<Dialog.Root bind:open={removeSchemeDialogOpen}>
		<Dialog.Content showCloseButton={false} class="sm:max-w-md">
			<Dialog.Header>
				<Dialog.Title>{m.theme_editor_remove_scheme_title({ scheme: schemeLabel })}</Dialog.Title>
				<Dialog.Description
					>{m.theme_editor_remove_scheme_description({ scheme: schemeLabel })}</Dialog.Description
				>
			</Dialog.Header>
			<Dialog.Footer>
				<Button intent="quiet" onclick={() => (removeSchemeDialogOpen = false)}
					>{m.theme_editor_keep_scheme()}</Button
				>
				<Button intent="destructive" onclick={removeScheme}
					>{m.theme_editor_remove_scheme_action()}</Button
				>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Root>

	<Dialog.Root bind:open={reloadDialogOpen}>
		<Dialog.Content
			showCloseButton={false}
			class="sm:max-w-md"
			aria-busy={pendingOperation === 'reload'}
		>
			<Dialog.Header>
				<Dialog.Title>{m.theme_editor_discard_title()}</Dialog.Title>
				<Dialog.Description>{m.theme_editor_discard_description()}</Dialog.Description>
			</Dialog.Header>
			<Dialog.Footer>
				<Button
					intent="quiet"
					disabled={pendingOperation === 'reload'}
					onclick={() => (reloadDialogOpen = false)}>{m.common_keep_editing()}</Button
				>
				<Button
					intent="destructive"
					disabled={pendingOperation === 'reload'}
					onclick={() => void confirmReload()}
				>
					{pendingOperation === 'reload'
						? m.theme_editor_reloading()
						: m.theme_editor_discard_reload()}
				</Button>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Root>
{/key}
