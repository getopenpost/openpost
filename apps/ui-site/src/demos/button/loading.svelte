<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';

	let publishing = $state(false);

	function publish() {
		publishing = true;
		setTimeout(() => (publishing = false), 1800);
	}
</script>

<Button disabled={publishing} aria-busy={publishing} onclick={publish}>
	{#if publishing}
		<ProtectedIcon icon="loading" class="animate-spin motion-reduce:animate-none" />
	{/if}
	Publish now
</Button>
<Button disabled>Schedule</Button>
<Button variant="outline" disabled>Save draft</Button>
