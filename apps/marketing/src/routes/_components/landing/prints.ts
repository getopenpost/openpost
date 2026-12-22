import { ditherImage, resolveColor } from '@openpost/dither/engine';

/** Four looks for the photo in the editor tile. The names are the editor's own effect names. */
export const prints = ['Halftone CMYK', 'Dither', 'Halftone dots', 'Scanlines'] as const;
export type Print = (typeof prints)[number];

interface Photo {
	width: number;
	height: number;
	/** The photo at the requested size, cropped the way `object-fit: cover` crops it. */
	at: (width: number, height: number, filter: string) => ImageData | undefined;
}

function reader(image: HTMLImageElement, width: number, height: number): Photo {
	return {
		width,
		height,
		at: (w, h, filter) => {
			const copy = document.createElement('canvas');
			copy.width = w;
			copy.height = h;
			const context = copy.getContext('2d', { willReadFrequently: true });
			if (!context) return;
			const scale = Math.max(w / image.naturalWidth, h / image.naturalHeight);
			const [dw, dh] = [image.naturalWidth * scale, image.naturalHeight * scale];
			context.filter = filter;
			context.drawImage(image, (w - dw) / 2, (h - dh) / 2, dw, dh);
			return context.getImageData(0, 0, w, h);
		}
	};
}

type Tone = (r: number, g: number, b: number) => number;
const light: Tone = (r, g, b) => (r * 0.299 + g * 0.587 + b * 0.114) / 255;

/** One rotated screen of round dots whose size follows `tone`. */
function screen(
	context: CanvasRenderingContext2D,
	photo: Photo,
	{
		pitch,
		turn,
		ink,
		tone,
		filter
	}: Record<'pitch' | 'turn', number> & {
		ink: string;
		tone: Tone;
		filter: string;
	}
) {
	const { width, height } = photo;
	const step = 4;
	const small = photo.at(Math.ceil(width / step), Math.ceil(height / step), filter);
	if (!small) return;
	const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
	const reach = Math.hypot(width, height) / 2 + pitch;
	context.beginPath();
	for (let v = -reach; v < reach; v += pitch) {
		for (let u = -reach; u < reach; u += pitch) {
			const x = width / 2 + u * cos - v * sin;
			const y = height / 2 + u * sin + v * cos;
			if (x < -pitch || y < -pitch || x > width + pitch || y > height + pitch) continue;
			const column = Math.min(small.width - 1, Math.max(0, Math.floor(x / step)));
			const row = Math.min(small.height - 1, Math.max(0, Math.floor(y / step)));
			const i = (row * small.width + column) * 4;
			const amount = tone(small.data[i] ?? 0, small.data[i + 1] ?? 0, small.data[i + 2] ?? 0);
			const radius = Math.sqrt(Math.min(1, Math.max(0, amount))) * pitch * 0.66;
			if (radius < 0.35) continue;
			context.moveTo(x + radius, y);
			context.arc(x, y, radius, 0, Math.PI * 2);
		}
	}
	context.fillStyle = ink;
	context.fill();
}

const degrees = (value: number) => (value * Math.PI) / 180;

/** Paints `image` onto `canvas` in one of the four looks. `width` and `height` are CSS pixels. */
export function paintPrint(
	print: Print,
	canvas: HTMLCanvasElement,
	image: HTMLImageElement,
	width: number,
	height: number
) {
	const context = canvas.getContext('2d');
	if (!context) return;
	const photo = reader(image, width, height);
	if (print === 'Dither') {
		canvas.width = Math.ceil(width / 2);
		canvas.height = Math.ceil(height / 2);
		const source = photo.at(canvas.width, canvas.height, 'contrast(1.25) brightness(1.35)');
		if (!source) return;
		const ink = (value: string) => resolveColor(value, canvas);
		context.putImageData(
			ditherImage(source, {
				method: 'atkinson',
				palette: [ink('#17120f'), ink('#5a41b4'), ink('#ff7a1f'), ink('#ffc56b'), ink('#fff4e0')]
			}),
			0,
			0
		);
		return;
	}
	const density = Math.min(2, window.devicePixelRatio || 1);
	canvas.width = Math.round(width * density);
	canvas.height = Math.round(height * density);
	context.setTransform(density, 0, 0, density, 0, 0);
	if (print === 'Halftone dots') {
		context.fillStyle = '#2b1a6b';
		context.fillRect(0, 0, width, height);
		screen(context, photo, {
			pitch: 9,
			turn: degrees(30),
			ink: '#ffc56b',
			tone: (r, g, b) => light(r, g, b) * 1.15,
			filter: 'contrast(1.35) brightness(1.5)'
		});
	} else if (print === 'Halftone CMYK') {
		context.fillStyle = '#fff8ea';
		context.fillRect(0, 0, width, height);
		context.globalCompositeOperation = 'multiply';
		const filter = 'saturate(1.5) contrast(1.05) brightness(1.75)';
		const without =
			(channel: (r: number, g: number, b: number) => number): Tone =>
			(r, g, b) =>
				1 - channel(r, g, b) / 255 - 0.6 * (1 - Math.max(r, g, b) / 255);
		screen(context, photo, {
			pitch: 7,
			turn: degrees(15),
			ink: '#00a4e4',
			tone: without((r) => r),
			filter
		});
		screen(context, photo, {
			pitch: 7,
			turn: degrees(75),
			ink: '#ec1380',
			tone: without((_, g) => g),
			filter
		});
		screen(context, photo, {
			pitch: 7,
			turn: 0,
			ink: '#ffdd00',
			tone: without((_r, _g, b) => b),
			filter
		});
		screen(context, photo, {
			pitch: 7,
			turn: degrees(45),
			ink: '#17120f',
			tone: (r, g, b) => 0.95 * Math.pow(1 - Math.max(r, g, b) / 255, 1.3),
			filter
		});
	} else {
		context.fillStyle = '#04140d';
		context.fillRect(0, 0, width, height);
		const gap = 6;
		const rows = Math.ceil(height / gap);
		const columns = Math.ceil(width / 2);
		const source = photo.at(columns, rows, 'contrast(1.3) brightness(1.5)');
		if (!source) return;
		context.fillStyle = '#7dffb0';
		context.beginPath();
		for (let row = 0; row < rows; row++) {
			for (let column = 0; column < columns; column++) {
				const i = (row * columns + column) * 4;
				const [r = 0, g = 0, b = 0] = source.data.subarray(i, i + 3);
				const weight = 0.5 + light(r, g, b) * (gap - 0.9);
				context.rect(column * 2, (row + 0.5) * gap - weight / 2, 2, weight);
			}
		}
		context.fill();
	}
}
