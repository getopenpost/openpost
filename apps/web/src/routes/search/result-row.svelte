<script lang="ts">
	import type { Finding } from '@openpost/query-catalog';
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import { resolveAppPath } from '#lib/app-path.ts';
	import ObjectActionsMenu from '#lib/components/object-actions-menu.svelte';
	import ObjectMenuEntries, {
		type ObjectMenuEntry
	} from '#lib/components/object-menu-entries.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { headlineLabel } from '../publications/post-time.ts';
	import { findingPath } from '#lib/search/findings.ts';
	import FindingContent from '#lib/search/finding-content.svelte';
	import { openFinding } from '#lib/search/open-finding.ts';
	import { postAgain, writeFollowUp } from '#lib/search/reuse-post.ts';

	interface Props {
		finding: Finding;
		timeZone: string;
		workspaceId: string;
		canEdit: boolean;
	}

	let { finding, timeZone, workspaceId, canEdit }: Props = $props();

	const reusable = $derived(canEdit && finding.kind === 'post' && finding.status === 'published');
	const result = $derived(finding.metric ? headlineLabel(finding.metric) : '');
	let copying = $state(false);
	const entries = $derived.by((): ObjectMenuEntry[] => [
		{
			kind: 'item',
			id: 'follow-up',
			label: m.search_follow_up(),
			icon: 'compose',
			run: () => void writeFollowUp(workspaceId, finding.id)
		},
		{
			kind: 'item',
			id: 'again',
			label: m.search_post_again(),
			icon: 'repeat',
			disabled: copying,
			reason: m.publication_menu_duplicating_reason(),
			run: () => {
				copying = true;
				void postAgain(workspaceId, finding.id).finally(() => (copying = false));
			}
		}
	]);

	/** A plain click opens it here, at the words. Anything else is the browser's. */
	function open(event: MouseEvent) {
		if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		void openFinding(finding);
	}
</script>

{#snippet row(props: Record<string, unknown> = {})}
	<li
		{...props}
		class="group relative -mx-3 flex min-h-14 items-center gap-3 rounded-md px-3 py-2.5 transition-colors duration-[160ms] ease-out hover:bg-muted/60 motion-reduce:transition-none [&+li]:before:absolute [&+li]:before:inset-x-3 [&+li]:before:top-0 [&+li]:before:h-px [&+li]:before:bg-border"
		data-finding={finding.kind}
		data-finding-id={finding.id}
	>
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved just here -->
		<a
			href={resolveAppPath(findingPath(finding))}
			onclick={open}
			class="flex min-w-0 flex-1 items-center gap-3 outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring"
			><FindingContent {finding} {timeZone} {result} roomy />{#if result}<span
					class="shrink-0 text-sm text-foreground tabular-nums max-sm:hidden">{result}</span
				>{/if}</a
		>
		{#if reusable}
			<div class="relative z-1 -me-2 flex shrink-0 items-center">
				<ObjectActionsMenu
					label={m.publication_menu_actions_for({ title: finding.title.slice(0, 40) })}
					{entries}
				/>
			</div>
		{/if}
	</li>
{/snippet}

{#if reusable}
	<ContextMenu.Root>
		<ContextMenu.Trigger>
			{#snippet child({ props })}{@render row(props)}{/snippet}
		</ContextMenu.Trigger>
		<ContextMenu.Content class="min-w-52">
			<ObjectMenuEntries kind="context" {entries} />
		</ContextMenu.Content>
	</ContextMenu.Root>
{:else}
	{@render row()}
{/if}
