import { describe, expect, it } from 'vitest';
import { buildPdfFromJpegPages } from './pdf-export';

describe('buildPdfFromJpegPages', () => {
	it('sizes pages from CSS pixels and embeds images at their own resolution', () => {
		const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
		const pdfBytes = buildPdfFromJpegPages([
			{
				jpegBytes: fakeJpeg,
				pixelWidth: 2160,
				pixelHeight: 2700,
				pageWidthPx: 1080,
				pageHeightPx: 1350
			},
			{
				jpegBytes: fakeJpeg,
				pixelWidth: 1080,
				pixelHeight: 1920,
				pageWidthPx: 1080,
				pageHeightPx: 1920
			}
		]);
		const text = new TextDecoder('latin1').decode(pdfBytes);
		expect(text.startsWith('%PDF-1.4\n')).toBe(true);
		expect(text).toContain('/Type /Pages /Kids [5 0 R 8 0 R] /Count 2');
		expect(text).toContain('/MediaBox [0 0 810 1012.5]');
		expect(text).toContain('/MediaBox [0 0 810 1440]');
		expect(text).toContain('/Width 2160 /Height 2700');
		expect(text).toContain('/Filter /DCTDecode /Length 8');
		expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
	});

	it('throws when given zero pages', () => {
		expect(() => buildPdfFromJpegPages([])).toThrow();
	});
});
