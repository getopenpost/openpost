import { afterEach, expect, it, vi } from 'vitest';
import { captureViewport, type FeedbackShot } from './feedback-capture';

afterEach(() => {
	document.body.replaceChildren();
	vi.restoreAllMocks();
});

function show(html: string) {
	document.body.innerHTML = `<main style="position:fixed;inset:0;background:#fff;color:#000;font:20px monospace">${html}</main>`;
}

/** Pixels in the element's box that match, as the shot draws them. */
function count(
	shot: FeedbackShot,
	id: string,
	matches: (r: number, g: number, b: number) => boolean
) {
	const box = document.getElementById(id)!.getBoundingClientRect();
	const scale = shot.canvas.width / shot.width;
	const { data } = shot.canvas
		.getContext('2d')!
		.getImageData(box.x * scale, box.y * scale, box.width * scale, box.height * scale);
	let found = 0;
	for (let i = 0; i < data.length; i += 4) if (matches(data[i], data[i + 1], data[i + 2])) found++;
	return found;
}
const dark = (r: number, g: number, b: number) => r + g + b < 200;
const red = (r: number, g: number, b: number) => r > 200 && g < 80 && b < 80;

async function pictureBlob() {
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = 40;
	const context = canvas.getContext('2d')!;
	context.fillStyle = '#f00';
	context.fillRect(0, 0, 40, 40);
	return new Promise<Blob>((resolve) => canvas.toBlob((blob) => resolve(blob!)));
}

it('draws written text and leaves secrets out', async () => {
	const field = 'position:absolute;left:0;width:300px;height:40px;border:0;background:#fff';
	show(`
		<div id="editor" contenteditable="true" style="${field};top:0">Glaze day</div>
		<textarea id="note" style="${field};top:50px"></textarea>
		<input id="password" type="password" style="${field};top:100px">
		<input id="code" autocomplete="one-time-code" style="${field};top:150px">
		<input id="token" data-feedback-redact style="${field};top:200px">
		<p id="secret" data-feedback-redact style="${field};top:250px;margin:0">op_secret</p>`);
	for (const field of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
		'textarea, input'
	)) {
		field.value = 'HHHHHHHH';
	}
	const shot = (await captureViewport())!;
	expect(count(shot, 'editor', dark)).toBeGreaterThan(50);
	expect(count(shot, 'note', dark)).toBeGreaterThan(50);
	for (const id of ['password', 'code', 'token', 'secret']) {
		expect(count(shot, id, dark), id).toBe(0);
	}
});

it('draws pictures, and letters for an avatar it may not read', async () => {
	const local = URL.createObjectURL(await pictureBlob());
	const avatar = (id: string, top: number) => `
		<span id="${id}" data-slot="avatar" style="position:absolute;top:${top}px;left:0;width:40px;height:40px">
			<img src="${local}" style="position:absolute;inset:0;width:40px;height:40px">
			<b data-slot="avatar-fallback" style="visibility:hidden">H</b>
		</span>`;
	show(avatar('readable', 0) + avatar('blocked', 60) + avatar('here', 120));
	const images = [...document.images];
	await Promise.all(images.map((image) => image.decode()));
	// The page shows both remote pictures; only one server lets scripts read its own.
	for (const [index, address] of [
		'https://open.example/a.png',
		'https://closed.example/a.png'
	].entries()) {
		Object.defineProperty(images[index], 'currentSrc', { value: address });
	}
	const original = window.fetch;
	vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
		const address = String(input);
		if (address.startsWith('https://open.example/')) return new Response(await pictureBlob());
		if (address.startsWith('https://closed.example/')) throw new TypeError('Failed to fetch');
		return original(input, init);
	});
	const shot = (await captureViewport())!;
	URL.revokeObjectURL(local);
	expect(count(shot, 'readable', red)).toBeGreaterThan(1000);
	expect(count(shot, 'here', red)).toBeGreaterThan(1000);
	expect(count(shot, 'blocked', red)).toBe(0);
	expect(count(shot, 'blocked', dark)).toBeGreaterThan(10);
});

it('draws a scrolled list where the person left it, with its heading in place', async () => {
	const row = (id: string, color: string) =>
		`<div id="${id}" style="height:60px;background:${color}"></div>`;
	show(`
		<div id="list" style="height:120px;width:200px;overflow:auto">
			<div>
				<div id="heading" style="position:sticky;top:0;height:20px;background:#000"></div>
				${row('first', '#fff')}${row('second', '#fff')}${row('third', '#f00')}${row('last', '#fff')}
			</div>
		</div>`);
	document.getElementById('list')!.scrollTop = 100;
	const { width } = document.getElementById('third')!.getBoundingClientRect();
	const shot = (await captureViewport())!;
	const scale = (shot.canvas.width / shot.width) ** 2;
	expect(count(shot, 'heading', dark)).toBeCloseTo(width * 20 * scale, -3);
	expect(count(shot, 'third', red)).toBeCloseTo(width * 60 * scale, -3);
});
