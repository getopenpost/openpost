import type { TimelineItem } from '../project/types';

/**
 * A copied clip's transform parent binding, pointing at the copy of its parent
 * when the parent was copied with it.
 */
export function cloneTransformParent(
	item: TimelineItem,
	duplicatedItemIdMap: ReadonlyMap<string, string>
): Pick<TimelineItem, 'transformParent'> {
	if (!item.transformParent) return {};
	return {
		transformParent: {
			...item.transformParent,
			parentItemId: item.transformParent.parentItemId
				? (duplicatedItemIdMap.get(item.transformParent.parentItemId) ??
					item.transformParent.parentItemId)
				: undefined,
			parentReference: item.transformParent.parentReference
				? { ...item.transformParent.parentReference }
				: undefined,
			childLocalReference: { ...item.transformParent.childLocalReference },
			childWorldReference: { ...item.transformParent.childWorldReference }
		}
	};
}
