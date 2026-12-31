import { onMount, tick, untrack } from 'svelte';
import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
import { page } from '$app/state';
import { dismissTopLayer, provideBackToClose } from '@openpost/ui/back-to-close.svelte';
import { PHONE_LAYOUT } from '@openpost/ui/hooks/is-mobile.svelte';

/** Long enough for a layer that closes to follow a link to start that navigation first. */
const SETTLE = 60;

type HistoryIndex = { currentEntry: { index: number } | null; entries(): unknown[] };

/** Where this entry sits in the tab's history, in browsers that tell. */
function historyPosition(): { index: number; last: number } | undefined {
	// SAFETY: `navigation` is a documented Window field that not every browser has; it is read as optional.
	const api = (window as Window & { navigation?: HistoryIndex }).navigation;
	const index = api?.currentEntry?.index;
	return api && index !== undefined ? { index, last: api.entries().length - 1 } : undefined;
}

/** Where the address bar points. A page can take a new address without being loaded again. */
const shownAddress = () => (page.shallow?.url ?? page.url).href;

/**
 * Whether the page on screen stays: it only takes a new address, or loses entries its own layers
 * added. The router reports the second as leaving once the page has taken a new address, so guards
 * ask here. Only before the navigation lands, while `page.state` still belongs to the upper entry.
 */
export function staysOnPage(
	{ type, shallow, delta = 0 }: { type: string; shallow: boolean; delta?: number },
	layers = page.state.layers ?? 0
): boolean {
	if (!shallow) return false;
	if (type === 'goto') return true;
	// Going back to another page's entry can be shallow too, so count the steps.
	return type === 'popstate' && delta < 0 && -delta <= layers;
}

/**
 * On phones, Back closes the top dialog, panel, sheet or menu before it leaves the page.
 *
 * Each open layer owns one history entry for the same page, and `page.state.layers` says how many
 * lie under the current one. Back lands one entry lower, so the top layer closes as if Escape was
 * pressed; one that refuses gets its entry back. A layer closed in any other way takes its entry
 * with it. After a link inside a layer its entry stays between the two pages, and is passed over in
 * the direction the reader was going. An address the page took while a layer was open moves down
 * with it.
 */
export function closeLayersOnBack(): void {
	let open = 0;
	let started = false;
	let navigating: URL | undefined;
	/** Our own move through history, not the reader's. */
	let travelling = false;
	/** A navigation our own move cut short. */
	let stopped: URL | undefined;
	let wentBack = false;
	/** The document is being replaced. Moving through history now would cancel that load. */
	let leaving = false;
	let position: number | undefined;
	/** The loaded page, the layer entries under it, and the address it should have. */
	let visit = { page: '', layers: 0, address: '' };
	const entries = () => page.state.layers ?? 0;
	const updates = new LayerHistoryUpdates(reconcile);
	const settle = () => updates.schedule();

	function leave() {
		leaving = true;
		updates.cancel();
	}

	function travel(delta: number) {
		travelling = true;
		history.go(delta);
	}

	async function reconcile() {
		if (!started || navigating || travelling || leaving) return false;
		const from = position;
		const here = historyPosition();
		position = here?.index;
		const extra = entries() - open;
		if (extra > 0) {
			const forward = here && from !== undefined && here.index > from && here.index < here.last;
			// Going forward keeps the direction, should the next entry be a layer's too. Going back
			// counts as arrived, so a Forward press straight after it is seen as one.
			position = forward ? from : here && here.index - extra;
			travel(forward ? 1 : -extra);
		} else if (visit.page === page.url.href && visit.address !== shownAddress()) {
			const { address } = visit;
			// Asked for once, should a guard refuse it.
			visit.address = shownAddress();
			await goto(address, {
				state: page.state,
				shallow: true,
				replace: true,
				persistState: true
			});
			return true;
		} else if (extra < 0) {
			// Kept across reloads, so an entry whose layer is gone is still recognised and left.
			await goto(new URL(location.href), {
				state: { ...page.state, layers: entries() + 1 },
				shallow: true,
				persistState: true
			});
			position = historyPosition()?.index;
			return true;
		}
		return false;
	}

	provideBackToClose({
		layerOpened: () => {
			if (!matchMedia(`(pointer: coarse), ${PHONE_LAYOUT}`).matches) return () => {};
			// A load that was called off, or a download, leaves the page in use.
			leaving = false;
			open += 1;
			settle();
			return () => {
				open -= 1;
				settle();
			};
		}
	});

	beforeNavigate(({ to, shallow, willUnload, type, complete }) => {
		if (type !== 'popstate') wentBack = false;
		if (willUnload) return leave();
		if (shallow || !to) return;
		const url = to.url;
		navigating = url;
		// A guard can cancel it, and then `afterNavigate` never runs.
		void complete
			.catch(() => {})
			.then(() => {
				if (navigating !== url) return;
				navigating = undefined;
				settle();
			});
	});
	afterNavigate(({ shallow, type }) => {
		if (shallow && type === 'goto') return;
		started = true;
		leaving = false;
		navigating = undefined;
		wentBack = false;
		settle();
	});

	onMount(() => {
		const onPopState = () => {
			if (travelling) stopped = navigating;
			else wentBack = true;
		};
		const onPageShow = (event: PageTransitionEvent) => {
			if (!event.persisted) return;
			leaving = travelling = false;
			settle();
		};
		window.addEventListener('popstate', onPopState);
		window.addEventListener('beforeunload', leave);
		window.addEventListener('pagehide', leave);
		window.addEventListener('pageshow', onPageShow);
		return () => {
			window.removeEventListener('popstate', onPopState);
			window.removeEventListener('beforeunload', leave);
			window.removeEventListener('pagehide', leave);
			window.removeEventListener('pageshow', onPageShow);
			updates.dispose();
		};
	});

	// The router replaces `page.state` once it has settled on an entry.
	$effect(() => {
		void page.state;
		void untrack(arrive);
	});

	async function arrive() {
		const loaded = page.url.href;
		const layerClosed =
			(travelling || wentBack) && visit.page === loaded && visit.layers > entries();
		visit = {
			page: loaded,
			layers: entries(),
			address: layerClosed ? visit.address : shownAddress()
		};
		if (travelling) {
			travelling = false;
			if (stopped) {
				const url = stopped;
				stopped = navigating = undefined;
				return void goto(url);
			}
		} else if (wentBack) {
			wentBack = false;
			// Layers close from the top, and each needs the one above it gone.
			for (let left = open - entries(); left > 0; left -= 1) {
				dismissTopLayer();
				await tick();
			}
		}
		settle();
	}
}

// A successful shallow push may leave another open layer needing an entry.
export class LayerHistoryUpdates {
	private timer: ReturnType<typeof setTimeout> | undefined;
	private running = false;
	private disposed = false;
	// Explicit scheduling or cancellation during a push wins over its result.
	private followUp: boolean | undefined;

	constructor(private readonly reconcile: () => Promise<boolean>) {}

	schedule() {
		if (this.disposed) return;
		if (this.running) {
			this.followUp = true;
			return;
		}
		clearTimeout(this.timer);
		this.timer = setTimeout(async () => {
			this.running = true;
			this.followUp = undefined;
			const more = await this.reconcile().catch(() => false);
			this.running = false;
			if (this.followUp ?? more) this.schedule();
		}, SETTLE);
	}

	cancel() {
		clearTimeout(this.timer);
		this.followUp = false;
	}

	dispose() {
		this.disposed = true;
		this.cancel();
	}
}
