import { readLocalStorage, writeLocalStorage } from '#lib/safe-storage.ts';

const KEY = 'openpost-composer-side-preview';
/** From this width up the preview sits beside the post; below it opens in a sheet. */
export const SIDE_PREVIEW_WIDTH = '(min-width: 1280px)';

/** Shown until someone hides it. The choice is remembered per device. */
export function sidePreviewWanted(): boolean {
	return readLocalStorage(KEY) !== 'off';
}

export function rememberSidePreview(visible: boolean): void {
	writeLocalStorage(KEY, visible ? 'on' : 'off');
}
