<script lang="ts">
	import PersonalPreferencesFields from '$lib/components/personal-preferences-fields.svelte';
	import { getSettingsAutosave } from '$lib/settings-autosave.svelte';

	const autosave = getSettingsAutosave();
</script>

<PersonalPreferencesFields onChange={() => autosave?.markSaved()} />
