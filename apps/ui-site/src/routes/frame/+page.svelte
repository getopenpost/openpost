<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';

	// The page to open is named after `#`. From here on the address is the app's own.
	onMount(() => void goto(location.hash.slice(1) || '/', { replace: true }));
</script>
