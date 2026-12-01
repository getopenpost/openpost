<script lang="ts">
	import { onMount } from 'svelte';
	import { setMode, userPrefersMode } from 'mode-watcher';
	import {
		setTelemetryPreference,
		subscribeTelemetryPreference,
		type TelemetryPreferenceStatus
	} from '@openpost/telemetry';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Checkbox } from '#lib/components/ui/checkbox/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import AppSelect from './app-select.svelte';
	import { getCurrentLocale, localeLabels, switchLocale } from '#lib/i18n.ts';
	import { locales, type Locale } from '#lib/paraglide/runtime.js';
	import {
		sidebarPreferences,
		type LandingPreference
	} from '#lib/stores/sidebar-preferences.svelte.ts';
	import { composerPreferences } from '#lib/stores/composer-preferences.svelte.ts';
	import { soundPreferences } from '#lib/stores/sound-preferences.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';

	/**
	 * Browser-local preferences shared by the profile menu dialog and
	 * Settings > Preferences. Every control applies immediately.
	 */
	interface Props {
		/** Called after a preference changes, for a quiet "Saved" status. */
		onChange?: () => void;
	}

	let { onChange }: Props = $props();
	let preference = $state<TelemetryPreferenceStatus>('unavailable');
	onMount(() => subscribeTelemetryPreference((next) => (preference = next)));
	const modes = $derived([
		{ value: 'light' as const, label: m.sidebar_appearance_light() },
		{ value: 'dark' as const, label: m.sidebar_appearance_dark() },
		{ value: 'system' as const, label: m.sidebar_appearance_system() }
	]);

	function changed(apply: () => void) {
		apply();
		onChange?.();
	}
</script>

<div class="grid gap-5">
	<div class="grid gap-2">
		<span id="preferences-appearance" class="text-sm font-medium">{m.sidebar_appearance()}</span>
		<div
			role="group"
			aria-labelledby="preferences-appearance"
			class="flex max-w-md gap-1 rounded-md bg-muted p-1"
		>
			{#each modes as mode (mode.value)}
				<Button
					class="min-h-11 flex-1"
					variant={userPrefersMode.current === mode.value ? 'secondary' : 'ghost'}
					aria-pressed={userPrefersMode.current === mode.value}
					onclick={() => changed(() => setMode(mode.value))}>{mode.label}</Button
				>
			{/each}
		</div>
	</div>
	<div class="grid max-w-md gap-2">
		<Label for="preferences-language">{m.language_label()}</Label>
		<AppSelect
			id="preferences-language"
			class="min-h-11 w-full"
			value={getCurrentLocale()}
			options={locales.map((value) => ({ value, label: localeLabels[value] }))}
			onValueChange={(value) => changed(() => switchLocale(value as Locale))}
		/>
	</div>
	<div class="grid max-w-md gap-2">
		<Label for="preferences-landing">{m.personal_landing()}</Label>
		<AppSelect
			id="preferences-landing"
			class="min-h-11 w-full"
			value={sidebarPreferences.landing}
			options={[
				{ value: 'posts', label: m.sidebar_activity() },
				{ value: 'compose', label: m.sidebar_new_post() }
			]}
			onValueChange={(value) =>
				changed(() => sidebarPreferences.setLanding(value as LandingPreference))}
		/>
	</div>
	<div class="flex min-h-11 max-w-md items-center justify-between gap-3">
		<Label class="flex min-h-11 flex-1 items-center" for="preferences-sidebar-drafts"
			>{m.personal_sidebar_drafts()}</Label
		>
		<Checkbox
			id="preferences-sidebar-drafts"
			checked={sidebarPreferences.draftsVisible}
			onCheckedChange={(checked) =>
				changed(() => sidebarPreferences.setDraftsVisible(checked === true))}
		/>
	</div>
	<div class="flex min-h-11 max-w-md items-center justify-between gap-3">
		<Label class="flex min-h-11 flex-1 items-center" for="preferences-compact-destination-tabs"
			>{m.personal_composer_compact_tabs()}</Label
		>
		<Checkbox
			id="preferences-compact-destination-tabs"
			checked={composerPreferences.compactDestinationTabs}
			onCheckedChange={(checked) =>
				changed(() => composerPreferences.setCompactDestinationTabs(checked === true))}
		/>
	</div>
	<div class="flex min-h-11 max-w-md items-center justify-between gap-3">
		<Label class="flex min-h-11 flex-1 items-center" for="preferences-sounds"
			>{m.sidebar_interface_sounds()}</Label
		>
		<Checkbox
			id="preferences-sounds"
			data-cuelume-toggle={undefined}
			checked={soundPreferences.enabled}
			onCheckedChange={(checked) => changed(() => soundPreferences.setEnabled(checked))}
		/>
	</div>
	<div class="grid max-w-md gap-2 border-t pt-4">
		<span class="text-sm font-medium">{m.personal_usage_data()}</span>
		<p class="text-xs leading-relaxed text-muted-foreground">
			{preference === 'unavailable'
				? m.personal_usage_unavailable()
				: m.telemetry_consent_description()}
		</p>
		{#if preference !== 'unavailable'}
			<AppSelect
				id="preferences-telemetry"
				ariaLabel={m.personal_usage_data()}
				class="min-h-11 w-full"
				value={preference}
				placeholder={m.personal_usage_data()}
				options={[
					{ value: 'persistent', label: m.telemetry_consent_allow() },
					{ value: 'cookieless', label: m.telemetry_consent_cookieless() },
					{ value: 'off', label: m.telemetry_consent_off() }
				]}
				onValueChange={(value) => {
					if (value === 'persistent' || value === 'cookieless' || value === 'off')
						changed(() => setTelemetryPreference(value));
				}}
			/>
		{/if}
	</div>
</div>
