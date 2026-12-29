<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { ideate } from '#lib/post-builder/ideate.svelte.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { z } from 'zod';
	import { m } from '#lib/paraglide/messages.js';
	import type IdeateDialog from './ideate-dialog.svelte';
	import { page } from '$app/state';
	import { isAppRouteInFamily } from '#lib/app-navigation.ts';
	import { moveInto } from '#lib/actions/move-into.ts';
	let hostSlot = $state<HTMLElement>();
	let component = $state<typeof IdeateDialog>();
	let loading = false;
	let loadError = $state(false);
	let owner = '';
	const entrySchema = z.object({
		contextKey: z.string(),
		buildId: z.string().optional(),
		scratchpad: z
			.object({ item_id: z.string(), expected_revision: z.number().int().positive() })
			.optional()
	});
	// One builder instance owns generation, so leaving the Ideas page never stops
	// a running build. On that page it moves into the page and renders inline.
	const onIdeasPage = $derived(isAppRouteInFamily(page.url.pathname, 'ideas'));
	const pageTarget = $derived(onIdeasPage ? ideate.pageTarget : undefined);
	const identity = $derived(`${$auth.user?.id ?? ''}:${workspaceCtx.currentWorkspace?.id ?? ''}`);
	$effect(() => {
		const next = identity;
		const canEdit = workspaceCtx.currentWorkspace?.can_edit;
		untrack(() => {
			if ((owner && owner !== next) || !canEdit) ideate.reset();
			if (owner !== next && canEdit && workspaceCtx.currentWorkspace?.id) {
				try {
					const parsed = entrySchema.safeParse(
						JSON.parse(sessionStorage.getItem(`openpost:ideate:last:${next}`) ?? '{}')
					);
					if (parsed.success && !ideate.entry) {
						// Kept words and running builds come back; the dialog waits to be asked for.
						ideate.select({
							workspaceId: workspaceCtx.currentWorkspace.id,
							contextKey: parsed.data.contextKey,
							buildId: parsed.data.buildId,
							scratchpad: parsed.data.scratchpad
						});
						load();
					}
				} catch {
					/* Device recovery is optional. */
				}
			}
			owner = next;
		});
	});
	$effect(() => {
		const entry = ideate.entry,
			key = identity;
		if (!entry || entry.workspaceId !== workspaceCtx.currentWorkspace?.id) return;
		try {
			if (entry.used) {
				sessionStorage.removeItem(`openpost:ideate:last:${key}`);
				return;
			}
			sessionStorage.setItem(
				`openpost:ideate:last:${key}`,
				JSON.stringify({
					contextKey: entry.contextKey,
					buildId: entry.buildId,
					scratchpad: entry.scratchpad
				})
			);
		} catch {
			/* Server builds retain their own durable state. */
		}
	});
	function load() {
		loading = true;
		loadError = false;
		void import('./ideate-dialog.svelte')
			.then((module) => {
				component = module.default;
			})
			.catch(() => {
				loadError = true;
			})
			.finally(() => {
				loading = false;
			});
	}
	$effect(() => {
		if ((!ideate.open && !pageTarget) || component || loading || loadError) return;
		load();
	});
	onDestroy(() => ideate.reset());
</script>

{#if loadError && (ideate.open || pageTarget)}
	<InlineNotice tone="error" message={m.compose_ai_build_failed()}>
		{#snippet actions()}<Button variant="ghost" onclick={load}>{m.common_retry()}</Button>{/snippet}
	</InlineNotice>
{/if}
<div bind:this={hostSlot} class="contents"></div>
{#if component && workspaceCtx.currentWorkspace?.can_edit}
	{@const Component = component}
	<div use:moveInto={pageTarget ?? hostSlot}>
		{#key identity}<Component variant={pageTarget ? 'page' : 'dialog'} />{/key}
	</div>
{/if}
{#if !ideate.open && ideate.status !== 'idle' && !pageTarget}
	<div
		class="fixed end-4 bottom-[calc(var(--mobile-bottom-nav-clearance,0px)+1rem)] z-30 max-w-[calc(100%-2rem)]"
	>
		<Button multiline variant="secondary" onclick={() => ideate.show()}>
			{ideate.status === 'working'
				? `${m.compose_write_with_ai()} · ${m.ideate_generating()}`
				: ideate.status === 'failed'
					? m.ideate_posts_failed()
					: ideate.readyLabel}
		</Button>
	</div>
{/if}
