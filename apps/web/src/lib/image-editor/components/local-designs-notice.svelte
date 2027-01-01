<!-- Says why new designs stay on this device, with the way to a plan for people who can choose one. -->
<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { resolveAppPath } from '#lib/app-path.ts';
	import type { CloudCreationBlock } from '#lib/cloud-creation.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';

	let {
		block,
		redirect,
		class: className,
		onDismiss
	}: {
		block: CloudCreationBlock;
		/** Where checkout returns to. */
		redirect: string;
		class?: string;
		onDismiss?: () => void;
	} = $props();

	const canChoosePlan = $derived(
		block === 'plan' && workspaceCtx.currentWorkspace?.organization_role !== 'member'
	);
</script>

{#snippet choosePlan()}
	<Button
		size="sm"
		class="pointer-coarse:min-h-11"
		variant="outline"
		href={resolveAppPath(`/checkout?redirect=${encodeURIComponent(redirect)}`)}
	>
		{m.settings_choose_plan()}
	</Button>
{/snippet}

<InlineNotice
	size="compact"
	class={className}
	message={block === 'plan'
		? m.image_editor_cloud_plan_required()
		: m.image_editor_cloud_edit_required()}
	actions={canChoosePlan ? choosePlan : undefined}
	{onDismiss}
	dismissLabel={m.common_close()}
/>
