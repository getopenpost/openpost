<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		sameThemeFamily,
		sameThemeReference,
		themeReferenceKey,
		type ThemeReference
	} from './theme-library-model';
	import type { ThemeLibraryItem } from './theme-library-types';

	interface Props {
		items: ThemeLibraryItem[];
		organizationDefaultReference: ThemeReference;
		selectedReference: ThemeReference;
		canManage?: boolean;
		busy?: boolean;
		onCreate?: () => void;
		onEdit: (themeID: string) => void;
		onDeleteRequest: (item: ThemeLibraryItem) => void;
	}

	let {
		items,
		organizationDefaultReference,
		selectedReference,
		canManage = false,
		busy = false,
		onCreate,
		onEdit,
		onDeleteRequest
	}: Props = $props();
</script>

<section class="space-y-3" aria-labelledby="theme-library-organization-heading">
	<div class="flex flex-wrap items-center justify-between gap-3">
		<div class="min-w-0">
			<h3 id="theme-library-organization-heading" class="font-semibold">
				{m.theme_library_organization_themes()}
			</h3>
			{#if items.length === 0}
				<p class="mt-0.5 text-sm text-muted-foreground">{m.theme_library_empty_description()}</p>
			{/if}
		</div>
		{#if onCreate}
			<Button intent="ordinary" onclick={onCreate} disabled={busy}
				>{m.theme_library_create_theme()}</Button
			>
		{/if}
	</div>

	{#if items.length > 0}
		<div class="divide-y divide-border border-y border-border">
			{#each items as item (themeReferenceKey(item.reference))}
				<div class="flex flex-wrap items-center justify-between gap-3 py-3">
					<div class="min-w-0">
						<div class="flex flex-wrap items-center gap-2">
							<p class="text-sm font-medium">{item.manifest.name}</p>
							{#if sameThemeReference(item.reference, selectedReference)}
								<span
									class="rounded-[var(--theme-radius-pill,999px)] bg-success/12 px-2 py-0.5 text-xs font-medium text-success-foreground"
									>{m.theme_library_current()}</span
								>
							{/if}
							<span
								class="rounded-[var(--theme-radius-pill,999px)] bg-muted px-2 py-0.5 text-xs text-muted-foreground"
							>
								{item.hasDraftChanges
									? m.theme_library_draft_changes()
									: item.state === 'draft'
										? m.activity_status_draft()
										: m.theme_library_published()}
							</span>
						</div>
						<p class="mt-0.5 text-xs text-muted-foreground">
							{m.theme_library_revision_workspaces({
								revision: item.manifest.revision,
								count: item.assignedWorkspaces ?? 0
							})}
						</p>
						{#if sameThemeFamily(item.reference, organizationDefaultReference)}
							<p
								id={`theme-delete-guard-${item.manifest.id}`}
								class="mt-1 text-xs text-muted-foreground"
							>
								{m.theme_library_delete_default_guard()}
							</p>
						{:else if (item.assignedWorkspaces ?? 0) > 0}
							<p
								id={`theme-delete-guard-${item.manifest.id}`}
								class="mt-1 text-xs text-muted-foreground"
							>
								{m.theme_library_delete_assigned_guard()}
							</p>
						{/if}
					</div>
					<div class="flex flex-wrap gap-2">
						<Button
							size="sm"
							intent="quiet"
							aria-label={`${m.common_edit()} ${item.manifest.name}`}
							onclick={() => onEdit(item.manifest.id)}
							disabled={!canManage || busy}>{m.common_edit()}</Button
						>
						<Button
							size="sm"
							intent="destructive"
							onclick={() => onDeleteRequest(item)}
							disabled={!canManage ||
								busy ||
								sameThemeFamily(item.reference, organizationDefaultReference) ||
								(item.assignedWorkspaces ?? 0) > 0}
							aria-describedby={sameThemeFamily(item.reference, organizationDefaultReference) ||
							(item.assignedWorkspaces ?? 0) > 0
								? `theme-delete-guard-${item.manifest.id}`
								: undefined}>{m.common_delete()}</Button
						>
					</div>
				</div>
			{/each}
		</div>
	{/if}
</section>
