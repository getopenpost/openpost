<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import PersonalPreferencesFields from './personal-preferences-fields.svelte';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
</script>

<Dialog.Root bind:open={ui.isPreferencesOpen}>
	<Dialog.Content class="sm:max-w-xl">
		<Dialog.Header><Dialog.Title>{m.common_preferences()}</Dialog.Title></Dialog.Header>
		<div class="@container"><PersonalPreferencesFields /></div>
	</Dialog.Content>
</Dialog.Root>
