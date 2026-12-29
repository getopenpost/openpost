import { copyToClipboard } from '../../tools/_lib/tool-utils';

/** Only the last write for the current tool output may report a result. */
export class CopyFeedback {
	copied = $state('');
	failed = $state(false);
	#version = 0;
	#timer: number | undefined;

	constructor(trackOutput: () => void) {
		$effect(() => {
			trackOutput();
			return () => this.#reset();
		});
	}

	#reset() {
		this.#version++;
		window.clearTimeout(this.#timer);
		this.copied = '';
		this.failed = false;
	}

	async copy(value: string | Blob, label = 'Copied') {
		this.#reset();
		const version = this.#version;
		try {
			if (value instanceof Blob)
				await navigator.clipboard.write([new ClipboardItem({ 'image/png': value })]);
			else await copyToClipboard(value);
			if (version !== this.#version) return;
			this.copied = label;
			this.#timer = window.setTimeout(() => this.#reset(), 2200);
		} catch {
			if (version === this.#version) this.failed = true;
		}
	}
}
