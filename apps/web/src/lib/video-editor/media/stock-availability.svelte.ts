import { listStockProviders } from '#lib/stock-media.ts';

let configured = $state<boolean | undefined>(undefined);
let pending: Promise<void> | null = null;

/** Whether this instance has a stock provider; the Media panel shows Stock only then. */
export const stockAvailability = {
	get configured(): boolean | undefined {
		return configured;
	},
	check(): void {
		if (pending) return;
		pending = listStockProviders()
			.then((providers) => {
				configured = providers.length > 0;
			})
			.catch(() => {
				configured = false;
				pending = null;
			});
	}
};
