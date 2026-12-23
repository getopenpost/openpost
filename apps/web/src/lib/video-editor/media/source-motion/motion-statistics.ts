export type MotionKind = 'still' | 'steady' | 'large';

export interface TimeRange {
	start: number;
	end: number;
}

export function quantile(values: readonly number[], share: number): number {
	if (values.length === 0) return 0;
	const sorted = [...values].sort((left, right) => left - right);
	const position = (sorted.length - 1) * share;
	const low = Math.floor(position);
	const high = Math.min(sorted.length - 1, low + 1);
	return sorted[low]! + (sorted[high]! - sorted[low]!) * (position - low);
}

export function median(values: readonly number[]): number {
	return quantile(values, 0.5);
}
