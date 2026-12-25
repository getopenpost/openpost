export type MCPToolScopeMode = 'everyday' | 'all' | 'groups';

export type MCPToolGroupID =
	| 'publishing'
	| 'ideas'
	| 'inbox'
	| 'links'
	| 'media'
	| 'video'
	| 'image'
	| 'styles'
	| 'insights';

export const MCP_OPTIONAL_TOOL_GROUPS: readonly MCPToolGroupID[] = [
	'publishing',
	'ideas',
	'inbox',
	'links',
	'media',
	'video',
	'image',
	'styles',
	'insights'
];

export function mcpToolsQueryValue(
	mode: MCPToolScopeMode,
	pickedGroups: readonly MCPToolGroupID[]
): string {
	if (mode === 'all') return 'all';
	if (mode !== 'groups') return '';
	const ordered = MCP_OPTIONAL_TOOL_GROUPS.filter((group) => pickedGroups.includes(group));
	return ordered.join(',');
}

export function buildMCPEndpointURL(
	origin: string,
	mode: MCPToolScopeMode,
	pickedGroups: readonly MCPToolGroupID[]
): string {
	const base = `${origin.replace(/\/+$/, '')}/mcp`;
	const query = mcpToolsQueryValue(mode, pickedGroups);
	return query ? `${base}?tools=${query}` : base;
}

export function buildMCPBridgeSnippet(
	mode: MCPToolScopeMode,
	pickedGroups: readonly MCPToolGroupID[]
): string {
	const query = mcpToolsQueryValue(mode, pickedGroups);
	return query ? `openpost-mcp --tools ${query}` : 'openpost-mcp';
}
