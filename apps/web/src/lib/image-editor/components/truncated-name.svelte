<!-- A one-line name that shows its full text in a tooltip only when it is cut off. -->
<script lang="ts">
	import { Tip } from '@openpost/ui/components/tooltip';

	let {
		text,
		class: className = '',
		side = 'bottom'
	}: {
		text: string;
		class?: string;
		side?: 'top' | 'bottom' | 'left' | 'right';
	} = $props();

	let truncated = $state(false);

	function watchTruncation(node: HTMLElement): () => void {
		const update = () => (truncated = node.scrollWidth > node.clientWidth);
		node.addEventListener('pointerenter', update, { capture: true });
		node.addEventListener('focus', update, { capture: true });
		return () => {
			node.removeEventListener('pointerenter', update, { capture: true });
			node.removeEventListener('focus', update, { capture: true });
		};
	}
</script>

<Tip label={text} {side} disabled={!truncated}>
	{#snippet trigger(props)}
		<span {...props} {@attach watchTruncation} class="min-w-0 truncate {className}" dir="auto"
			>{text}</span
		>
	{/snippet}
</Tip>
