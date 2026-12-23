<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { cn } from '#lib/utils.ts';
	import ActionLabel, { type ActionFace } from './action-label.svelte';

	interface Props {
		saving: boolean;
		saved: boolean;
		savingLabel: string;
		savedLabel: string;
		class?: string;
		testId?: string;
		iconOnly?: boolean;
		/** The last save failed and is not running now. Pressing the message saves again. */
		failed?: boolean;
		failedLabel?: string;
		onRetry?: () => void;
	}

	let {
		saving,
		saved,
		savingLabel,
		savedLabel,
		class: className,
		testId,
		iconOnly = false,
		failed = false,
		failedLabel = '',
		onRetry
	}: Props = $props();
	const faces: ActionFace[] = $derived([
		{ id: 'saving', label: savingLabel, status: 'loading' },
		{ id: 'saved', label: savedLabel, status: 'success' }
	]);
	const state = $derived(saving ? 'saving' : failed ? 'failed' : saved ? 'saved' : 'idle');
</script>

{#if failed && !saving}
	<!-- The live region goes around the button: inside it, the button would lose its name. -->
	<span class="contents" role="status">
		<Button
			type="button"
			variant="ghost"
			size="sm"
			class={cn(
				'min-w-0 gap-1.5 px-2 text-xs text-action-destructive-foreground hover:text-action-destructive-foreground pointer-coarse:h-11',
				className
			)}
			onclick={onRetry}
			data-testid={testId}
			data-state={state}
		>
			<ProtectedIcon icon="warning" class="size-3.5 shrink-0" />
			<span class="truncate">{failedLabel}</span>
		</Button>
	</span>
{:else}
	<Tip label={iconOnly ? (saving ? savingLabel : saved ? savedLabel : '') : ''}>
		{#snippet trigger(tipProps)}
			<span
				{...tipProps}
				tabindex="-1"
				class={cn(
					'flex min-w-0 shrink-0 items-center gap-1.5 px-2 text-xs text-muted-foreground',
					!(saving || saved) && 'invisible',
					iconOnly && 'px-0',
					className
				)}
				role="status"
				aria-live="polite"
				aria-atomic="true"
				data-testid={testId}
				data-state={state}
			>
				<span class="sr-only">{saving ? savingLabel : saved ? savedLabel : ''}</span>
				{#if iconOnly}
					{#if saving}
						<ProtectedIcon
							icon="loading"
							class="size-3.5 animate-spin motion-reduce:animate-none"
						/>
					{:else if saved}
						<ProtectedIcon icon="success" class="size-3.5" />
					{/if}
				{:else}
					<ActionLabel {faces} active={saving ? 'saving' : 'saved'} compact />
				{/if}
			</span>
		{/snippet}
	</Tip>
{/if}
