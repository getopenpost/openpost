/**
 * Minimal multi-page PDF 1.4 builder for Image Editor carousels (e.g. LinkedIn
 * document posts). Embeds each rendered page as a `/DCTDecode` JPEG image
 * stream sized cleanly in PDF points (72 pt/in at 96 CSS px/in).
 */

export interface PdfImagePage {
	jpegBytes: Uint8Array;
	/** Intrinsic JPEG pixel size. */
	pixelWidth: number;
	pixelHeight: number;
	/** Page size in CSS pixels, independent of the export scale. */
	pageWidthPx: number;
	pageHeightPx: number;
}

const encoder = new TextEncoder();

function asciiBytes(text: string): Uint8Array {
	return encoder.encode(text);
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
	const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.byteLength;
	}
	return out;
}

/**
 * Assemble a valid single- or multi-page PDF 1.4 binary from JPEG page frames.
 * Each page is sized from its CSS pixel dimensions (`px * 0.75` pt), so a 2x
 * export keeps the page size and only raises the embedded image resolution.
 */
export function buildPdfFromJpegPages(pages: readonly PdfImagePage[]): Uint8Array<ArrayBuffer> {
	if (pages.length === 0) throw new Error('At least one page is required to build a PDF.');

	const objects: Uint8Array[] = [];
	// Object 1: Catalog, Object 2: Pages tree.
	const pageObjectIds: number[] = [];

	// Reserve object slots 1 (catalog) and 2 (pages) — filled once page IDs are known.
	objects.push(new Uint8Array(), new Uint8Array());

	for (let index = 0; index < pages.length; index++) {
		const page = pages[index]!;
		const widthPt = Math.max(1, Math.round(page.pageWidthPx * 0.75 * 100) / 100);
		const heightPt = Math.max(1, Math.round(page.pageHeightPx * 0.75 * 100) / 100);
		const imageObjId = objects.length + 1;
		const contentObjId = imageObjId + 1;
		const pageObjId = imageObjId + 2;

		const imageHeader = asciiBytes(
			`<< /Type /XObject /Subtype /Image /Width ${page.pixelWidth} /Height ${page.pixelHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpegBytes.byteLength} >>\nstream\n`
		);
		const imageFooter = asciiBytes('\nendstream');
		objects.push(concatBytes([imageHeader, page.jpegBytes, imageFooter]));

		const contentStream = asciiBytes(`q\n${widthPt} 0 0 ${heightPt} 0 0 cm\n/Im0 Do\nQ\n`);
		objects.push(
			concatBytes([
				asciiBytes(`<< /Length ${contentStream.byteLength} >>\nstream\n`),
				contentStream,
				asciiBytes('endstream')
			])
		);

		objects.push(
			asciiBytes(
				`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${widthPt} ${heightPt}] /Resources << /XObject << /Im0 ${imageObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>`
			)
		);
		pageObjectIds.push(pageObjId);
	}

	objects[0] = asciiBytes('<< /Type /Catalog /Pages 2 0 R >>');
	objects[1] = asciiBytes(
		`<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjectIds.length} >>`
	);

	const header = new Uint8Array([
		0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a
	]);
	const chunks: Uint8Array[] = [header];
	const offsets: number[] = [0];
	let byteOffset = header.byteLength;

	for (let i = 0; i < objects.length; i++) {
		offsets.push(byteOffset);
		const objHeader = asciiBytes(`${i + 1} 0 obj\n`);
		const objFooter = asciiBytes('\nendobj\n');
		const block = concatBytes([objHeader, objects[i]!, objFooter]);
		chunks.push(block);
		byteOffset += block.byteLength;
	}

	const xrefOffset = byteOffset;
	const xrefLines = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`];
	for (let i = 1; i <= objects.length; i++) {
		xrefLines.push(`${String(offsets[i]!).padStart(10, '0')} 00000 n \n`);
	}
	const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
	chunks.push(asciiBytes(xrefLines.join('') + trailer));
	return concatBytes(chunks);
}

/**
 * Convert a rendered page blob (PNG/WebP/JPEG) to a PDF page. JPEG bytes are
 * embedded as they are; other formats are flattened onto the matte colour.
 */
export async function blobToPdfImagePage(
	blob: Blob,
	pageWidthPx: number,
	pageHeightPx: number,
	matteColor = '#ffffff',
	quality = 0.92
): Promise<PdfImagePage> {
	const bitmap = await createImageBitmap(blob);
	try {
		const pixelWidth = bitmap.width;
		const pixelHeight = bitmap.height;
		const page = { pixelWidth, pixelHeight, pageWidthPx, pageHeightPx };
		if (blob.type === 'image/jpeg') {
			return { ...page, jpegBytes: new Uint8Array(await blob.arrayBuffer()) };
		}
		const canvas = globalThis.document.createElement('canvas');
		canvas.width = pixelWidth;
		canvas.height = pixelHeight;
		const ctx = canvas.getContext('2d');
		if (!ctx) throw new Error('Unable to create 2D canvas context for PDF export.');
		ctx.fillStyle = matteColor;
		ctx.fillRect(0, 0, pixelWidth, pixelHeight);
		ctx.drawImage(bitmap, 0, 0);
		const jpegBlob = await new Promise<Blob>((resolve, reject) => {
			canvas.toBlob(
				(result) => (result ? resolve(result) : reject(new Error('Failed to encode PDF page.'))),
				'image/jpeg',
				quality
			);
		});
		return { ...page, jpegBytes: new Uint8Array(await jpegBlob.arrayBuffer()) };
	} finally {
		bitmap.close();
	}
}
