<script lang="ts">
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import PersonalPreferencesFields from './personal-preferences-fields.svelte';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
</script>

<Dialog.Root bind:open={ui.isPreferencesOpen}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header><Dialog.Title>{m.personal_preferences()}</Dialog.Title></Dialog.Header>
		<div class="py-2"><PersonalPreferencesFields /></div>
	</Dialog.Content>
</Dialog.Root>
