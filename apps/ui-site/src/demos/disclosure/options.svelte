<script lang="ts">
	import Disclosure from '@openpost/web/lib/components/disclosure.svelte';
	import SettingSwitch from '@openpost/web/lib/components/setting-switch.svelte';

	let comments = $state(true);
	let likes = $state(false);
</script>

<div class="w-full max-w-sm">
	<Disclosure summary="More options" open>
		<SettingSwitch id="allow-comments" label="Allow comments" bind:checked={comments} />
		<SettingSwitch id="hide-likes" label="Hide like count" bind:checked={likes} />
	</Disclosure>
</div>
