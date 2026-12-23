/* oxlint-disable anti-slop/no-runtime-typeof, anti-slop/no-unknown-parameters -- Sample arguments arrive as untrusted MCP JSON; storyboardSamples checks each value before use. */
/**
 * Contact sheets for agents: which moments to sample, how to lay them out and
 * how to label them. Source footage and the composed timeline share this, so
 * both read the same way.
 */
import { EncodedPacketSink, type CanvasSink, type InputVideoTrack } from 'mediabunny';
import { EditorAgentOperationError } from './browser-relay';
import { FULL_PICTURE } from './movement-crop';

export const MAX_STORYBOARD_SAMPLES = 48;
/** Vision models downscale larger images, so more pixels add bytes and no detail. */
const SHEET_MAX_EDGE = 1560;
const MAX_CELL_WIDTH = 390;
/** Smaller vision models shrink anything above about this many pixels, which costs the detail of a crop. */
const ROWS_MAX_PIXELS = 1_150_000;
/** Height of the tallest row, as a share of the cell width: close to someone with their arms up. */
export const TALLEST_ROW = 1.2;
/** Samples further apart than this show the nearest keyframe instead of decoding up to the exact frame. */
export const KEYFRAME_SPACING_SECONDS = 3;

export interface SheetLayout {
	columns: number;
	rows: number;
	cellWidth: number;
	cellHeight: number;
	/** Rows of their own height, instead of `cellHeight` for all. */
	rowHeights?: number[];
}

/** Few samples get large frames; a full sheet has 6 columns, or 8 for vertical video. */
export function sheetLayout(samples: number, aspect: number): SheetLayout {
	const portrait = aspect < 1;
	const steps = portrait
		? [
				[4, 4],
				[10, 5],
				[18, 6],
				[MAX_STORYBOARD_SAMPLES, 8]
			]
		: [
				[4, 2],
				[9, 3],
				[16, 4],
				[MAX_STORYBOARD_SAMPLES, 6]
			];
	const columns = Math.min(samples, steps.find(([limit]) => samples <= limit!)?.[1] ?? 6);
	return gridLayout(Math.ceil(samples / columns), columns, aspect);
}

/** The largest cells that keep the sheet within the image limit. */
function gridLayout(rows: number, columns: number, aspect: number): SheetLayout {
	const cellWidth = Math.floor(
		Math.min(MAX_CELL_WIDTH, SHEET_MAX_EDGE / columns, (SHEET_MAX_EDGE / rows) * aspect)
	);
	return { columns, rows, cellWidth, cellHeight: Math.max(1, Math.round(cellWidth / aspect)) };
}

/** Rows as tall as the shape of their pictures needs, up to `TALLEST_ROW`. */
export function rowsLayout(aspects: readonly number[], columns: number): SheetLayout {
	const rows = aspects.length;
	const cellWidth = Math.floor(
		Math.min(MAX_CELL_WIDTH, Math.sqrt(ROWS_MAX_PIXELS / (columns * rows * TALLEST_ROW)))
	);
	const cellHeight = Math.round(cellWidth * TALLEST_ROW);
	return {
		columns,
		rows,
		cellWidth,
		cellHeight,
		rowHeights: aspects.map((aspect) => Math.min(cellHeight, Math.round(cellWidth / aspect)))
	};
}

/** `m:ss`, or `h:mm:ss` past an hour; tenths only when samples are closer than a second. */
export function sheetTimestamp(seconds: number, tenths = false): string {
	const total = tenths ? Math.round(seconds * 10) / 10 : Math.floor(seconds + 1e-6);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const rest = (total % 60).toFixed(tenths ? 1 : 0).padStart(tenths ? 4 : 2, '0');
	return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

function invalid(message: string): never {
	throw new EditorAgentOperationError('invalid_operation', message);
}

export interface SampleRequest {
	/** Exact moments, instead of an even spread. */
	explicit?: unknown;
	start?: unknown;
	end?: unknown;
	samples?: unknown;
	/** Exclusive end of the source or sequence. */
	duration: number;
	defaultSamples: number;
	/** Argument names for errors, such as `times_seconds`. */
	names: { explicit: string; start: string; end: string };
	/** Frames are whole numbers; seconds are not. */
	integer: boolean;
}

/** One row each in `media_storyboard`. */
export const MAX_STORYBOARD_RANGES = 10;

/** `ranges` as numbered rows, in the order given. */
export function storyboardRanges(
	value: unknown,
	duration: number
): Array<{ number: number; start: number; end: number }> {
	if (!Array.isArray(value) || value.length < 1 || value.length > MAX_STORYBOARD_RANGES)
		invalid(`ranges takes 1 to ${MAX_STORYBOARD_RANGES} [start, end] pairs of seconds`);
	return value.map((range, index) => {
		const [start, end] = Array.isArray(range) && range.length === 2 ? range : [];
		if (
			typeof start !== 'number' ||
			typeof end !== 'number' ||
			!(start >= 0 && end > start && end <= duration)
		)
			invalid(`ranges[${index}] must be [start, end] in seconds, within 0 to ${duration}`);
		return { number: index + 1, start, end };
	});
}

/** The moments a storyboard shows, ascending. Even spreads sample the middle of each part. */
export function storyboardSamples(request: SampleRequest): number[] {
	const { explicit, duration, names, integer } = request;
	const valid = (value: unknown): value is number =>
		typeof value === 'number' &&
		Number.isFinite(value) &&
		value >= 0 &&
		(!integer || Number.isSafeInteger(value));
	if (explicit !== undefined) {
		if (request.start !== undefined || request.end !== undefined)
			invalid(`Use either ${names.explicit} or ${names.start} and ${names.end}`);
		const times = Array.isArray(explicit) ? explicit.filter(valid) : [];
		if (
			!Array.isArray(explicit) ||
			times.length !== explicit.length ||
			times.length < 1 ||
			times.length > MAX_STORYBOARD_SAMPLES
		)
			invalid(`${names.explicit} takes 1 to ${MAX_STORYBOARD_SAMPLES} nonnegative values`);
		if (times.some((value) => value >= duration))
			invalid(`${names.explicit} must be before the end (${duration})`);
		return [...new Set(times)].sort((left, right) => left - right);
	}
	const start = request.start ?? 0;
	const end = request.end ?? duration;
	const samples = request.samples ?? request.defaultSamples;
	if (!valid(start) || !valid(end) || end <= start || end > duration)
		invalid(`${names.start} and ${names.end} must be a range within 0 to ${duration}`);
	if (
		typeof samples !== 'number' ||
		!Number.isSafeInteger(samples) ||
		samples < 1 ||
		samples > MAX_STORYBOARD_SAMPLES
	)
		invalid(`samples must be from 1 to ${MAX_STORYBOARD_SAMPLES}`);
	const times = Array.from({ length: samples }, (_, index) => {
		const time = start + ((end - start) * (index + 0.5)) / samples;
		return integer ? Math.floor(time) : time;
	});
	return [...new Set(times)];
}

/**
 * Moves widely spaced samples to their nearest keyframe, which decodes as one
 * frame. A sample keeps its exact time when the nearest keyframe is so far
 * that it would show a neighbour's moment.
 */
export async function snapToKeyframes(
	track: InputVideoTrack,
	times: readonly number[],
	spacing: number
): Promise<{ times: number[]; snapped: boolean }> {
	const sink = new EncodedPacketSink(track);
	const options = { metadataOnly: true };
	const result: number[] = [];
	let snapped = false;
	for (const time of times) {
		const before = await sink.getKeyPacket(time, options);
		const after = before ? await sink.getNextKeyPacket(before, options) : null;
		const nearest = [before, after]
			.flatMap((packet) => (packet ? [packet.timestamp] : []))
			.sort((left, right) => Math.abs(left - time) - Math.abs(right - time))[0];
		if (nearest !== undefined && Math.abs(nearest - time) < spacing / 2) {
			snapped = true;
			result.push(nearest);
		} else result.push(time);
	}
	return { times: [...new Set(result)], snapped };
}

/** Seconds of the source as the tools take them, so an agent can copy a label into an edit. */
export function sheetSeconds(seconds: number, tenths = false): string {
	return `${tenths ? (Math.round(seconds * 10) / 10).toFixed(1) : Math.floor(seconds + 1e-6)} s`;
}

export type SheetPicture = HTMLCanvasElement | OffscreenCanvas;

/** Draws frames and their timestamps into one sheet. */
export class StoryboardSheet {
	readonly canvas: OffscreenCanvas;
	private readonly context: OffscreenCanvasRenderingContext2D;
	private readonly rowHeights: readonly number[];

	constructor(readonly layout: SheetLayout) {
		this.rowHeights =
			layout.rowHeights ?? Array.from({ length: layout.rows }, () => layout.cellHeight);
		this.canvas = new OffscreenCanvas(
			layout.columns * layout.cellWidth,
			this.rowHeights.reduce((sum, height) => sum + height, 0)
		);
		const context = this.canvas.getContext('2d');
		if (!context)
			throw new EditorAgentOperationError('render_unavailable', 'Storyboard canvas is unavailable');
		this.context = context;
		context.imageSmoothingQuality = 'high';
		context.fillStyle = '#161616';
		context.fillRect(0, 0, this.canvas.width, this.canvas.height);
	}

	/** `image` is null for a frame that could not be decoded. */
	draw(index: number, image: SheetPicture | null, label: string, crop = FULL_PICTURE): void {
		const { context } = this;
		const { columns, cellWidth } = this.layout;
		const row = Math.floor(index / columns);
		const x = (index % columns) * cellWidth;
		const y = this.rowHeights.slice(0, row).reduce((sum, height) => sum + height, 0);
		if (image) {
			const width = crop.width * image.width;
			const height = crop.height * image.height;
			const scale = Math.min((cellWidth - 2) / width, (this.rowHeights[row]! - 2) / height);
			context.drawImage(
				image,
				crop.x * image.width,
				crop.y * image.height,
				width,
				height,
				x + (cellWidth - 2 - width * scale) / 2,
				y,
				width * scale,
				height * scale
			);
		}
		const size = Math.round(Math.min(28, Math.max(18, cellWidth * 0.085)));
		context.font = `600 ${size}px sans-serif`;
		context.textBaseline = 'middle';
		const text = image ? label : `${label} unavailable`;
		const width = context.measureText(text).width + size * 0.7;
		context.fillStyle = 'rgba(0, 0, 0, 0.72)';
		context.fillRect(x, y, width, size * 1.35);
		context.fillStyle = '#ffffff';
		context.fillText(text, x + size * 0.35, y + size * 0.7);
	}
}

interface DecodedSample {
	index: number;
	/** Null when this sample could not be decoded. */
	frame: { canvas: SheetPicture; timestamp: number } | null;
}

/**
 * Decodes ascending times on one decoder, seeking between them. A decode
 * failure costs its own sample; the rest continue on a fresh decoder.
 */
export async function* decodeSamples(
	sink: CanvasSink,
	times: readonly number[]
): AsyncGenerator<DecodedSample, void, unknown> {
	let index = 0;
	while (index < times.length) {
		try {
			for await (const frame of sink.canvasesAtTimestamps(times.slice(index))) {
				yield { index, frame };
				index++;
			}
			return;
		} catch {
			yield { index, frame: null };
			index++;
		}
	}
}
