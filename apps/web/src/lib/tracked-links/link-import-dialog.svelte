<script lang="ts">
	import AsyncActionButton from '#lib/components/async-action-button.svelte';
	import FileUploadButton from '#lib/components/file-upload-button.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { m } from '#lib/paraglide/messages.js';
	import { runScopedMutation } from '#lib/query/run-mutation.ts';
	import { showToast } from '#lib/toast.ts';
	import { untrack } from 'svelte';
	import { createLinks, type TrackedLinkLibrary } from '#lib/query/tracked-links.ts';
	import {
		LINK_IMPORT_LIMIT,
		readLinkImport,
		type LinkImport,
		type LinkImportProblem
	} from './csv.ts';
	import { formatClicks, linksRemaining } from './format.ts';
	import { destinationLabel } from './utm.ts';

	interface Props {
		open?: boolean;
		workspaceId: string;
		library: TrackedLinkLibrary;
	}

	let { open = $bindable(false), workspaceId, library }: Props = $props();

	const MAX_BYTES = 2_000_000;
	const SAMPLE_ROWS = 5;
	let file = $state('');
	let parsed = $state.raw<LinkImport>();
	let batches: { id: string; links: LinkImport['links'] }[] = [];
	let created = $state(0);
	let busy = $state(false);
	let error = $state('');
	let selection = 0;

	const remaining = $derived(linksRemaining(library));
	const pending = $derived((parsed?.links.length ?? 0) - created);
	const overLimit = $derived(remaining !== undefined && pending > remaining);
	const reasons = {
		destination: m.links_destination_invalid,
		expiry: m.links_import_expiry,
		duplicate: m.links_import_duplicate
	} satisfies Record<LinkImportProblem, () => string>;

	function clear() {
		selection++;
		file = '';
		parsed = undefined;
		batches = [];
		created = 0;
		busy = false;
		error = '';
	}

	$effect(() => {
		void workspaceId;
		if (open) untrack(clear);
		return () => {
			selection++;
		};
	});

	async function read(source: File) {
		clear();
		file = source.name;
		if (source.size > MAX_BYTES) {
			error = m.error_reason_too_large();
			return;
		}
		const current = selection;
		let text: string;
		try {
			text = await source.text();
		} catch {
			if (selection === current) error = m.error_reason_unreadable();
			return;
		}
		if (selection !== current) return;
		const result = readLinkImport(text);
		if (result.missingDestination) {
			error = m.links_import_columns();
			return;
		}
		parsed = result;
		// Each batch keeps its request id, so retrying after a lost response creates nothing twice.
		for (let start = 0; start < result.links.length; start += LINK_IMPORT_LIMIT)
			batches.push({
				id: crypto.randomUUID(),
				links: result.links.slice(start, start + LINK_IMPORT_LIMIT)
			});
	}

	async function importLinks() {
		if (busy || !parsed) return;
		const current = selection;
		await runScopedMutation({
			context: created ? m.links_import_partial({ count: created }) : m.links_create_failed(),
			isCurrent: () => open && current === selection,
			setBusy: (value) => (busy = value),
			setError: (message) => (error = message),
			run: async (scope) => {
				while (batches[0] && scope.current()) {
					await createLinks(workspaceId, batches[0].links, batches[0].id);
					if (!scope.current()) return;
					created += batches.shift()!.links.length;
				}
			},
			onSuccess: () => {
				showToast(m.links_imported({ count: formatClicks(created) }), 'success');
				open = false;
			}
		});
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		class="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-lg"
		escapeKeydownBehavior={busy ? 'ignore' : 'close'}
		interactOutsideBehavior={busy ? 'ignore' : 'close'}
	>
		<Dialog.Header>
			<Dialog.Title>{m.links_import()}</Dialog.Title>
			<!-- The columns are advice before a file is read; a file without them says so itself. -->
			{#if !file}<Dialog.Description>{m.links_import_columns()}</Dialog.Description>{/if}
		</Dialog.Header>
		<div class="min-h-0 flex-1 space-y-4 overflow-y-auto">
			<div class="flex min-w-0 items-center gap-3">
				<FileUploadButton
					label={m.links_import_choose()}
					accept=".csv,text/csv"
					disabled={busy}
					onfile={(source) => void read(source)}
				/>
				{#if file}<p class="min-w-0 truncate text-sm text-muted-foreground">{file}</p>{/if}
			</div>
			{#if error}<InlineNotice tone="error" message={error} />{/if}
			{#if parsed}
				<p class="text-sm font-medium" aria-live="polite">
					{m.links_import_ready({ count: formatClicks(parsed.links.length) })}
				</p>
				{#if overLimit}
					<InlineNotice
						tone="warning"
						message={m.links_import_over_limit({ count: formatClicks(remaining ?? 0) })}
					/>
				{/if}
				{#if parsed.links.length}
					<ul class="divide-y border-t text-sm">
						{#each parsed.links.slice(0, SAMPLE_ROWS) as link, index (index)}
							<li class="flex gap-3 py-2">
								<span class="min-w-0 flex-1 truncate" dir="ltr">
									{destinationLabel(link.destination)}
								</span>
								{#if link.slug}
									<span class="max-w-[45%] truncate text-muted-foreground" dir="ltr">
										/{link.slug}
									</span>
								{/if}
							</li>
						{/each}
						{#if parsed.links.length > SAMPLE_ROWS}
							<li class="py-2 text-muted-foreground">
								{m.scratchpad_more_day({ count: formatClicks(parsed.links.length - SAMPLE_ROWS) })}
							</li>
						{/if}
					</ul>
				{/if}
				{#if parsed.problems.length}
					<div class="space-y-1 text-sm">
						<p class="font-medium">
							{m.links_import_skipped({ count: formatClicks(parsed.problems.length) })}
						</p>
						<ul class="max-h-32 overflow-y-auto text-muted-foreground">
							{#each parsed.problems.slice(0, 50) as problem (problem.row)}
								<li>
									{m.links_import_row({ row: problem.row, reason: reasons[problem.reason]() })}
								</li>
							{/each}
							{#if parsed.problems.length > 50}
								<li>
									{m.scratchpad_more_day({ count: formatClicks(parsed.problems.length - 50) })}
								</li>
							{/if}
						</ul>
					</div>
				{/if}
			{/if}
		</div>
		<Dialog.Footer>
			<Button variant="outline" disabled={busy} onclick={() => (open = false)}>
				{m.common_cancel()}
			</Button>
			<AsyncActionButton
				intent="primary"
				state={busy ? 'pending' : 'idle'}
				disabled={pending <= 0 || overLimit}
				label={m.links_import_action()}
				onclick={() => void importLinks()}
			/>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
