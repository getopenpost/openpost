/** Save a blob through a temporary download link. */
export function downloadBlob(blob: Blob, filename: string): void {
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement('a');
	anchor.href = url;
	anchor.download = filename;
	document.body.append(anchor);
	anchor.click();
	anchor.remove();
	// Browsers read the URL after click returns, and large files take longer to start.
	setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
