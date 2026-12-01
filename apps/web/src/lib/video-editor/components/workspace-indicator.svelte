<script lang="ts">
	import { mergeProps } from 'bits-ui';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import * as Popover from '#lib/components/ui/popover/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import type { WorkspaceGate } from '#lib/video-editor/gate/workspace-gate.svelte.ts';

	let { gate }: { gate: WorkspaceGate } = $props();
	let open = $state(false);
	let confirmRemoveId = $state<string | null>(null);

	$effect(() => {
		if (!open) confirmRemoveId = null;
	});

	async function switchWorkspace(workspaceId: string): Promise<void> {
		await gate.switchWorkspace(workspaceId);
		if (gate.state === 'ready') open = false;
	}

	async function removeWorkspace(workspaceId: string): Promise<void> {
		await gate.forgetWorkspace(workspaceId);
		confirmRemoveId = null;
		if (gate.state !== 'ready') open = false;
	}

	async function addWorkspace(): Promise<void> {
		await gate.pickFolder();
		if (gate.state === 'ready') open = false;
	}
</script>

{#if gate.state === 'ready' && gate.workspaceName}
	<Popover.Root bind:open>
		<Popover.Trigger>
			{#snippet child({ props: popoverProps })}
				<Tip label={gate.workspaceName ?? ''} hint={m.video_editor_workspace_folder()}>
					{#snippet trigger(tipProps)}
						<Button
							{...mergeProps(popoverProps, tipProps)}
							type="button"
							variant="outline"
							size="sm"
							class="h-8 max-w-48 gap-2 border-border bg-card px-2 text-xs text-foreground hover:bg-card-hover [@media(pointer:coarse)]:h-9"
							aria-haspopup="dialog"
							aria-expanded={open}
						>
							<ThemeIcon role="workspace" class="size-3.5 shrink-0" />
							<span class="truncate">{gate.workspaceName}</span>
							<ThemeIcon
								role="chevron-down"
								class={`size-3.5 shrink-0 text-[var(--video-editor-muted)] transition-transform ${open ? 'rotate-180' : ''}`}
							/>
						</Button>
					{/snippet}
				</Tip>
			{/snippet}
		</Popover.Trigger>

		<Popover.Content
			align="end"
			sideOffset={8}
			role="dialog"
			aria-label={m.video_editor_workspaces()}
			class="video-editor-theme w-56 border-border bg-popover p-2 text-popover-foreground"
		>
			<p
				class="px-2 py-1.5 text-[10px] font-medium tracking-wide text-[var(--video-editor-muted)] uppercase"
			>
				{m.video_editor_workspaces()}
			</p>

			<div class="flex flex-col">
				{#each gate.knownWorkspaces as workspace (workspace.id)}
					{@const isActive = workspace.id === gate.activeWorkspaceId}
					{@const isConfirming = workspace.id === confirmRemoveId}
					{#snippet rowMain()}
						<ThemeIcon
							role="workspace"
							class="size-3.5 shrink-0 text-[var(--video-editor-muted)]"
						/>
						<Tip label={workspace.name}>
							{#snippet trigger(props)}
								<span {...props} class="min-w-0 flex-1 truncate text-xs">
									{workspace.name}
								</span>
							{/snippet}
						</Tip>
						{#if isActive}
							<span
								class="flex shrink-0 items-center gap-1 text-[10px] text-[var(--video-editor-focus)]"
							>
								<ThemeIcon role="check" class="size-3" />
								{m.video_editor_workspace_active()}
							</span>
						{/if}
					{/snippet}
					{#snippet rowActions()}
						{#if isConfirming}
							<Button
								type="button"
								variant="ghost"
								size="sm"
								class="h-8 px-2 text-xs"
								disabled={gate.busy}
								onclick={(event) => {
									event.stopPropagation();
									confirmRemoveId = null;
								}}
							>
								{m.common_cancel()}
							</Button>
							<Button
								type="button"
								variant="destructive"
								size="sm"
								class="h-8 px-2 text-xs"
								disabled={gate.busy}
								onclick={(event) => {
									event.stopPropagation();
									void removeWorkspace(workspace.id);
								}}
							>
								{m.video_editor_workspace_remove()}
							</Button>
						{:else}
							<Tip label={m.video_editor_workspace_remove_named({ name: workspace.name })}>
								{#snippet trigger(props)}
									<Button
										{...props}
										type="button"
										variant="ghost"
										size="icon-sm"
										class="shrink-0 text-[var(--video-editor-muted)] hover:text-destructive"
										disabled={gate.busy}
										aria-label={m.video_editor_workspace_remove_named({ name: workspace.name })}
										onclick={(event) => {
											event.stopPropagation();
											confirmRemoveId = workspace.id;
										}}
									>
										<ThemeIcon role="delete" class="size-3.5" />
									</Button>
								{/snippet}
							</Tip>
						{/if}
					{/snippet}
					<div
						class="flex h-8 items-center gap-1 rounded-md px-1 py-0.5 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:py-0"
					>
						{#if !isActive && !isConfirming}
							<button
								type="button"
								class="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded px-1 py-1 text-start hover:bg-accent"
								onclick={() => void switchWorkspace(workspace.id)}
								aria-label={m.video_editor_workspace_switch()}
							>
								{@render rowMain()}
							</button>
						{:else}
							<div
								class="flex min-w-0 flex-1 cursor-default items-center gap-2 self-stretch px-1 py-1"
							>
								{@render rowMain()}
							</div>
						{/if}
						{@render rowActions()}
					</div>
				{/each}
			</div>

			<div class="my-1 h-px bg-border"></div>
			<Button
				type="button"
				variant="ghost"
				size="sm"
				class="h-8 w-full justify-start gap-2 px-2 text-xs [@media(pointer:coarse)]:h-9"
				disabled={gate.busy}
				onclick={addWorkspace}
			>
				<ThemeIcon role="add" class="size-3.5" />
				{m.video_editor_workspace_add()}
			</Button>
			{#if gate.error}
				<p class="px-2 pt-2 text-xs text-destructive" role="alert">{gate.error}</p>
			{/if}
		</Popover.Content>
	</Popover.Root>
{/if}
