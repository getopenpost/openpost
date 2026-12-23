<script module lang="ts">
	import type { ThemeIconRole } from '@openpost/ui/themes/index';
	import type { NodeCategory } from './catalog';
	/** What one earlier step gives. Without a value, the names it will fill in. */
	export type DataGroup = {
		id: string;
		label: string;
		icon: ThemeIconRole;
		category: NodeCategory;
		value?: unknown;
		fields: { reference: string; name: string }[];
	};
</script>

<script lang="ts">
	/* oxlint-disable anti-slop/no-runtime-typeof, anti-slop/no-unknown-parameters -- The inspector renders arbitrary source and node-output JSON, preserving each value's actual type instead of imposing a node schema. */
	import type { Snippet } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import * as Tabs from '@openpost/ui/components/tabs';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import Choice from './choice.svelte';
	import DataTree from './data-tree.svelte';
	import NodeIcon from './node-icon.svelte';
	import VariableValue from './variable-value.svelte';
	import type { Reference } from './fields';
	import { appendReferencePath, referenceLabel } from './reference-path';
	import { referenceExists } from './validation';
	import type { Fix } from './readiness';
	import { m } from '#lib/paraglide/messages.js';
	let {
		label,
		value,
		groups,
		references,
		empty = m.workflows_no_output(),
		status = '',
		error = '',
		caption = '',
		notice = '',
		hint = '',
		fix,
		actions,
		preview,
		heading
	}: {
		label: string;
		value?: unknown;
		/** Reads the value step by step instead of as one object. */
		groups?: DataGroup[];
		/** The variables a step may use; its values can then be pressed or dragged into settings. */
		references?: Reference[];
		empty?: string;
		status?: string;
		error?: string;
		caption?: string;
		notice?: string;
		/** One quiet line under the header. */
		hint?: string;
		fix?: Fix;
		actions?: Snippet;
		/** A readable rendering of the value, shown before its schema. */
		preview?: Snippet;
		/** Shown in place of the label, for a view that switches between values. */
		heading?: Snippet;
	} = $props();
	let chosen = $state<'preview' | 'schema' | 'table' | 'json'>();
	const mode = $derived(chosen ?? (preview ? 'preview' : 'schema'));
	const nested = $derived(value && typeof value === 'object' ? value : undefined);
	const collections = $derived.by(() => {
		const result: { path: string; value: unknown }[] = [];
		let seen = 0;
		function visit(value: unknown, path: string, depth: number) {
			if (!value || typeof value !== 'object' || depth >= 5) return;
			for (const [key, child] of Object.entries(value)) {
				if (seen++ >= 200) return;
				const next = appendReferencePath(path, key);
				if (Array.isArray(child)) result.push({ path: next, value: child });
				visit(child, next, depth + 1);
			}
		}
		visit(value, '', 0);
		return result;
	});
	let collection = $state('');
	const selectedCollection = $derived(
		collections.find((field) => field.path === collection) ?? collections[0]
	);
	const table = $derived.by(() => {
		if (collection !== '$root' && selectedCollection)
			return { value: selectedCollection.value, path: selectedCollection.path };
		return { value, path: '' };
	});
	const rows = $derived.by(() => {
		const data = table.value;
		const items = Array.isArray(data) ? data : data && typeof data === 'object' ? [data] : [];
		return items.map((item) => (item && typeof item === 'object' ? item : { value: item }));
	});
	const columns = $derived(
		[
			...new Set(
				rows.slice(0, 50).flatMap((row) => (row && typeof row === 'object' ? Object.keys(row) : []))
			)
		].slice(0, 12)
	);
	/** The path of a cell. Plain list items have one made-up column, so the item itself is the value. */
	function cellReference(row: number, column: string): string {
		if (!Array.isArray(table.value)) return appendReferencePath(table.path, column);
		const item = appendReferencePath(table.path, String(row));
		const source: unknown = table.value[row];
		return source && typeof source === 'object' ? appendReferencePath(item, column) : item;
	}
	function display(value: unknown) {
		return typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
	}
</script>

<section class="flex h-full min-h-0 min-w-0 flex-col" aria-label={label}>
	{@render toolbar()}
	<div class="min-h-0 flex-1 overflow-auto overscroll-contain p-3">
		{#if status || caption}<p class="mb-3 text-xs text-muted-foreground">
				{#if status}<span
						class="font-medium {error ? 'text-destructive' : 'text-foreground'}"
						role="status">{status}</span
					>{/if}
				{#if status && caption}<span aria-hidden="true">·</span>{/if}
				{caption}
			</p>{/if}
		{#if hint}<p class="mb-4 text-xs leading-5 text-pretty text-muted-foreground">{hint}</p>{/if}
		{#if notice}<InlineNotice tone="info" message={notice} class="mb-3" />{/if}
		{#if error && fix}<InlineNotice tone="error" message={error} class="mb-3"
				>{#snippet actions()}<Button
						size="sm"
						variant="outline"
						href={fix.href}
						target={fix.external ? '_blank' : undefined}
						rel={fix.external ? 'noopener noreferrer' : undefined}>{fix.label}</Button
					>{/snippet}</InlineNotice
			>{:else if error}<InlineNotice tone="error" message={error} class="mb-3" />{/if}
		{#if actions}<div class="mb-3">{@render actions()}</div>{/if}
		{#if mode === 'table' && collections.length}<div class="mb-3">
				<Choice
					value={collection || selectedCollection?.path || '$root'}
					label={m.workflows_items()}
					options={[
						{ value: '$root', label },
						...collections.map((field) => ({ value: field.path, label: field.path }))
					]}
					onchange={(path) => (collection = path)}
				/>
			</div>{/if}
		{#if groups && mode === 'schema'}{@render groupsView(groups)}
		{:else if value === undefined || value === null}{#if !error && empty}<p
					class="mx-auto max-w-60 py-12 text-center text-sm leading-6 text-balance text-muted-foreground"
				>
					{empty}
				</p>{/if}
		{:else if mode === 'preview' && preview}{@render preview()}
		{:else if mode === 'json'}<pre
				dir="ltr"
				class="font-mono text-xs leading-6 break-all whitespace-pre-wrap">{JSON.stringify(
					value,
					null,
					2
				)}</pre>
		{:else if mode === 'table' && columns.length}{@render tableView()}
		{:else if nested && Object.keys(nested).length}<DataTree value={nested} {references} />
		{:else}<pre class="text-xs break-all whitespace-pre-wrap">{display(value)}</pre>{/if}
	</div>
</section>

{#snippet groupsView(groups: DataGroup[])}
	<div class="space-y-5">
		{#each groups as group (group.id)}
			<div role="group" aria-label={group.label}>
				<div class="mb-1 flex items-center gap-2">
					<NodeIcon icon={group.icon} category={group.category} size="xs" />
					<h3 class="min-w-0 truncate text-ui-start text-sm font-medium" dir="auto">
						{group.label}
					</h3>
					{#if group.value === undefined}<span
							class="ms-auto shrink-0 text-xs text-muted-foreground"
							>{m.workflows_not_tested()}</span
						>{/if}
				</div>
				{#if group.value && typeof group.value === 'object'}<DataTree
						value={group.value}
						path={group.id}
						{references}
					/>
				{:else if group.value !== undefined}<p class="px-6 text-xs break-words">
						{display(group.value)}
					</p>
				{:else}<ul>
						{#each group.fields as field (field.reference)}<li class="ps-5">
								{#if references}<VariableValue
										reference={field.reference}
										label={referenceLabel(field.reference, references)}
										>{@render name(field.name)}</VariableValue
									>{:else}{@render name(field.name)}{/if}
							</li>{/each}
					</ul>{/if}
			</div>
		{/each}
	</div>
{/snippet}

{#snippet name(text: string)}
	<span
		class="flex min-h-7 items-center px-1.5 text-xs font-medium [@media(pointer:coarse)]:min-h-11"
		>{text}</span
	>
{/snippet}

{#snippet tableView()}
	<div class="overflow-auto">
		<table class="w-full border-collapse text-start text-xs">
			<thead
				><tr class="border-b"
					>{#each columns as column}<th class="px-2 py-2 text-start font-medium">{column}</th
						>{/each}</tr
				></thead
			><tbody
				>{#each rows.slice(0, 50) as row, index}<tr class="border-b last:border-0"
						>{#each columns as column}
							{@const reference = cellReference(index, column)}
							{@const text =
								row && typeof row === 'object' ? display(Reflect.get(row, column)) : ''}
							<td class="max-w-64 px-0.5 py-0.5 align-top break-words"
								>{#if references && referenceExists(reference, references)}<VariableValue
										{reference}
										label={referenceLabel(reference, references)}
										class="line-clamp-4 px-1.5 py-1.5">{text}</VariableValue
									>{:else}<div class="line-clamp-4 px-1.5 py-1.5">{text}</div>{/if}</td
							>{/each}</tr
					>{/each}</tbody
			>
		</table>
	</div>
{/snippet}

{#snippet toolbar()}
	<header class="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-x-2 px-3 py-1.5">
		<div class="flex min-w-0 items-center gap-2">
			{#if heading}{@render heading()}{:else}<h2 class="text-sm font-medium">{label}</h2>{/if}
		</div>
		<Tabs.Root value={mode} onValueChange={(next) => (chosen = next as typeof mode)}>
			<Tabs.List aria-label={label}>
				{#if preview}<Tabs.Trigger value="preview">{m.compose_preview()}</Tabs.Trigger>{/if}
				<Tabs.Trigger value="schema">{m.workflows_schema()}</Tabs.Trigger>
				<Tabs.Trigger value="table">{m.workflows_table()}</Tabs.Trigger>
				<Tabs.Trigger value="json">{m.common_json()}</Tabs.Trigger>
			</Tabs.List>
		</Tabs.Root>
	</header>
{/snippet}
