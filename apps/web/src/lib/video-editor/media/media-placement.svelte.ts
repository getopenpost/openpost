import type { MediaDragData } from './media-drag';

/** Focus landing in one of these ends placement: its status and keys belong to the editor. */
const LEAVES_PLACEMENT = '[role="dialog"], [role="alertdialog"], [role="menu"]';

class MediaPlacementController {
	request = $state<{ payload: MediaDragData; requestId: number } | null>(null);
	#nextRequestId = 1;
	#stopWatching: (() => void) | null = null;

	begin(payload: MediaDragData): void {
		this.request = { payload, requestId: this.#nextRequestId };
		this.#nextRequestId += 1;
		this.#watchFocus();
	}

	cancel(): void {
		this.request = null;
		this.#stopWatching?.();
		this.#stopWatching = null;
	}

	/** A dialog or menu opening over the editor cancels placement so its status never covers it. */
	#watchFocus(): void {
		if (this.#stopWatching || typeof document === 'undefined') return;
		const onFocusIn = (event: FocusEvent) => {
			if (event.target instanceof Element && event.target.closest(LEAVES_PLACEMENT)) this.cancel();
		};
		document.addEventListener('focusin', onFocusIn, true);
		this.#stopWatching = () => document.removeEventListener('focusin', onFocusIn, true);
	}
}

/** Shared accessible placement request between the media pool and timeline. */
export const mediaPlacement = new MediaPlacementController();
