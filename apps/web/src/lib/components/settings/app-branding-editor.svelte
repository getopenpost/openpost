<script lang="ts" module>
	import type { AppBrandingImageInput } from '@openpost/query-catalog';

	export type AppBrandingSave = {
		/** The revision this form started from, so a change made elsewhere meanwhile is a conflict. */
		expected_revision: number;
		enabled: boolean;
		profile: { display_name: string; logo?: AppBrandingImageInput };
	};
</script>

<script lang="ts">
	import { untrack } from 'svelte';
	import {
		defaultAppBranding,
		type AppBrandingProfile,
		type AppBrandingSettings
	} from '@openpost/query-catalog';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import { toUserMessage, UserFacingError } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import SettingSwitch from '#lib/components/setting-switch.svelte';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import FileUploadButton from '#lib/components/file-upload-button.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import SettingsSaveBar from '#lib/components/settings-save-bar.svelte';
	import Logo from '#lib/components/Logo.svelte';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	let {
		settings,
		onSave
	}: {
		settings: AppBrandingSettings;
		onSave: (body: AppBrandingSave) => Promise<void>;
	} = $props();

	const initial = untrack(() => settings.organization);
	const initialEnabled = untrack(() => settings.enabled);
	const initialRevision = untrack(() => settings.revision);
	const unsavedChanges = getOptionalUnsavedChanges();

	let enabled = $state(initialEnabled);
	let name = $state(initial.display_name);
	let logo = $state<AppBrandingImageInput | undefined>(
		initial.logo ? { id: initial.logo.id } : undefined
	);
	let logoPreview = $state(initial.logo?.url);
	let reading = $state(false);
	let saving = $state(false);
	let error = $state('');
	let upload = 0;

	const dirty = $derived(
		enabled !== initialEnabled ||
			name !== initial.display_name ||
			(logo?.id ?? '') !== (initial.logo?.id ?? '') ||
			Boolean(logo?.content_base64)
	);
	const preview = $derived.by(() => {
		const profile: AppBrandingProfile = { display_name: name.trim() || initial.display_name };
		if (logoPreview) profile.logo = { id: logo?.id ?? 'preview', url: logoPreview };
		return profile;
	});

	$effect(() => {
		unsavedChanges?.set('app-branding', dirty || reading, m.settings_unsaved_changes());
		return () => unsavedChanges?.clear('app-branding');
	});

	// The app around the form wears the change until it is saved or left.
	$effect(() => {
		appBranding.tryOn(dirty ? (enabled ? preview : defaultAppBranding) : null);
		return () => appBranding.tryOn(null);
	});

	function readImage(file: File) {
		return new Promise<string>((resolve, reject) => {
			const reader = new FileReader();
			reader.onload = () => resolve(String(reader.result));
			reader.onerror = () => reject(new Error(m.app_branding_image_error()));
			reader.readAsDataURL(file);
		});
	}

	function imageSize(source: string) {
		return new Promise<{ width: number; height: number }>((resolve, reject) => {
			const image = new Image();
			image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
			image.onerror = () => reject(new Error(m.app_branding_image_error()));
			image.src = source;
		});
	}

	async function chooseLogo(file: File) {
		const current = ++upload;
		reading = true;
		error = '';
		try {
			if (file.size > 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
				throw new UserFacingError(m.app_branding_image_help());
			const data = await readImage(file);
			const { width, height } = await imageSize(data);
			if (width !== height || width > 2048) throw new UserFacingError(m.app_branding_image_help());
			if (current !== upload) return;
			logo = { content_base64: data.slice(data.indexOf(',') + 1) };
			logoPreview = data;
		} catch (cause) {
			if (current === upload) error = toUserMessage(cause, m.app_branding_image_error());
		} finally {
			if (current === upload) reading = false;
		}
	}

	function removeLogo() {
		upload++;
		reading = false;
		logo = undefined;
		logoPreview = undefined;
	}

	async function submit() {
		saving = true;
		error = '';
		try {
			await onSave({
				expected_revision: initialRevision,
				enabled,
				profile: { display_name: name.trim(), logo }
			});
		} catch (cause) {
			error = toUserMessage(cause, m.app_branding_save_error());
		} finally {
			saving = false;
		}
	}
</script>

<section
	id="app-branding"
	class="space-y-5"
	aria-label={m.app_branding_title()}
	data-testid="app-branding"
>
	<SectionHeader title={m.app_branding_title()} />
	{#if error}<InlineNotice tone="error" message={error} />{/if}
	<form
		class="space-y-6"
		onsubmit={(event) => {
			event.preventDefault();
			void submit();
		}}
	>
		<fieldset disabled={saving} class="min-w-0 space-y-6">
			<SettingSwitch
				id="app-branding-enabled"
				label={m.app_branding_enable()}
				description={m.app_branding_enable_help()}
				bind:checked={enabled}
			/>

			<div class="grid gap-6 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-start">
				<div class="space-y-2">
					<p class="text-sm font-medium">{m.brand_logo()}</p>
					<div class="flex items-center gap-3">
						<div
							class="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted/30"
						>
							{#if logoPreview}
								<img src={logoPreview} alt={m.brand_logo()} class="size-full object-contain" />
							{:else}
								<ThemeIcon role="image" class="size-5 text-muted-foreground" />
							{/if}
						</div>
						<div class="flex flex-wrap gap-2">
							<FileUploadButton
								id="app-branding-logo"
								label={logoPreview ? m.common_replace() : m.common_upload()}
								accept="image/png,image/jpeg,image/webp"
								ariaLabel={m.brand_logo()}
								ariaDescribedBy="app-branding-logo-help"
								disabled={saving}
								onfile={(file) => void chooseLogo(file)}
							/>
							{#if logoPreview}
								<Button variant="ghost" onclick={removeLogo}>{m.common_remove()}</Button>
							{/if}
						</div>
					</div>
					<p id="app-branding-logo-help" class="text-xs text-muted-foreground">
						{m.app_branding_image_help()}
					</p>
				</div>
				<div class="max-w-sm min-w-0 space-y-2">
					<Label for="app-branding-name">{m.app_branding_name()}</Label>
					<Input id="app-branding-name" bind:value={name} maxlength={60} required />
				</div>
			</div>

			<div class="space-y-2">
				<p class="text-sm font-medium">{m.compose_preview()}</p>
				<div
					class="flex max-w-xs items-center rounded-md border bg-sidebar px-3 py-2.5 text-sidebar-foreground"
				>
					<Logo branding={preview} showText width={24} height={24} />
				</div>
			</div>
		</fieldset>
		<SettingsSaveBar
			type="submit"
			dirty={dirty || reading}
			{saving}
			invalidReason={reading
				? m.common_loading()
				: !name.trim()
					? m.app_branding_name_required()
					: ''}
		/>
	</form>
</section>
