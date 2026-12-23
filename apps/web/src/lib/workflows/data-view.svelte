<script lang="ts">
	/* oxlint-disable anti-slop/no-runtime-typeof, anti-slop/no-unknown-parameters -- The inspector renders arbitrary source and node-output JSON, preserving each value's actual type instead of imposing a node schema. */
	import type { Snippet } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import * as Tabs from '@openpost/ui/components/tabs';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import Choice from './choice.svelte';
	import { appendReferencePath } from './reference-path';
	import type { Fix } from './readiness';
	import { m } from '#lib/paraglide/messages.js';
	let {
		label,
		value,
		empty = m.workflows_no_output(),
		draggable = false,
		status = '',
		error = '',
		caption = '',
		notice = '',
		fix,
		actions,
		preview,
		heading
	}: {
		label: string;
		value?: unknown;
		empty?: string;
		draggable?: boolean;
		status?: string;
		error?: string;
		caption?: string;
		notice?: string;
		fix?: Fix;
		actions?: Snippet;
		/** A readable rendering of the value, shown before its schema. */
		preview?: Snippet;
		/** Shown in place of the label, for a view that switches between values. */
		heading?: Snippet;
	} = $props();
	let chosen = $state<'preview' | 'schema' | 'table' | 'json'>();
	const mode = $derived(chosen ?? (preview ? 'preview' : 'schema'));
	const fields = $derived.by(() => {
		const result: { path: string; value: unknown; type: string }[] = [];
		function visit(value: unknown, path: string, depth: number) {
			if (result.length >= 200 || !value || typeof value !== 'object' || depth >= 5) return;
			for (const [key, child] of Object.entries(value)) {
				if (result.length >= 200) break;
				const next = appendReferencePath(path, key);
				result.push({
					path: next,
					value: child,
					type: Array.isArray(child) ? 'array' : child === null ? 'null' : typeof child
				});
				visit(child, next, depth + 1);
			}
		}
		visit(value, '', 0);
		return result;
	});
	let collection = $state('');
	const collections = $derived(fields.filter((field) => Array.isArray(field.value)));
	const selectedCollection = $derived(
		collections.find((field) => field.path === collection) ?? collections[0]
	);
	const rows = $derived.by(() => {
		const data = collection === '$root' ? value : (selectedCollection?.value ?? value);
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
	function display(value: unknown) {
		return typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
	}
</script>

<section class="flex h-full min-h-0 min-w-0 flex-col" aria-label={label}>
	{@render toolbar()}
	{#if mode === 'table' && collections.length}<div class="border-b px-3 py-2">
			<Choice
				value={collection || selectedCollection?.path || '$root'}
				label={m.workflows_items()}
				options={[
					{ value: '$root', label: m.workflows_output() },
					...collections.map((field) => ({ value: field.path, label: field.path }))
				]}
				onchange={(path) => (collection = path)}
			/>
		</div>{/if}
	<div class="min-h-0 flex-1 overflow-auto p-3">
		{#if caption}<p class="mb-3 text-xs text-muted-foreground">{caption}</p>{/if}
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
		{#if value === undefined || value === null}{#if !error}<p
					class="mx-auto max-w-60 py-12 text-center text-sm leading-6 text-muted-foreground"
				>
					{empty}
				</p>{/if}
		{:else if mode === 'preview' && preview}{@render preview()}
		{:else if mode === 'json'}<pre
				class="font-mono text-xs leading-6 break-all whitespace-pre-wrap">{JSON.stringify(
					value,
					null,
					2
				)}</pre>
		{:else if mode === 'table' && columns.length}{@render tableView()}
		{:else if fields.length}{@render schemaView()}
		{:else}<pre class="text-xs break-all whitespace-pre-wrap">{display(value)}</pre>{/if}
	</div>
</section>

{#snippet tableView()}
	<div class="overflow-auto">
		<table class="w-full border-collapse text-start text-xs">
			<thead
				><tr
					>{#each columns as column}<th class="border bg-muted px-2 py-2 font-medium">{column}</th
						>{/each}</tr
				></thead
			><tbody
				>{#each rows.slice(0, 50) as row}<tr
						>{#each columns as column}<td class="max-w-64 border px-2 py-2 align-top break-words"
								>{row && typeof row === 'object' ? display(Reflect.get(row, column)) : ''}</td
							>{/each}</tr
					>{/each}</tbody
			>
		</table>
	</div>
{/snippet}

{#snippet schemaView()}
	<div class="space-y-2">
		{#each fields as field}<div
				role="group"
				class="rounded-md px-2 py-2 hover:bg-muted"
				{draggable}
				ondragstart={(event) => {
					event.dataTransfer?.setData('application/openpost-workflow-reference', field.path);
					event.dataTransfer?.setData('text/plain', `{{${field.path}}}`);
				}}
			>
				<div class="flex items-baseline gap-2">
					<code class="min-w-0 text-xs font-medium break-all">{field.path}</code><span
						class="shrink-0 text-xs text-muted-foreground">{field.type}</span
					>
				</div>
				{#if field.value === null || typeof field.value !== 'object'}<p
						class="mt-1 line-clamp-4 text-xs leading-5 break-words text-muted-foreground"
					>
						{display(field.value)}
					</p>{/if}
			</div>{/each}
	</div>
{/snippet}

{#snippet toolbar()}
	<header class="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
		<div class="flex items-center gap-2">
			{#if heading}{@render heading()}{:else}<h2 class="text-sm font-medium">{label}</h2>{/if}
			{#if status}<span class="text-xs text-muted-foreground" role="status">{status}</span>{/if}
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
