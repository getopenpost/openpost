<!-- A thin measured bar in editor colours. The caller places and rounds it. -->
<script lang="ts">
	let {
		value,
		label,
		class: className = ''
	}: { value: number; label: string; class?: string } = $props();
</script>

<span
	class="block bg-[var(--video-editor-border)] {className}"
	role="progressbar"
	aria-label={label}
	aria-valuemin={0}
	aria-valuemax={100}
	aria-valuenow={Math.round(value * 100)}
>
	<span
		class="block h-full origin-left bg-[var(--video-editor-accent)] transition-transform duration-200 ease-out motion-reduce:transition-none rtl:origin-right"
		style:transform={`scaleX(${value})`}
	></span>
</span>
