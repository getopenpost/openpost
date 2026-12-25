/**
 * Device, power, network, and storage checks for background render-ahead.
 *
 * Background render-ahead skips when the machine has 4 cores or fewer, battery is discharging
 * below 30%, data saver is enabled, or free storage is low.
 */
import {
	RENDER_AHEAD_MAX_BYTES,
	RENDER_AHEAD_MAX_QUOTA_USAGE_RATIO,
	RENDER_AHEAD_MIN_BATTERY_LEVEL,
	RENDER_AHEAD_MIN_BUDGET_BYTES,
	RENDER_AHEAD_MIN_CORES,
	RENDER_AHEAD_MIN_FREE_BYTES,
	RENDER_AHEAD_QUOTA_SHARE
} from './version';

export type RenderAheadBlockReason =
	| 'few-cores'
	| 'low-battery'
	| 'data-saver'
	| 'low-storage'
	| 'no-opfs';

export interface BatteryLike {
	charging: boolean;
	level: number;
	addEventListener?: (type: string, listener: () => void) => void;
	removeEventListener?: (type: string, listener: () => void) => void;
}

export interface RenderAheadEnvironmentProbe {
	cores(): number;
	saveData(): boolean;
	battery(): Promise<BatteryLike | null>;
	storageEstimate(): Promise<{ usage: number; quota: number } | null>;
	opfsAvailable(): boolean;
}

type NavigatorWithExtras = Navigator & {
	connection?: { saveData?: boolean };
	getBattery?: () => Promise<BatteryLike>;
};

const browserProbe: RenderAheadEnvironmentProbe = {
	cores: () => globalThis.navigator?.hardwareConcurrency ?? 1,
	saveData: () => {
		// SAFETY: Navigator.connection is an optional Network Information API extension checked via optional chaining.
		const nav = globalThis.navigator as NavigatorWithExtras | undefined;
		return nav?.connection?.saveData === true;
	},
	async battery() {
		// SAFETY: Navigator.getBattery is an optional Battery Status API extension checked via optional chaining.
		const nav = globalThis.navigator as NavigatorWithExtras | undefined;
		if (!nav?.getBattery) return null;
		try {
			return await nav.getBattery();
		} catch {
			return null;
		}
	},
	async storageEstimate() {
		try {
			const estimate = await globalThis.navigator?.storage?.estimate?.();
			if (!estimate || !Number.isFinite(estimate.quota) || !(estimate.quota! > 0)) return null;
			return {
				usage: Number.isFinite(estimate.usage) ? estimate.usage! : 0,
				quota: estimate.quota!
			};
		} catch {
			return null;
		}
	},
	opfsAvailable: () => Boolean(globalThis.navigator?.storage?.getDirectory)
};

export interface EnvironmentCheckResult {
	allowed: boolean;
	reason?: RenderAheadBlockReason;
	cores: number;
}

/** Check whether idle background render-ahead may run on this device right now. */
export async function checkRenderAheadEnvironment(
	probe: RenderAheadEnvironmentProbe = browserProbe
): Promise<EnvironmentCheckResult> {
	const cores = Math.max(1, Math.floor(Number.isFinite(probe.cores()) ? probe.cores() : 1));
	if (!probe.opfsAvailable()) return { allowed: false, reason: 'no-opfs', cores };
	if (cores < RENDER_AHEAD_MIN_CORES) return { allowed: false, reason: 'few-cores', cores };
	if (probe.saveData()) return { allowed: false, reason: 'data-saver', cores };

	const battery = await probe.battery();
	if (battery && !battery.charging && battery.level < RENDER_AHEAD_MIN_BATTERY_LEVEL) {
		return { allowed: false, reason: 'low-battery', cores };
	}

	const estimate = await probe.storageEstimate();
	if (estimate) {
		const free = Math.max(0, estimate.quota - estimate.usage);
		const usageRatio = estimate.quota > 0 ? estimate.usage / estimate.quota : 1;
		const budget = Math.min(RENDER_AHEAD_MAX_BYTES, Math.floor(free * RENDER_AHEAD_QUOTA_SHARE));
		if (
			free < RENDER_AHEAD_MIN_FREE_BYTES ||
			usageRatio > RENDER_AHEAD_MAX_QUOTA_USAGE_RATIO ||
			budget < RENDER_AHEAD_MIN_BUDGET_BYTES
		) {
			return { allowed: false, reason: 'low-storage', cores };
		}
	}

	return { allowed: true, cores };
}

/** Small worker budget for quiet background render-ahead (leaves the rest of the CPU free). */
export function backgroundWorkerCount(cores: number, fullEncodingLimit: number): number {
	const target = cores >= 12 ? 2 : 1;
	return Math.max(1, Math.min(target, fullEncodingLimit));
}
