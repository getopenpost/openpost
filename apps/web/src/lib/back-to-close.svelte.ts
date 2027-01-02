import { onMount, tick, untrack } from 'svelte';
import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
import { ownPath } from '#lib/leave-app.ts';
import { navigating as routing, page } from '$app/state';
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

/** Puts something else on this entry. The entries open layers added stay counted, also after a reload. */
function inPlace() {
	const state = untrack(() => page.state);
	return { replace: true, state, persistState: Boolean(state.layers) };
}

/** Takes an address while the router is still opening another entry. False when it is not. */
const standsStill = (_address: string) => false;
let keepForLanding = standsStill;

/** Gives the page on screen another address without loading it again. */
export async function replaceAddress(url: string): Promise<void> {
	if (keepForLanding(new URL(url, location.href).href)) return;
	await goto(ownPath(url), { ...inPlace(), shallow: true });
}

/** Loads another page in place of the one on screen. */
export async function replacePage(url: string): Promise<void> {
	await goto(ownPath(url), inPlace());
}

/** An entry and what is on it. `layers` of the entries under it were added by the same visit. */
type Place = { page: string; address: string; layers: number; index: number | undefined };

const standing = (): Place => ({
	page: page.url.href,
	address: shownAddress(),
	layers: page.state.layers ?? 0,
	index: historyPosition()?.index
});

/** One visit to a page and its layers stand on the same first entry. */
function sameVisit(a: Place, b: Place, ownStep = false): boolean {
	if (a.index !== undefined && b.index !== undefined)
		return a.index - a.layers === b.index - b.layers;
	// Without positions: our own steps back stay within the visit, and otherwise the page has to do.
	return ownStep || a.page === b.page;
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
	/** Our own step through history has not landed yet. */
	let travelling = false;
	/** The router is still opening the entry that a step, ours or the reader's, landed on. */
	let landing: { own: boolean; index: number | undefined; forward: boolean } | undefined;
	/** Where the reader was going when our own step took them back. */
	let wanted: URL | undefined;
	/** The document is being replaced. Moving through history now would cancel that load. */
	let leaving = false;
	let visit: Place = { page: '', address: '', layers: 0, index: undefined };
	/** The reader came to this entry with Forward. */
	let onward = false;
	const entries = () => page.state.layers ?? 0;
	const updates = new LayerHistoryUpdates(reconcile);
	const settle = () => updates.schedule();

	// The browser is on the new entry while `page` still describes the old one, so a change now would
	// put the old page there. The address waits, and moves down if the page keeps its place.
	keepForLanding = (address) => {
		if (!landing) return false;
		visit.address = address;
		return true;
	};

	function leave() {
		leaving = true;
		travelling = false;
		updates.cancel();
	}

	function travel(delta: number) {
		travelling = true;
		history.go(delta);
	}

	/** Kept across reloads, so an entry whose layer is gone is still recognised and left. */
	function countLayers(layers: number, replace: boolean) {
		return goto(new URL(location.href), {
			state: { ...page.state, layers },
			shallow: true,
			replace,
			persistState: layers > 0
		});
	}

	async function reconcile() {
		if (!started || navigating || travelling || landing || leaving) return false;
		const extra = entries() - open;
		if (extra === 0) return false;
		if (extra > 0) {
			const here = historyPosition();
			// Going forward keeps the direction, should the next entry be a layer's too.
			if (onward && here && here.index < here.last) travel(1);
			else if ((here?.index ?? history.length - 1) >= extra) travel(-extra);
			// A copied tab can have the count without the entries. Stepping back would leave the app.
			else await countLayers(open, true);
			return false;
		}
		await countLayers(entries() + 1, false);
		return true;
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

	beforeNavigate(({ to, shallow, willUnload, complete }) => {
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
		settle();
	});

	onMount(() => {
		const onPopState = (event: PopStateEvent) => {
			// A link within the page adds an entry without state, and the router opens nothing.
			if (!event.state) return;
			// The router answers a refused step with one back, and that answers for the refused one.
			const own = travelling || Boolean(landing?.own);
			if (travelling && navigating) wanted = new URL(navigating);
			travelling = false;
			// The reader can go on before the router has opened the entry the last step landed on.
			const from = landing ? landing.index : visit.index;
			const index = historyPosition()?.index;
			const current = (landing = { own, index, forward: (index ?? 0) > (from ?? 0) });
			setTimeout(() => {
				// The hash of a link within the page is no part of the address a new post took.
				const [shown] = shownAddress().split('#');
				const [actual] = location.href.split('#');
				if (landing === current && !routing.to && actual === shown) stayed(own);
			});
		};
		const onPageShow = (event: PageTransitionEvent) => {
			if (!event.persisted) return;
			leaving = travelling = false;
			landing = undefined;
			settle();
		};
		// Before the router's own listener, which can open the entry at once.
		window.addEventListener('popstate', onPopState, { capture: true });
		window.addEventListener('beforeunload', leave);
		window.addEventListener('pagehide', leave);
		window.addEventListener('pageshow', onPageShow);
		return () => {
			window.removeEventListener('popstate', onPopState, { capture: true });
			window.removeEventListener('beforeunload', leave);
			window.removeEventListener('pagehide', leave);
			window.removeEventListener('pageshow', onPageShow);
			updates.dispose();
			keepForLanding = standsStill;
		};
	});

	/** A guard refused a step, and the router is back where the page is. */
	function stayed(own: boolean) {
		const { address } = visit;
		const here = standing();
		landing = wanted = undefined;
		if (sameVisit(visit, here) && address !== here.address) void replaceAddress(address);
		visit = here;
		// Our own step would only be refused again.
		if (own) updates.cancel();
		else settle();
	}

	// The router replaces `page.state` once it has settled on an entry.
	$effect(() => {
		void page.state;
		void untrack(arrive);
	});

	async function arrive() {
		const here = standing();
		const before = visit;
		const landed = landing;
		landing = undefined;
		const same = sameVisit(before, here, landed?.own);
		if (travelling && !same) {
			// Another page opened before our step landed. The step will still take the reader off it.
			wanted = new URL(here.address);
			return;
		}
		const target = landed?.own && same ? wanted : undefined;
		if (landed) wanted = undefined;
		onward = Boolean(landed?.forward);
		// The entry a layer stood on may be older than the address.
		const address = same && before.layers !== here.layers ? before.address : here.address;
		visit = { ...here, address };
		// Set before anything is awaited, so no step cuts in.
		if (target) navigating = target;
		if (address !== here.address) {
			// After a reload the router even takes the entry for the page it was made for, so then the
			// right one is loaded in its place.
			const corrected = before.page === here.page ? replaceAddress(address) : replacePage(address);
			if (target) await corrected;
		}
		if (target) {
			await goto(ownPath(target)).catch(() => {});
			if (navigating === target) navigating = undefined;
		} else if (landed && !landed.own) {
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
