<script lang="ts">
	import PersonalPreferencesFields from '#lib/components/personal-preferences-fields.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { getSettingsAutosave } from '#lib/settings-autosave.svelte.ts';

	const autosave = getSettingsAutosave();
</script>

<div class="max-w-md space-y-4">
	<p class="text-sm text-muted-foreground">{m.personal_preferences_scope()}</p>
	<PersonalPreferencesFields onChange={() => autosave?.markSaved()} />
</div>
