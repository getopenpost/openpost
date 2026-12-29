import type { Component } from 'svelte';
import { toUserMessage } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';

export interface LazyDialogOptions {
	/** Clears the caller's open state when the fallback dialog is dismissed. */
	close: () => void;
	/** Prefetch during browser idle time (for shortcut-driven dialogs). */
	prefetchOnIdle?: boolean;
}

/**
 * On-demand dialog loader for the video editor: downloads when first requested
 * (or during idle time when opted in), keeps the component mounted once loaded,
 * exposes reactive `loading` and `error` states for fallback UI, and clears the
 * in-flight promise on failure so Retry or reopening always re-attempts loading.
 */
export class LazyDialog<Part extends Component<any, any, any>> {
	component = $state.raw<Part | null>(null);
	loading = $state(false);
	error = $state('');
	#load: () => Promise<{ default: Part }>;
	#wanted: () => boolean;
	#close: () => void;
	#request: Promise<void> | undefined;

	constructor(
		load: () => Promise<{ default: Part }>,
		wanted: () => boolean,
		options: LazyDialogOptions
	) {
		this.#load = load;
		this.#wanted = wanted;
		this.#close = options.close;

		$effect(() => {
			if (this.component) return;
			if (!this.#wanted()) {
				this.error = '';
				return;
			}
			void this.#loadInteractive();
		});

		if (options.prefetchOnIdle) {
			$effect(() => whenIdle(() => this.prefetch()));
		}
	}

	/** Whether this dialog is currently waiting on or recovering from a module load. */
	get fallbackOpen(): boolean {
		return !this.component && this.#wanted() && (this.loading || this.error.length > 0);
	}

	prefetch(): void {
		if (this.component || this.#request) return;
		void this.#fetch().catch(() => undefined);
	}

	retry(): void {
		if (this.component || this.loading) return;
		void this.#loadInteractive();
	}

	dismiss(): void {
		this.error = '';
		this.#close();
	}

	async #loadInteractive(): Promise<void> {
		this.error = '';
		this.loading = true;
		try {
			await this.#fetch();
		} catch (cause) {
			if (this.#wanted()) {
				this.error = toUserMessage(cause, m.app_error_title());
			}
		} finally {
			this.loading = false;
		}
	}

	#fetch(): Promise<void> {
		return (this.#request ??= this.#load().then(
			(module) => {
				this.component = module.default;
				this.error = '';
			},
			(cause) => {
				this.#request = undefined;
				throw cause;
			}
		));
	}
}

function whenIdle(run: () => void): () => void {
	if (!globalThis.requestIdleCallback) {
		const timer = setTimeout(run, 2000);
		return () => clearTimeout(timer);
	}
	const idle = globalThis.requestIdleCallback(run, { timeout: 5000 });
	return () => globalThis.cancelIdleCallback(idle);
}
