/** Pictures for the conversation: small ones to keep, and base64 for the model. */

const THUMBNAIL_EDGE = 200;
const MODEL_EDGE = 768;

export function readPicture(blob: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
}

export async function samePicture(left: Blob, right: Blob): Promise<boolean> {
	if (left.size !== right.size) return false;
	const [a, b] = await Promise.all([left.arrayBuffer(), right.arrayBuffer()]);
	const other = new Uint8Array(b);
	return new Uint8Array(a).every((byte, index) => byte === other[index]);
}

async function smaller(blob: Blob, edge: number): Promise<Blob> {
	const bitmap = await createImageBitmap(blob);
	try {
		const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
		const canvas = new OffscreenCanvas(
			Math.max(1, Math.round(bitmap.width * scale)),
			Math.max(1, Math.round(bitmap.height * scale))
		);
		const context = canvas.getContext('2d');
		if (!context) throw new Error('This browser cannot draw the picture');
		// JPEG has no transparency, and black would look like an edit.
		context.fillStyle = '#ffffff';
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		return await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.75 });
	} finally {
		bitmap.close();
	}
}

export async function thumbnail(blob: Blob): Promise<string> {
	return `data:image/jpeg;base64,${await readPicture(await smaller(blob, THUMBNAIL_EDGE))}`;
}

/** A copy of an attached picture that is small enough to send with the request. */
export async function pictureForModel(file: Blob): Promise<string> {
	return readPicture(await smaller(file, MODEL_EDGE));
}
