<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import Logo from './Logo.svelte';

	/** The corner of the app the reader is about to land in, wearing the name they are typing. */
	let { name, pending = false }: { name: string; pending?: boolean } = $props();
</script>

<Dialog.Stage>
	<div class="window" class:pending>
		<div class="switcher">
			<Logo width={22} height={22} decorative />
			<bdi class:empty={!name}>{name || m.common_workspace_name()}</bdi>
			<ThemeIcon role="chevron-down" class="size-4 shrink-0 text-muted-foreground" />
		</div>
		<div class="post">{m.common_new_post()}</div>
		{#each [58, 44, 66] as width (width)}
			<div class="row"><i></i><b style:width={`${width}%`}></b></div>
		{/each}
	</div>
</Dialog.Stage>

<style>
	.window {
		align-self: end;
		display: grid;
		gap: 0.5rem;
		width: 14.5rem;
		height: 6.25rem;
		padding: 0.625rem 0.625rem 0;
		overflow: hidden;
		border: 1px solid var(--border);
		border-bottom: 0;
		border-radius: 0.75rem 0.75rem 0 0;
		background: var(--sidebar, var(--card));
		transition: translate 320ms cubic-bezier(0.16, 1, 0.3, 1);
		@starting-style {
			translate: 0 1.5rem;
		}
	}
	/* Creating it lifts the new workspace into place. */
	.pending {
		translate: 0 -0.375rem;
	}
	.switcher {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-width: 0;
	}
	bdi {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 0.875rem;
		font-weight: 600;
		line-height: 1.375rem;
	}
	.empty {
		color: var(--muted-foreground);
		font-weight: 500;
	}
	.post {
		border-radius: 0.375rem;
		background: var(--action-focal);
		color: var(--action-focal-foreground);
		font-size: 0.75rem;
		font-weight: 600;
		line-height: 1.625rem;
		text-align: center;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding-inline: 0.25rem;
	}
	.row i,
	.row b {
		height: 0.5rem;
		border-radius: 0.25rem;
		background: color-mix(in oklab, var(--foreground) 14%, transparent);
	}
	.row i {
		width: 0.5rem;
	}
</style>
