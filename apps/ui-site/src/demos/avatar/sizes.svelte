<script lang="ts">
	import * as Avatar from '@openpost/ui/components/avatar';
</script>

{#each ['sm', 'default', 'lg'] as const as size (size)}
	<Avatar.Root {size}><Avatar.Fallback>MR</Avatar.Fallback></Avatar.Root>
{/each}
