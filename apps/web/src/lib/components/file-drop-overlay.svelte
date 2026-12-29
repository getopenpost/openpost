<script lang="ts">
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	/** Says what letting go of dragged files will do. The page under it owns the drop. */
	let { label, icon = 'upload' }: { label: string; icon?: 'upload' | 'compose' } = $props();
</script>

<div
	class="pointer-events-none fixed inset-0 z-50 flex animate-in items-center justify-center bg-background/80 p-6 duration-150 fade-in-0 motion-reduce:animate-none"
	aria-hidden="true"
	data-testid="file-drop-overlay"
>
	<div
		class="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-primary bg-card px-10 py-8 text-center shadow-lg"
	>
		<ThemeIcon role={icon} class="size-8 text-primary" />
		<p class="text-base font-semibold">{label}</p>
	</div>
</div>
