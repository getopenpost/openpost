<!-- Success toast with a title, optional detail and up to three next actions. -->
<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { dismissToast } from '#lib/toast.ts';

	interface ToastAction {
		label: string;
		onclick: () => void;
		/** The one action most people take next. */
		primary?: boolean;
	}

	let {
		toastId,
		title,
		detail,
		actions = []
	}: {
		toastId: string;
		title: string;
		detail?: string;
		actions?: ToastAction[];
	} = $props();

	function run(action: ToastAction): void {
		dismissToast(toastId);
		action.onclick();
	}
</script>

<div
	class="flex w-[var(--width,356px)] max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg"
	role="status"
>
	<div class="flex items-start gap-2">
		<ProtectedIcon icon="success" class="mt-0.5 size-4 shrink-0 text-success-foreground" />
		<div class="min-w-0 flex-1">
			<p class="text-sm font-medium">{title}</p>
			{#if detail}<p class="text-xs text-muted-foreground">{detail}</p>{/if}
		</div>
	</div>
	{#if actions.length > 0}
		<div class="flex flex-wrap justify-end gap-1.5">
			{#each actions as action (action.label)}
				<Button
					size="sm"
					variant={action.primary ? 'outline' : 'ghost'}
					class="h-8 px-2.5 text-xs [@media(pointer:coarse)]:h-11"
					onclick={() => run(action)}
				>
					{action.label}
				</Button>
			{/each}
		</div>
	{/if}
</div>
