/** The Cameras view: whether it is open, and what it shares with the program preview. */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { shouldUseAutomaticProxy } from '../media/proxy-client';
import { previewPlaybackSettings } from '../preview/playback-settings.svelte';

type Urls = Readonly<Record<string, string>>;

class CamerasView {
	open = $state(false);
	/** Files the view shows. The preview prepares their proxies like those of used clips. */
	mediaIds = $state.raw<readonly string[]>([]);
	#urls = $state.raw<Urls>({});
	#proxyUrls = $state.raw<Urls>({});
	/**
	 * Gives up the running video of an angle just before a cut to it, so the program continues
	 * with that decoder instead of opening the file again.
	 */
	handOver: ((angleId: string) => void) | null = null;

	/** The preview owns these URLs. */
	publishUrls(urls: Urls, proxyUrls: Urls): void {
		this.#urls = urls;
		this.#proxyUrls = proxyUrls;
	}

	usesProxy(media: MediaMetadata): boolean {
		return (
			shouldUseAutomaticProxy(media, previewPlaybackSettings.previewQuality) &&
			this.#proxyUrls[media.id] !== undefined
		);
	}

	/** The same choice the preview makes, so both play one pool of videos. */
	urlFor(media: MediaMetadata): string | undefined {
		return this.usesProxy(media) ? this.#proxyUrls[media.id] : this.#urls[media.id];
	}
}

export const camerasView = new CamerasView();
