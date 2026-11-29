<script lang="ts">
	import { toUserMessage } from '$lib/errors';
	import { m } from '$lib/paraglide/messages';
	import { formatBytes as formatByteSize } from '$lib/byte-size';
	import { resolveAppPath } from '$lib/app-path';
	import AppSelect from '$lib/components/app-select.svelte';
	import { EditorSwitch, SliderRow } from '$lib/components/editor-density';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Slider } from '$lib/components/ui/slider';
	import * as Dialog from '$lib/components/ui/dialog';
	import {
		INTERFACE_SOUND_THEMES,
		soundPreferences,
		type InterfaceSoundTheme
	} from '$lib/stores/sound-preferences.svelte';
	import type { ThemeIconRole } from '$lib/themes';
	import { ProtectedIcon, ThemeIcon } from '$lib/themes/icons';
	import { mediaPool } from '$lib/video-editor/media/pool.svelte';
	import { editorSession } from '$lib/video-editor/editor.svelte';
	import {
		AUTO_SAVE_INTERVAL_MINUTES,
		DEFAULT_EDITOR_SETTINGS,
		editorSettings,
		type EditorSettingsValue
	} from '$lib/video-editor/settings/editor-settings.svelte';
	import {
		clearProjectDerivedCaches,
		deleteProjectProxies,
		generateRecommendedProxies,
		projectProxyCount,
		recommendedProxyMedia,
		regenerateProjectThumbnails,
		type MaintenanceBatchResult,
		type MaintenanceProgress
	} from '$lib/video-editor/settings/storage-maintenance';
	import { proxyCacheBytes } from '$lib/video-editor/media/proxy-client';
	import { timelineStore } from '$lib/video-editor/timeline/stores/timeline-store.svelte';
	import {
		TRANSCRIPTION_LANGUAGE_OPTIONS,
		TRANSCRIPTION_MODEL_OPTIONS,
		TRANSCRIPTION_QUANTIZATION_OPTIONS
	} from '$lib/video-editor/transcript/engine/models';
	import type {
		TranscriptionModel,
		TranscriptionQuantization
	} from '@openpost/editor-shared/transcript';
	import {
		transcriptionLanguageUiLabel,
		transcriptionModelUiLabel,
		transcriptionQuantizationUiLabel
	} from '$lib/video-editor/transcript/engine/model-i18n';
	import LocalModelsList from './local-models-list.svelte';
	import { previewEditorSound } from '$lib/video-editor/sounds/editor-sounds';
	import {
		CAPTION_STYLE_PRESETS,
		type CaptionStylePresetId
	} from '$lib/video-editor/typography/caption-style-presets';
	import { captionStylePresetLabel } from '$lib/video-editor/typography/caption-style-i18n';

	import type { EditorSettingsSection as Section } from '$lib/video-editor/shell/editor-dialogs.svelte';
	type StorageAction = 'cache' | 'thumbnails' | 'generate-proxies' | 'delete-proxies';
	type TimelineToggle =
		| 'snapByDefault'
		| 'canvasSnapEnabled'
		| 'showWaveforms'
		| 'showFilmstrips'
		| 'extractFilmstrips';

	let {
		open = $bindable(false),
		section = $bindable('general')
	}: { open?: boolean; section?: Section } = $props();
	let working = $state<StorageAction | null>(null);
	let progress = $state<MaintenanceProgress | null>(null);
	let feedback = $state<{ tone: 'success' | 'error'; text: string } | null>(null);
	let confirmCacheClear = $state(false);
	// Bumped after storage work so the proxy cache size is read again.
	let storageRevision = $state(0);

	const media = $derived(mediaPool.mediaList);
	const missingProxyCount = $derived(recommendedProxyMedia(media).length);
	const proxyCount = $derived(projectProxyCount(media));
	const proxyBytes = $derived.by(() => {
		void storageRevision;
		return open && section === 'storage' ? proxyCacheBytes() : 0;
	});

	const sections: Array<{ id: Section; label: () => string; themeIcon: ThemeIconRole }> = [
		{ id: 'general', label: m.video_editor_settings_general, themeIcon: 'settings' },
		{ id: 'timeline', label: m.video_editor_settings_timeline, themeIcon: 'layout' },
		{ id: 'ai', label: m.video_editor_settings_ai, themeIcon: 'sparkles' },
		{ id: 'models', label: m.video_editor_settings_models, themeIcon: 'download' },
		{ id: 'storage', label: m.video_editor_settings_storage, themeIcon: 'storage' }
	];

	const SECTION_KEYS = {
		general: ['autoSaveIntervalMinutes', 'maxUndoHistory'],
		timeline: [
			'snapByDefault',
			'canvasSnapEnabled',
			'showWaveforms',
			'showFilmstrips',
			'extractFilmstrips'
		],
		ai: [
			'defaultTranscriptionModel',
			'defaultTranscriptionLanguage',
			'defaultTranscriptionQuantization',
			'captionSearchMode',
			'defaultCaptionStylePresetId'
		]
	} satisfies Partial<Record<Section, Array<keyof EditorSettingsValue>>>;

	const timelineToggles = $derived<
		Array<{ key: TimelineToggle; label: string; description: string }>
	>([
		{
			key: 'snapByDefault',
			label: m.video_editor_settings_snap_default(),
			description: m.video_editor_settings_snap_default_description()
		},
		{
			key: 'canvasSnapEnabled',
			label: m.video_editor_settings_canvas_snap(),
			description: m.video_editor_settings_canvas_snap_description()
		},
		{
			key: 'showWaveforms',
			label: m.video_editor_settings_show_waveforms(),
			description: m.video_editor_settings_show_waveforms_description()
		},
		{
			key: 'showFilmstrips',
			label: m.video_editor_settings_show_filmstrips(),
			description: m.video_editor_settings_show_filmstrips_description()
		},
		{
			key: 'extractFilmstrips',
			label: m.video_editor_settings_extract_filmstrips(),
			description: m.video_editor_settings_extract_filmstrips_description()
		}
	]);

	function formatBytes(bytes: number): string {
		return formatByteSize(bytes, { base: 'iec' }) ?? '-';
	}

	function showSection(id: Section): void {
		section = id;
		feedback = null;
		confirmCacheClear = false;
	}

	function setBoolean(key: TimelineToggle, value: boolean): void {
		editorSettings.set(key, value);
		if (key === 'snapByDefault') timelineStore._setSnapEnabled(value);
	}

	function setUndoDepth(value: number): void {
		editorSettings.set('maxUndoHistory', value);
		timelineStore._setMaxUndoHistory(editorSettings.maxUndoHistory);
	}

	function setPeriodicAutosave(enabled: boolean): void {
		editorSettings.set('autoSaveIntervalMinutes', enabled ? 5 : 0);
		editorSession.configurePeriodicAutosave();
	}

	function setPeriodicAutosaveInterval(value: number): void {
		editorSettings.set('autoSaveIntervalMinutes', value);
		editorSession.configurePeriodicAutosave();
	}

	function resetSection(id: keyof typeof SECTION_KEYS): void {
		for (const key of SECTION_KEYS[id]) editorSettings.set(key, DEFAULT_EDITOR_SETTINGS[key]);
		if (id === 'general') {
			soundPreferences.reset();
			editorSession.configurePeriodicAutosave();
			timelineStore._setMaxUndoHistory(editorSettings.maxUndoHistory);
		}
		if (id === 'timeline') timelineStore._setSnapEnabled(editorSettings.snapByDefault);
		feedback = { tone: 'success', text: m.video_editor_settings_reset_done() };
	}

	function soundThemeLabel(theme: InterfaceSoundTheme): string {
		if (theme === 'velvet') return m.video_editor_settings_sound_theme_velvet();
		if (theme === 'crisp') return m.video_editor_settings_sound_theme_crisp();
		return m.video_editor_settings_sound_theme_signature();
	}

	function setSoundTheme(theme: InterfaceSoundTheme): void {
		soundPreferences.setTheme(theme);
		previewEditorSound(theme);
	}

	function resultFeedback(result: MaintenanceBatchResult): void {
		if (result.total === 0) {
			feedback = { tone: 'success', text: m.video_editor_settings_nothing_to_do() };
			return;
		}
		if (result.failedMediaIds.length === 0) {
			feedback = {
				tone: 'success',
				text: m.video_editor_settings_items_done({ count: result.succeeded })
			};
			return;
		}
		feedback = {
			tone: 'error',
			text: m.video_editor_settings_items_partial({
				done: result.succeeded,
				total: result.total
			})
		};
	}

	async function runStorageAction(
		id: StorageAction,
		action: (onProgress: (value: MaintenanceProgress) => void) => Promise<MaintenanceBatchResult>
	): Promise<void> {
		if (working) return;
		working = id;
		progress = null;
		feedback = null;
		try {
			resultFeedback(await action((value) => (progress = value)));
		} catch (error) {
			feedback = {
				tone: 'error',
				text: toUserMessage(error, m.video_editor_storage_action_failed())
			};
		} finally {
			working = null;
			progress = null;
			storageRevision += 1;
		}
	}

	function actionText(id: StorageAction, idle: string): string {
		return working === id && progress ? `${progress.done}/${progress.total}` : idle;
	}
</script>

{#snippet sectionHeader(id: string, title: string, description?: string, reset?: () => void)}
	<div class="flex items-center justify-between gap-3 pb-1">
		<div class="min-w-0">
			<h3 {id} class="text-sm font-medium">{title}</h3>
			{#if description}
				<p class="mt-0.5 text-xs text-[var(--video-editor-muted)]">{description}</p>
			{/if}
		</div>
		{#if reset}
			<Button class="shrink-0" type="button" variant="ghost" size="sm" onclick={reset}>
				<ThemeIcon role="undo" class="size-3.5" />
				{m.video_editor_settings_reset_section()}
			</Button>
		{/if}
	</div>
{/snippet}

{#snippet rowText(title: string, description?: string, forId?: string)}
	<div class="min-w-0 flex-1">
		{#if forId}
			<label for={forId} class="text-sm">{title}</label>
		{:else}
			<p class="text-sm">{title}</p>
		{/if}
		{#if description}
			<p class="mt-0.5 text-xs text-[var(--video-editor-muted)]">{description}</p>
		{/if}
	</div>
{/snippet}

{#snippet spinner(id: StorageAction)}
	{#if working === id}<ProtectedIcon
			icon="loading"
			class="size-3.5 animate-spin motion-reduce:animate-none"
		/>{/if}
{/snippet}

<Dialog.Root bind:open>
	<Dialog.Content
		class="video-editor-theme flex h-[min(640px,85vh)] w-[min(860px,94vw)] max-w-none flex-col gap-0 overflow-hidden border-border bg-popover p-0 text-popover-foreground shadow-2xl sm:max-w-none"
	>
		<Dialog.Header class="border-b border-border px-5 py-3 pe-14">
			<Dialog.Title class="text-base">{m.video_editor_settings_title()}</Dialog.Title>
			<Dialog.Description class="text-xs text-[var(--video-editor-muted)]">
				{m.video_editor_settings_description()}
			</Dialog.Description>
		</Dialog.Header>

		<div class="flex min-h-0 flex-1 flex-col sm:flex-row">
			<nav
				class="flex shrink-0 gap-1 overflow-x-auto border-b border-border p-2 sm:w-44 sm:flex-col sm:border-e sm:border-b-0"
				aria-label={m.video_editor_settings_sections()}
			>
				{#each sections as item (item.id)}
					<button
						type="button"
						class="flex min-h-8 shrink-0 items-center gap-2 rounded-md px-3 text-start text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-ring data-[active=true]:bg-selection data-[active=true]:text-selection-foreground [@media(pointer:coarse)]:min-h-11"
						data-active={section === item.id}
						aria-current={section === item.id ? 'page' : undefined}
						data-cuelume-toggle="select"
						onclick={() => showSection(item.id)}
					>
						<ThemeIcon role={item.themeIcon} class="size-3.5" />
						{item.label()}
					</button>
				{/each}
			</nav>

			<div class="min-h-0 flex-1 overflow-y-auto px-5 py-4">
				{#if feedback}
					<p
						class={[
							'mb-3 text-xs',
							feedback.tone === 'error' ? 'text-destructive' : 'text-[var(--video-editor-muted)]'
						]}
						role="status"
					>
						{feedback.text}
					</p>
				{/if}

				{#if section === 'general'}
					<section aria-labelledby="settings-general-title">
						{@render sectionHeader(
							'settings-general-title',
							m.video_editor_settings_general(),
							undefined,
							() => resetSection('general')
						)}
						<div class="divide-y divide-border">
							<div class="flex flex-wrap items-center justify-between gap-4 py-3">
								{@render rowText(m.language_label())}
								<a
									class="text-xs text-[var(--video-editor-focus)] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
									href={resolveAppPath('/settings?tab=profile')}
								>
									{m.video_editor_settings_language_link()}
								</a>
							</div>
							<div class="space-y-3 py-3">
								<div class="flex items-center justify-between gap-4">
									{@render rowText(
										m.video_editor_settings_periodic_autosave(),
										m.video_editor_settings_periodic_autosave_description()
									)}
									<EditorSwitch
										label={m.video_editor_settings_periodic_autosave()}
										checked={editorSettings.autoSaveIntervalMinutes > 0}
										onchange={setPeriodicAutosave}
									/>
								</div>
								{#if editorSettings.autoSaveIntervalMinutes > 0}
									<div>
										<div class="flex items-center justify-between gap-3 text-xs">
											<span>{m.video_editor_settings_autosave_interval()}</span>
											<span class="text-[var(--video-editor-muted)] tabular-nums">
												{m.video_editor_settings_autosave_interval_minutes({
													count: editorSettings.autoSaveIntervalMinutes
												})}
											</span>
										</div>
										<Slider
											class="mt-3"
											min={AUTO_SAVE_INTERVAL_MINUTES[0]}
											max={AUTO_SAVE_INTERVAL_MINUTES.at(-1)}
											step={5}
											value={editorSettings.autoSaveIntervalMinutes}
											ariaLabel={m.video_editor_settings_autosave_interval()}
											onValueChange={setPeriodicAutosaveInterval}
										/>
									</div>
								{/if}
							</div>
							<div class="space-y-3 py-3">
								<div class="flex items-center justify-between gap-4">
									{@render rowText(
										m.video_editor_settings_interface_sounds(),
										m.video_editor_settings_interface_sounds_description()
									)}
									<EditorSwitch
										label={m.video_editor_settings_interface_sounds()}
										checked={soundPreferences.enabled}
										onchange={(enabled) => soundPreferences.setEnabled(enabled)}
									/>
								</div>
								{#if soundPreferences.enabled}
									<SliderRow
										label={m.video_editor_settings_sound_volume()}
										value={soundPreferences.volume}
										min={0}
										max={1}
										step={0.05}
										precision={0}
										displayScale={100}
										suffix="%"
										onValueChange={(value) => soundPreferences.setVolume(value)}
										onValueCommit={() => previewEditorSound(soundPreferences.theme)}
									/>
									<div class="flex flex-wrap items-center justify-between gap-3">
										<label for="editor-sound-theme" class="text-xs">
											{m.video_editor_settings_sound_theme()}
										</label>
										<div class="flex items-center gap-2">
											<AppSelect
												id="editor-sound-theme"
												value={soundPreferences.theme}
												ariaLabel={m.video_editor_settings_sound_theme()}
												options={INTERFACE_SOUND_THEMES.map((theme) => ({
													value: theme,
													label: soundThemeLabel(theme)
												}))}
												onValueChange={(value) => setSoundTheme(value as InterfaceSoundTheme)}
												class="h-8 w-40"
											/>
											<Button
												type="button"
												variant="outline"
												size="sm"
												onclick={() => previewEditorSound(soundPreferences.theme)}
											>
												{m.video_editor_settings_sound_preview()}
											</Button>
										</div>
									</div>
								{/if}
							</div>
							<div class="flex items-center justify-between gap-4 py-3">
								{@render rowText(
									m.video_editor_settings_undo_depth(),
									m.video_editor_settings_undo_depth_description(),
									'undo-depth'
								)}
								<Input
									id="undo-depth"
									type="number"
									min="10"
									max="200"
									step="10"
									class="h-8 w-20 shrink-0 text-end text-xs"
									value={editorSettings.maxUndoHistory}
									onchange={(event) => setUndoDepth(event.currentTarget.valueAsNumber)}
								/>
							</div>
						</div>
					</section>
				{:else if section === 'timeline'}
					<section aria-labelledby="settings-timeline-title">
						{@render sectionHeader(
							'settings-timeline-title',
							m.video_editor_settings_timeline(),
							undefined,
							() => resetSection('timeline')
						)}
						<div class="divide-y divide-border">
							{#each timelineToggles as setting (setting.key)}
								<div class="flex items-center justify-between gap-4 py-3">
									{@render rowText(setting.label, setting.description)}
									<EditorSwitch
										label={setting.label}
										checked={editorSettings[setting.key]}
										onchange={(value) => setBoolean(setting.key, value)}
									/>
								</div>
							{/each}
						</div>
					</section>
				{:else if section === 'ai'}
					<section aria-labelledby="settings-ai-title">
						{@render sectionHeader(
							'settings-ai-title',
							m.video_editor_settings_ai(),
							m.video_editor_settings_ai_description(),
							() => resetSection('ai')
						)}
						<div class="divide-y divide-border">
							<div class="flex flex-wrap items-center justify-between gap-3 py-3">
								{@render rowText(
									m.video_editor_transcribe_model(),
									undefined,
									'editor-transcription-model'
								)}
								<AppSelect
									id="editor-transcription-model"
									value={editorSettings.defaultTranscriptionModel}
									ariaLabel={m.video_editor_transcribe_model()}
									options={TRANSCRIPTION_MODEL_OPTIONS.map((option) => ({
										value: option.value,
										label: transcriptionModelUiLabel(option.value)
									}))}
									onValueChange={(value) =>
										editorSettings.set('defaultTranscriptionModel', value as TranscriptionModel)}
									class="h-8 w-64 max-w-full"
								/>
							</div>
							<div class="flex flex-wrap items-center justify-between gap-3 py-3">
								{@render rowText(
									m.video_editor_transcribe_language(),
									undefined,
									'editor-transcription-language'
								)}
								<AppSelect
									id="editor-transcription-language"
									value={editorSettings.defaultTranscriptionLanguage}
									ariaLabel={m.video_editor_transcribe_language()}
									options={TRANSCRIPTION_LANGUAGE_OPTIONS.map((option) => ({
										value: option.value,
										label: transcriptionLanguageUiLabel(option.value)
									}))}
									onValueChange={(value) =>
										editorSettings.set('defaultTranscriptionLanguage', value)}
									class="h-8 w-64 max-w-full"
								/>
							</div>
							<div class="flex flex-wrap items-center justify-between gap-3 py-3">
								{@render rowText(
									m.video_editor_transcribe_quality(),
									undefined,
									'editor-transcription-quality'
								)}
								<AppSelect
									id="editor-transcription-quality"
									value={editorSettings.defaultTranscriptionQuantization}
									ariaLabel={m.video_editor_transcribe_quality()}
									options={TRANSCRIPTION_QUANTIZATION_OPTIONS.map((option) => ({
										value: option.value,
										label: transcriptionQuantizationUiLabel(option.value)
									}))}
									disabled={editorSettings.defaultTranscriptionModel === 'parakeet-tdt-v3'}
									onValueChange={(value) =>
										editorSettings.set(
											'defaultTranscriptionQuantization',
											value as TranscriptionQuantization
										)}
									class="h-8 w-64 max-w-full"
								/>
							</div>
							<div class="flex flex-wrap items-center justify-between gap-3 py-3">
								{@render rowText(
									m.video_editor_settings_caption_search_mode(),
									m.video_editor_settings_caption_search_mode_description(),
									'editor-caption-search-mode'
								)}
								<AppSelect
									id="editor-caption-search-mode"
									value={editorSettings.captionSearchMode}
									ariaLabel={m.video_editor_settings_caption_search_mode()}
									options={[
										{ value: 'keyword', label: m.video_editor_scene_search_mode_keyword() },
										{ value: 'semantic', label: m.video_editor_scene_search_mode_semantic() }
									]}
									onValueChange={(value) =>
										editorSettings.set('captionSearchMode', value as 'keyword' | 'semantic')}
									class="h-8 w-64 max-w-full"
								/>
							</div>
							<div class="flex flex-wrap items-center justify-between gap-3 py-3">
								{@render rowText(
									m.video_editor_settings_default_caption_style(),
									m.video_editor_settings_default_caption_style_description(),
									'editor-default-caption-style'
								)}
								<AppSelect
									id="editor-default-caption-style"
									value={editorSettings.defaultCaptionStylePresetId}
									ariaLabel={m.video_editor_settings_default_caption_style()}
									options={CAPTION_STYLE_PRESETS.map((preset) => ({
										value: preset.id,
										label: captionStylePresetLabel(preset.id)
									}))}
									onValueChange={(value) =>
										editorSettings.set(
											'defaultCaptionStylePresetId',
											value as CaptionStylePresetId
										)}
									class="h-8 w-64 max-w-full"
								/>
							</div>
						</div>
					</section>
				{:else if section === 'storage'}
					<section aria-labelledby="settings-storage-title">
						{@render sectionHeader(
							'settings-storage-title',
							m.video_editor_settings_storage(),
							m.video_editor_settings_storage_description()
						)}
						<div class="divide-y divide-border">
							{#if missingProxyCount > 0}
								<div class="flex flex-wrap items-center justify-between gap-3 py-3">
									{@render rowText(
										m.video_editor_settings_generate_proxies(),
										m.video_editor_settings_generate_proxies_description({
											count: missingProxyCount
										})
									)}
									<Button
										type="button"
										variant="outline"
										size="sm"
										disabled={working !== null}
										onclick={() =>
											void runStorageAction('generate-proxies', (onProgress) =>
												generateRecommendedProxies(media, onProgress)
											)}
									>
										{@render spinner('generate-proxies')}
										{actionText('generate-proxies', m.video_editor_settings_generate())}
									</Button>
								</div>
							{/if}
							{#if media.length > 0}
								<div class="py-3">
									<div class="flex flex-wrap items-center justify-between gap-3">
										{@render rowText(
											m.video_editor_settings_clear_cache(),
											m.video_editor_settings_clear_cache_description({ count: media.length })
										)}
										<Button
											type="button"
											variant="outline"
											size="sm"
											disabled={working !== null}
											onclick={() => (confirmCacheClear = true)}
										>
											{@render spinner('cache')}
											{actionText('cache', m.video_editor_settings_clear())}
										</Button>
									</div>
									{#if confirmCacheClear}
										<div class="mt-2 flex flex-wrap items-center justify-end gap-2">
											<p class="me-auto text-xs text-warning-foreground">
												{m.video_editor_settings_clear_cache_confirm()}
											</p>
											<Button
												type="button"
												variant="ghost"
												size="sm"
												onclick={() => (confirmCacheClear = false)}
											>
												{m.common_cancel()}
											</Button>
											<Button
												type="button"
												size="sm"
												onclick={() => {
													confirmCacheClear = false;
													void runStorageAction('cache', (onProgress) =>
														clearProjectDerivedCaches(media, onProgress)
													);
												}}
											>
												{m.video_editor_settings_clear_derived_data()}
											</Button>
										</div>
									{/if}
								</div>
								<div class="flex flex-wrap items-center justify-between gap-3 py-3">
									{@render rowText(
										m.video_editor_settings_regenerate_thumbnails(),
										m.video_editor_settings_regenerate_thumbnails_description()
									)}
									<Button
										type="button"
										variant="outline"
										size="sm"
										disabled={working !== null}
										onclick={() =>
											void runStorageAction('thumbnails', (onProgress) =>
												regenerateProjectThumbnails(media, onProgress)
											)}
									>
										{@render spinner('thumbnails')}
										{actionText('thumbnails', m.video_editor_settings_regenerate())}
									</Button>
								</div>
							{/if}
							{#if proxyCount > 0}
								<div class="flex flex-wrap items-center justify-between gap-3 py-3">
									<div class="min-w-0 flex-1">
										<p class="text-sm">{m.video_editor_settings_delete_proxies()}</p>
										<p class="mt-0.5 text-xs text-[var(--video-editor-muted)]">
											{m.video_editor_settings_delete_proxies_description({ count: proxyCount })}
											{m.video_editor_settings_proxy_cache_size({ size: formatBytes(proxyBytes) })}
										</p>
									</div>
									<Button
										type="button"
										variant="outline"
										size="sm"
										disabled={working !== null}
										onclick={() =>
											void runStorageAction('delete-proxies', (onProgress) =>
												deleteProjectProxies(media, onProgress)
											)}
									>
										{@render spinner('delete-proxies')}
										{actionText('delete-proxies', m.common_delete())}
									</Button>
								</div>
							{/if}
						</div>
					</section>
				{:else if section === 'models'}
					<section aria-labelledby="settings-models-title">
						{@render sectionHeader(
							'settings-models-title',
							m.video_editor_settings_models(),
							m.video_editor_settings_local_models_description()
						)}
						<div class="mt-2">
							<LocalModelsList />
						</div>
					</section>
				{/if}
			</div>
		</div>

		<Dialog.Footer class="border-t border-border px-5 py-3">
			{#if working}<span
					class="me-auto flex items-center gap-2 text-xs text-[var(--video-editor-muted)]"
					><ProtectedIcon
						icon="loading"
						class="size-3.5 animate-spin motion-reduce:animate-none"
					/>{m.video_editor_settings_working()}</span
				>{/if}
			<Button type="button" onclick={() => (open = false)}>
				{m.common_done()}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
