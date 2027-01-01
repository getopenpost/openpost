/**
 * Normalizes a device pairing code from a link or manual entry.
 * Accepts lowercase letters, whitespace, and a missing dash for 8-character
 * device codes so the displayed and submitted form always matches the device.
 */
export function normalizeUserCode(raw: string): string {
	const compact = raw.toUpperCase().replace(/[\s-]+/g, '');
	if (compact.length === 8) {
		return `${compact.slice(0, 4)}-${compact.slice(4)}`;
	}
	return raw.trim().toUpperCase().replace(/\s+/g, '');
}
