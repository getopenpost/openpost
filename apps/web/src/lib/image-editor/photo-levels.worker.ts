/// <reference lib="webworker" />

export interface PhotoLevelRequest {
	id: number;
	url: string;
	/** How many times each side is halved. */
	level: number;
}

export type PhotoLevelResponse =
	| { id: number; width: number; height: number; image: ImageBitmap }
	| { id: number; error: string };

async function halvedPhoto({ id, url, level }: PhotoLevelRequest): Promise<PhotoLevelResponse> {
	const response = await fetch(url, { credentials: 'include' });
	if (!response.ok) throw new Error('Photo download failed.');
	let image = await createImageBitmap(await response.blob());
	const { width, height } = image;
	for (let step = 0; step < level; step++) {
		// Halving averages four pixels into one, so no detail is skipped on the way down.
		const canvas = new OffscreenCanvas(
			Math.max(1, Math.round(image.width / 2)),
			Math.max(1, Math.round(image.height / 2))
		);
		canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
		image.close();
		image = canvas.transferToImageBitmap();
	}
	return { id, width, height, image };
}

self.onmessage = async (event: MessageEvent<PhotoLevelRequest>) => {
	try {
		const result = await halvedPhoto(event.data);
		self.postMessage(result, { transfer: 'image' in result ? [result.image] : [] });
	} catch (cause) {
		self.postMessage({ id: event.data.id, error: String(cause) } satisfies PhotoLevelResponse);
	}
};
