<!-- Completion toast for an export: which path ran, then Download, Use in a post and Open. -->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { ProtectedIcon } from '#lib/themes/icons/index.ts';
	import { dismissToast } from '#lib/toast.ts';

	let {
		toastId,
		title,
		detail,
		ondownload,
		onpost,
		onopen
	}: {
		toastId: string;
		title: string;
		detail: string;
		ondownload?: () => void;
		onpost?: () => void;
		onopen?: () => void;
	} = $props();

	function run(action: (() => void) | undefined): void {
		dismissToast(toastId);
		action?.();
	}
</script>

<div
	class="flex w-[var(--width,356px)] max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg"
	role="status"
	data-export-done-toast
>
	<div class="flex items-start gap-2">
		<ProtectedIcon icon="success" class="mt-0.5 size-4 shrink-0 text-success-foreground" />
		<div class="min-w-0 flex-1">
			<Tip label={title}>
				{#snippet trigger(props)}
					<p {...props} class="truncate text-sm font-medium">{title}</p>
				{/snippet}
			</Tip>
			<p class="text-xs text-muted-foreground">{detail}</p>
		</div>
	</div>
	{#if ondownload || onpost || onopen}
		<div class="flex flex-wrap justify-end gap-1.5">
			{#if onopen}
				<Button size="sm" variant="ghost" class="h-7 px-2 text-xs" onclick={() => run(onopen)}>
					{m.video_editor_export_open()}
				</Button>
			{/if}
			{#if onpost}
				<Button size="sm" variant="ghost" class="h-7 px-2 text-xs" onclick={() => run(onpost)}>
					{m.video_editor_use_in_post()}
				</Button>
			{/if}
			{#if ondownload}
				<Button
					size="sm"
					variant="outline"
					class="h-7 px-2 text-xs"
					onclick={() => run(ondownload)}
				>
					{m.video_editor_export_download()}
				</Button>
			{/if}
		</div>
	{/if}
</div>
