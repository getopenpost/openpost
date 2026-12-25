/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof, anti-slop/no-unknown-parameters -- Reads ids out of open MCP arguments and results. */
import type { ChatCall } from './types';

const ID_FIELDS = [
	'itemId',
	'itemIds',
	'target_id',
	'target_ids',
	'layer_id',
	'layer_ids',
	'changed_ids'
];

function idsIn(record: Record<string, unknown> | undefined): string[] {
	return ID_FIELDS.flatMap((field) => record?.[field] ?? []).filter(
		(id): id is string => typeof id === 'string'
	);
}

export function actionsOf(call: ChatCall): { kind: string; args: Record<string, unknown> }[] {
	const { actions } = call.arguments;
	if (!Array.isArray(actions)) return [];
	return actions.map((action) => ({
		kind: typeof action?.kind === 'string' ? action.kind : '',
		args: { ...action?.args, target_id: action?.target_id }
	}));
}

/** What a change touched: first what it named, then what the editor reported. */
export function touchedIDs(call: ChatCall, result?: Record<string, unknown>): string[] {
	return [
		...idsIn(call.arguments),
		...actionsOf(call).flatMap(({ args }) => idsIn(args)),
		...idsIn(result)
	];
}
