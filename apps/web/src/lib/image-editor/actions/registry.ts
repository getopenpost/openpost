/*
 * Every Image Editor command that takes arguments. Menus, shortcuts and agents run
 * these; `commands.ts` keeps the names, icons and menu places people see.
 */
import { composeActions } from './compose';
import { contentActions } from './content-actions';
import { designActions } from './design-actions';
import { layerActions } from './layer-actions';
import { pageActions } from './page-actions';
import { paintActions } from './paint-actions';
import type { ImageAction } from './types';

export const imageActions: readonly ImageAction[] = [
	...composeActions,
	...designActions,
	...pageActions,
	...contentActions,
	...layerActions,
	...paintActions
];

const byID = new Map(imageActions.map((action) => [action.id, action]));

export function findImageAction(id: string): ImageAction | undefined {
	return byID.get(id);
}
