<script lang="ts">
	import { onDestroy, tick } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { countPlatformText, YOUTUBE_DESCRIPTION_MAX_BYTES } from '@openpost/platform-text';
	import { m } from '#lib/paraglide/messages.js';
	import { readCaptionTracks, readLocalizations } from './youtube-languages';
	import type { ComposerSettings, ComposerSettingValue } from './settings-types';

	interface Props {
		field: 'localizations' | 'caption_tracks';
		values: ComposerSettings;
		onChange: (key: string, value: ComposerSettingValue) => void;
		onUploading?: (active: boolean) => void;
		onCaptionUpload?: (file: File) => Promise<string>;
	}
	let { field, values, onChange, onCaptionUpload, onUploading }: Props = $props();
	const tracks = $derived(readCaptionTracks(values.caption_tracks));
	const translations = $derived(readLocalizations(values.localizations));
	let code = $state('');
	let name = $state('');
	let error = $state('');
	let uploading = $state(false);
	let disposed = false;
	onDestroy(() => {
		disposed = true;
		if (uploading) onUploading?.(false);
	});

	function languageCode() {
		error = '';
		try {
			return Intl.getCanonicalLocales(code.trim().replaceAll('_', '-'))[0];
		} catch {
			error = m.compose_translation_invalid();
		}
	}

	async function addTranslation() {
		const language = languageCode();
		if (!language) return;
		if (
			Object.hasOwn(translations, language) ||
			language.toLowerCase() === String(values.default_language).toLowerCase()
		) {
			error = m.compose_translation_duplicate();
			return;
		}
		onChange(field, { ...translations, [language]: { title: '', description: '' } });
		code = '';
		await tick();
		document.getElementById('translated-title-' + language)?.focus();
	}

	async function addTrack(file: File) {
		const language = languageCode();
		if (!language || !onCaptionUpload || uploading) return;
		if (!/\.(vtt|srt)$/i.test(file.name) || !file.size || file.size > 20 * 1024 * 1024) {
			error = m.compose_captions_format();
			return;
		}
		uploading = true;
		onUploading?.(true);
		try {
			const media_id = await onCaptionUpload(file);
			if (disposed) return;
			onChange(field, [
				...tracks,
				{ media_id, language_code: language, name: name.trim(), track_kind: 'standard' }
			]);
			code = '';
			name = '';
		} catch {
			error = m.compose_destination_file_upload_failed();
		} finally {
			uploading = false;
			if (!disposed) onUploading?.(false);
		}
	}
</script>

<div class="mt-2 grid min-w-0 gap-3">
	{#if field === 'localizations'}
		{#each Object.entries(translations) as [language, text] (language)}
			{@const bytes = countPlatformText('youtube', text.description ?? '')}
			<fieldset class="grid min-w-0 gap-2 border-s-2 ps-3" aria-label={language}>
				<div class="flex items-center justify-between gap-2">
					<span class="text-sm font-medium break-all" dir="ltr">{language}</span>
					<Button
						type="button"
						class="size-11"
						variant="ghost"
						aria-label={m.compose_translation_remove({ language })}
						onclick={() => {
							const next = { ...translations };
							delete next[language];
							onChange(field, next);
						}}><ThemeIcon role="close" class="size-4" /></Button
					>
				</div>
				<label class="grid gap-1 text-xs">
					{m.compose_translation_title()}
					<Input
						id={'translated-title-' + language}
						dir="auto"
						class="h-11"
						value={text.title}
						aria-invalid={!text.title.trim() ||
							Array.from(text.title).length > 100 ||
							/[<>]/.test(text.title)}
						oninput={(event) =>
							onChange(field, {
								...translations,
								[language]: { ...text, title: event.currentTarget.value }
							})}
					/>
				</label>
				<label class="grid gap-1 text-xs">
					{m.common_description()}
					<Textarea
						dir="auto"
						value={text.description ?? ''}
						aria-invalid={bytes > YOUTUBE_DESCRIPTION_MAX_BYTES ||
							/[<>]/.test(text.description ?? '')}
						oninput={(event) =>
							onChange(field, {
								...translations,
								[language]: { ...text, description: event.currentTarget.value }
							})}
					/>
				</label>
				<p
					class="text-xs text-muted-foreground"
					class:text-destructive={bytes > YOUTUBE_DESCRIPTION_MAX_BYTES}
				>
					{m.compose_description_bytes({ count: bytes, limit: YOUTUBE_DESCRIPTION_MAX_BYTES })}
				</p>
			</fieldset>
		{/each}
		{#if Object.keys(translations).length && !values.default_language}
			<p role="status" class="text-xs text-muted-foreground">{m.compose_translation_original()}</p>
		{/if}
	{:else}
		{#each tracks as track, index (index)}
			<div class="flex min-w-0 items-center gap-2">
				<span class="text-sm font-medium break-all" dir="ltr">{track.language_code}</span>
				<Input
					class="h-11 min-w-0 flex-1"
					aria-label={m.settings_display_name() + ' (' + track.language_code + ')'}
					placeholder={m.settings_display_name()}
					value={track.name ?? ''}
					oninput={(event) =>
						onChange(
							field,
							tracks.map((item, i) =>
								i === index ? { ...item, name: event.currentTarget.value } : item
							)
						)}
				/>
				<Button
					type="button"
					variant="ghost"
					class="size-11"
					aria-label={m.compose_captions_remove({ language: track.language_code })}
					onclick={() =>
						onChange(
							field,
							tracks.filter((_, i) => i !== index)
						)}
				>
					<ThemeIcon role="close" class="size-4" />
				</Button>
			</div>
		{/each}
	{/if}
	<div class="grid min-w-0 items-end gap-2 sm:grid-cols-2">
		<label class="grid min-w-0 gap-1 text-xs">
			{m.compose_translation_code()}
			<Input
				id={'destination-setting-' + field}
				class="h-11"
				dir="ltr"
				placeholder="pt-BR"
				disabled={uploading}
				bind:value={code}
				oninput={() => (error = '')}
			/>
		</label>
		{#if field === 'localizations'}
			<Button
				type="button"
				class="min-h-11"
				variant="outline"
				disabled={!code.trim()}
				onclick={addTranslation}>{m.compose_translation_add()}</Button
			>
		{:else}
			<label class="grid min-w-0 gap-1 text-xs">
				{m.settings_display_name()}
				<Input class="h-11" disabled={uploading} bind:value={name} />
			</label>
			<label class="grid min-w-0 gap-1 text-xs sm:col-span-2">
				{m.compose_captions_upload()}
				<Input
					type="file"
					class="h-11 min-w-0 file:me-3"
					accept=".vtt,.srt"
					disabled={!code.trim() || uploading || !onCaptionUpload}
					onchange={(event) => {
						const file = event.currentTarget.files?.[0];
						event.currentTarget.value = '';
						if (file) void addTrack(file);
					}}
				/>
			</label>
		{/if}
	</div>
	{#if uploading}<p class="text-xs text-muted-foreground" role="status">
			{m.compose_destination_file_uploading()}
		</p>{/if}
	{#if error}<p class="text-xs text-destructive" role="alert">{error}</p>{/if}
</div>
