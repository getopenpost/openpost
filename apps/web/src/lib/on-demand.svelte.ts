import type { Component } from 'svelte';
import { toUserMessage } from '#lib/errors.ts';
import { showToast } from '#lib/toast.ts';
import { m } from '#lib/paraglide/messages.js';

export interface OnDemandOptions {
	/** Download after the page settles even before `wanted()` becomes true. Defaults to false. */
	prefetch?: boolean;
}

/**
 * A dialog or panel that downloads only when first opened (or when explicitly preloaded).
 * It stays mounted once it is here, so it closes with its own motion and keeps what it held.
 */
export class OnDemand<Part extends Component<any, any, any>> {
	component = $state.raw<Part | null>(null);
	/** The part was wanted and did not arrive. Only set where the page has something to show instead. */
	failed = $state(false);
	#load: () => Promise<{ default: Part }>;
	#request: Promise<void> | undefined;

	/**
	 * `wanted` reads the state that opens the part. When the download fails, `close` clears that state
	 * and a toast says so; a page without `close` reads `failed`.
	 */
	constructor(
		load: () => Promise<{ default: Part }>,
		wanted: () => boolean,
		close?: () => void,
		options?: OnDemandOptions
	) {
		this.#load = load;
		$effect(() => {
			if (this.component || !wanted()) return;
			this.failed = false;
			this.#fetch().catch((cause) => {
				if (!close) {
					this.failed = true;
					return;
				}
				close();
				showToast(toUserMessage(cause, m.app_error_title()), 'error');
			});
		});
		if (options?.prefetch) {
			$effect(() => whenQuiet(() => this.preload()));
		}
	}

	/** Starts downloading the chunk ahead of opening without showing an error if it fails. */
	preload(): void {
		if (this.component) return;
		void this.#fetch().catch(() => {});
	}

	#fetch(): Promise<void> {
		return (this.#request ??= this.#load().then(
			(module) => {
				this.component = module.default;
			},
			(cause) => {
				this.#request = undefined;
				throw cause;
			}
		));
	}
}

/** Runs once the page has settled and the browser has nothing better to do. */
function whenQuiet(run: () => void): () => void {
	let idle = 0;
	const timer = window.setTimeout(() => {
		if ('requestIdleCallback' in window)
			idle = window.requestIdleCallback(run, { timeout: 10_000 });
		else run();
	}, 3000);
	return () => {
		window.clearTimeout(timer);
		if (idle) window.cancelIdleCallback(idle);
	};
}
