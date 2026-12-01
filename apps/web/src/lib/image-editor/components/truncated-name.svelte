<!-- A one-line name that shows its full text in a tooltip only when it is cut off. -->
<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';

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

	function measure(node: HTMLElement): () => void {
		const update = () => (truncated = node.scrollWidth > node.clientWidth);
		update();
		if (!('ResizeObserver' in globalThis)) return () => undefined;
		const observer = new ResizeObserver(update);
		observer.observe(node);
		return () => observer.disconnect();
	}
</script>

<Tip label={text} {side} disabled={!truncated}>
	{#snippet trigger(props)}
		<span {...props} {@attach measure} class="min-w-0 truncate {className}" dir="auto">{text}</span>
	{/snippet}
</Tip>
