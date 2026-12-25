<script lang="ts">
	import { onDestroy } from 'svelte';
	import { writeClipboardText } from '#lib/clipboard.ts';
	import AsyncActionButton from '#lib/components/async-action-button.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import SettingRow from '#lib/components/setting-row.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import * as Popover from '@openpost/ui/components/popover';
	import { Separator } from '@openpost/ui/components/separator';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import {
		buildMCPBridgeSnippet,
		buildMCPEndpointURL,
		MCP_OPTIONAL_TOOL_GROUPS,
		type MCPToolGroupID,
		type MCPToolScopeMode
	} from '#lib/settings/mcp-connect.ts';

	interface Props {
		origin?: string;
	}

	let { origin }: Props = $props();

	let menuOpen = $state(false);
	let mode = $state<MCPToolScopeMode>('everyday');
	let pickedGroups = $state<MCPToolGroupID[]>([]);
	let urlCopyState = $state<'idle' | 'copied' | 'failed'>('idle');
	let snippetCopyState = $state<'idle' | 'copied' | 'failed'>('idle');
	let urlCopyTimer: ReturnType<typeof setTimeout> | undefined;
	let snippetCopyTimer: ReturnType<typeof setTimeout> | undefined;

	const resolvedOrigin = $derived(
		origin ?? (typeof window !== 'undefined' ? window.location.origin : 'https://app.openpo.st')
	);
	const endpointURL = $derived(buildMCPEndpointURL(resolvedOrigin, mode, pickedGroups));
	const bridgeSnippet = $derived(buildMCPBridgeSnippet(mode, pickedGroups));

	function groupLabel(group: MCPToolGroupID): string {
		switch (group) {
			case 'publishing':
				return m.settings_mcp_group_publishing();
			case 'ideas':
				return m.settings_mcp_group_ideas();
			case 'inbox':
				return m.settings_mcp_group_inbox();
			case 'links':
				return m.settings_mcp_group_links();
			case 'media':
				return m.settings_mcp_group_media();
			case 'video':
				return m.settings_mcp_group_video();
			case 'image':
				return m.settings_mcp_group_image();
			case 'styles':
				return m.settings_mcp_group_styles();
			case 'insights':
				return m.settings_mcp_group_insights();
		}
	}

	const selectionSummary = $derived.by(() => {
		if (mode === 'all') return m.settings_mcp_tools_everything();
		if (mode === 'groups' && pickedGroups.length > 0) {
			const ordered = MCP_OPTIONAL_TOOL_GROUPS.filter((g) => pickedGroups.includes(g));
			if (ordered.length <= 2) {
				return m.settings_mcp_tools_picked_names({
					groups: ordered.map(groupLabel).join(', ')
				});
			}
			return m.settings_mcp_tools_picked_count({ count: ordered.length });
		}
		return m.settings_mcp_tools_everyday();
	});

	function selectEveryday() {
		mode = 'everyday';
		pickedGroups = [];
		menuOpen = false;
	}

	function selectEverything() {
		mode = 'all';
		pickedGroups = [];
		menuOpen = false;
	}

	function toggleGroup(group: MCPToolGroupID) {
		const next = pickedGroups.includes(group)
			? pickedGroups.filter((item) => item !== group)
			: [...pickedGroups, group];
		pickedGroups = next;
		mode = next.length > 0 ? 'groups' : 'everyday';
	}

	async function copyText(kind: 'url' | 'snippet', value: string) {
		try {
			await writeClipboardText(value);
			if (kind === 'url') {
				urlCopyState = 'copied';
				clearTimeout(urlCopyTimer);
				urlCopyTimer = setTimeout(() => {
					urlCopyState = 'idle';
				}, 2000);
			} else {
				snippetCopyState = 'copied';
				clearTimeout(snippetCopyTimer);
				snippetCopyTimer = setTimeout(() => {
					snippetCopyState = 'idle';
				}, 2000);
			}
		} catch {
			if (kind === 'url') {
				clearTimeout(urlCopyTimer);
				urlCopyState = 'failed';
			} else {
				clearTimeout(snippetCopyTimer);
				snippetCopyState = 'failed';
			}
		}
	}

	onDestroy(() => {
		clearTimeout(urlCopyTimer);
		clearTimeout(snippetCopyTimer);
	});
</script>

<section id="mcp-connect" class="@container scroll-mt-24 space-y-3 pb-4">
	<SectionHeader title={m.settings_mcp_connect_heading()}>
		{#snippet actions()}
			<Button
				variant="ghost"
				size="sm"
				href="https://openpo.st/docs/mcp"
				target="_blank"
				rel="noreferrer"
			>
				{m.settings_mcp_setup_guide()}
				<ThemeIcon role="external-link" class="size-4" aria-hidden="true" />
			</Button>
		{/snippet}
	</SectionHeader>

	<SettingRow label={m.settings_mcp_tools_label()} labelId="mcp-tools-label">
		<Popover.Root bind:open={menuOpen}>
			<Popover.Trigger>
				{#snippet child({ props })}
					<Button
						{...props}
						type="button"
						variant="outline"
						class="min-h-11 w-full justify-between gap-2 text-start font-normal"
						aria-labelledby="mcp-tools-label"
						data-testid="mcp-tools-trigger"
					>
						<span class="truncate">{selectionSummary}</span>
						<ThemeIcon
							role="chevron-down"
							class="size-4 shrink-0 text-muted-foreground"
							aria-hidden="true"
						/>
					</Button>
				{/snippet}
			</Popover.Trigger>
			<Popover.Content align="end" class="w-72 max-w-[calc(100vw-2rem)] p-2">
				<div class="space-y-1" role="group" aria-label={m.settings_mcp_tools_label()}>
					<button
						type="button"
						role="menuitemradio"
						aria-checked={mode === 'everyday'}
						class="flex min-h-11 w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-start text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
						onclick={selectEveryday}
					>
						<span>{m.settings_mcp_tools_everyday()}</span>
						{#if mode === 'everyday'}
							<ThemeIcon role="check" class="size-4 shrink-0" aria-hidden="true" />
						{/if}
					</button>
					<button
						type="button"
						role="menuitemradio"
						aria-checked={mode === 'all'}
						class="flex min-h-11 w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-start text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
						onclick={selectEverything}
					>
						<span>{m.settings_mcp_tools_everything()}</span>
						{#if mode === 'all'}
							<ThemeIcon role="check" class="size-4 shrink-0" aria-hidden="true" />
						{/if}
					</button>
				</div>

				<Separator class="my-2" />

				<p class="px-2.5 pb-1 text-xs font-medium text-muted-foreground">
					{m.settings_mcp_tools_groups_heading()}
				</p>
				<div class="grid max-h-60 gap-0.5 overflow-y-auto">
					{#each MCP_OPTIONAL_TOOL_GROUPS as group (group)}
						<Label
							class="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-sm font-normal hover:bg-muted"
						>
							<Checkbox
								checked={mode === 'groups' && pickedGroups.includes(group)}
								onCheckedChange={() => toggleGroup(group)}
							/>
							<span>{groupLabel(group)}</span>
						</Label>
					{/each}
				</div>
			</Popover.Content>
		</Popover.Root>
	</SettingRow>

	<div class="space-y-2">
		<div class="flex min-w-0 items-center gap-2">
			<Input
				class="min-w-0 flex-1 font-mono text-xs"
				value={endpointURL}
				readonly
				data-testid="mcp-endpoint-url"
				aria-label={m.settings_mcp_endpoint_label()}
				onclick={(event) => event.currentTarget.select()}
				onfocus={(event) => event.currentTarget.select()}
			/>
			<AsyncActionButton
				type="button"
				variant="outline"
				class="shrink-0 gap-2"
				state={urlCopyState === 'copied' ? 'success' : urlCopyState === 'failed' ? 'error' : 'idle'}
				label={m.common_copy()}
				successLabel={m.common_copied()}
				errorLabel={m.common_retry()}
				icon="copy"
				onclick={() => void copyText('url', endpointURL)}
			/>
		</div>
		<div class="flex min-w-0 items-center gap-2">
			<Input
				class="min-w-0 flex-1 font-mono text-xs"
				value={bridgeSnippet}
				readonly
				data-testid="mcp-bridge-snippet"
				aria-label={m.settings_mcp_bridge_label()}
				onclick={(event) => event.currentTarget.select()}
				onfocus={(event) => event.currentTarget.select()}
			/>
			<AsyncActionButton
				type="button"
				variant="outline"
				class="shrink-0 gap-2"
				state={snippetCopyState === 'copied'
					? 'success'
					: snippetCopyState === 'failed'
						? 'error'
						: 'idle'}
				label={m.common_copy()}
				successLabel={m.common_copied()}
				errorLabel={m.common_retry()}
				icon="copy"
				onclick={() => void copyText('snippet', bridgeSnippet)}
			/>
		</div>
	</div>
</section>
