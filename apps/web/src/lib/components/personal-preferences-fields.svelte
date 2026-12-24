<script lang="ts">
	import { segments } from '@openpost/ui/motion';
	import { onMount } from 'svelte';
	import { setMode, userPrefersMode } from 'mode-watcher';
	import {
		setTelemetryPreference,
		subscribeTelemetryPreference,
		type TelemetryPreferenceStatus
	} from '@openpost/telemetry';
	import { Button } from '@openpost/ui/components/button';
	import SettingSwitch from '#lib/components/setting-switch.svelte';
	import SettingRow from '#lib/components/setting-row.svelte';
	import AppSelect from './app-select.svelte';
	import { getCurrentLocale, localeLabels, switchLocale } from '#lib/i18n.ts';
	import { locales, type Locale } from '#lib/paraglide/runtime.js';
	import {
		sidebarPreferences,
		type LandingPreference
	} from '#lib/stores/sidebar-preferences.svelte.ts';
	import { composerPreferences } from '#lib/stores/composer-preferences.svelte.ts';
	import { soundPreferences } from '#lib/stores/sound-preferences.svelte.ts';
	import { analyticsCookiesDescription } from '#lib/telemetry.ts';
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
		{ value: 'dark' as const, label: m.common_dark() },
		{ value: 'system' as const, label: m.sidebar_appearance_system() }
	]);

	function changed(apply: () => void) {
		apply();
		onChange?.();
	}
</script>

<div class="divide-y">
	<SettingRow labelId="preferences-appearance-label" label={m.common_appearance()}>
		<div
			id="preferences-appearance"
			role="group"
			aria-labelledby="preferences-appearance-label"
			class="segments flex gap-1 rounded-md bg-muted p-1"
			{@attach segments}
		>
			{#each modes as mode (mode.value)}
				<Button
					class={[
						'min-h-8 flex-1 px-2 [@media(pointer:coarse)]:min-h-11',
						userPrefersMode.current === mode.value
							? 'text-foreground hover:bg-transparent'
							: 'text-muted-foreground'
					]}
					variant="ghost"
					aria-pressed={userPrefersMode.current === mode.value}
					onclick={() => changed(() => setMode(mode.value))}>{mode.label}</Button
				>
			{/each}
		</div>
	</SettingRow>
	<SettingRow for="preferences-language" label={m.common_language()}>
		<AppSelect
			id="preferences-language"
			class="w-full"
			value={getCurrentLocale()}
			options={locales.map((value) => ({ value, label: localeLabels[value] }))}
			onValueChange={(value) => changed(() => switchLocale(value as Locale))}
		/>
	</SettingRow>
	<SettingRow for="preferences-landing" label={m.personal_landing()}>
		<AppSelect
			id="preferences-landing"
			class="w-full"
			value={sidebarPreferences.landing}
			options={[
				{ value: 'compose', label: m.common_new_post() },
				{ value: 'today', label: m.common_today() },
				{ value: 'posts', label: m.common_posts() }
			]}
			onValueChange={(value) =>
				changed(() => sidebarPreferences.setLanding(value as LandingPreference))}
		/>
	</SettingRow>
	<SettingSwitch
		id="preferences-sidebar-drafts"
		class="min-h-14"
		label={m.personal_sidebar_drafts()}
		checked={sidebarPreferences.draftsVisible}
		onCheckedChange={(checked) => changed(() => sidebarPreferences.setDraftsVisible(checked))}
	/>
	<SettingSwitch
		id="preferences-compact-destination-tabs"
		class="min-h-14"
		label={m.personal_composer_compact_tabs()}
		checked={composerPreferences.compactDestinationTabs}
		onCheckedChange={(checked) =>
			changed(() => composerPreferences.setCompactDestinationTabs(checked))}
	/>
	<SettingSwitch
		id="preferences-sounds"
		class="min-h-14"
		label={m.common_interface_sounds()}
		control={{ 'data-cuelume-toggle': undefined }}
		checked={soundPreferences.enabled}
		onCheckedChange={(checked) => changed(() => soundPreferences.setEnabled(checked))}
	/>
	<SettingRow
		id="preferences-telemetry-row"
		label={m.personal_usage_data()}
		description={preference === 'unavailable'
			? m.personal_usage_unavailable()
			: analyticsCookiesDescription()}
	>
		{#if preference !== 'unavailable'}
			<AppSelect
				id="preferences-telemetry"
				ariaLabel={m.personal_usage_data()}
				class="w-full"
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
	</SettingRow>
</div>
