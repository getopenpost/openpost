<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	type Props = Omit<HTMLAttributes<HTMLUListElement>, 'children'> & { children: Snippet };

	let { children, class: className, ...rest }: Props = $props();
</script>

<!-- Rows of one kind of thing, parted by hairlines. Fill it with ItemRow. -->
<ul data-slot="item-list" class={['item-list', className]} {...rest}>
	{@render children()}
</ul>
