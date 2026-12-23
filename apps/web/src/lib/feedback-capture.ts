/**
 * The page as the person sees it, for a feedback report: captured before the
 * dialog opens, kept in the browser, and sent only if they keep it. Pictures
 * and written text are drawn; passwords, one-time codes, card numbers, videos,
 * frames and `[data-feedback-redact]` content are left out.
 * `[data-feedback-ignore]` marks the feedback flow's own layers.
 */

/** A rectangle in CSS pixels of the viewport the shot was taken from. */
export interface FeedbackArea {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface FeedbackShot {
	canvas: HTMLCanvasElement;
	/** Shown under the marking layer at the viewport's CSS size. */
	url: string;
	width: number;
	height: number;
}

/** Smaller than this on either side is a click, not an area. */
export const SMALLEST_AREA_SIDE = 8;
// Sharp enough to read text on a laptop screen; the byte budget shrinks it further.
const LONGEST_SIDE = 2400;
const CAPTURE_TIMEOUT_MS = 10_000;
// A font or image that does not load in this time is left out of the picture.
const RESOURCE_TIMEOUT_MS = 3000;
// Pictures on other servers are asked for again, so one slow server is not waited for.
const REMOTE_PICTURE_TIMEOUT_MS = 2000;
// Copying a larger drawing surface could take more memory than the page itself.
const LARGEST_CANVAS_PIXELS = 16_000_000;

/** The rectangle between two pointer positions, clamped to the viewport. */
export function areaBetween(
	start: { x: number; y: number },
	end: { x: number; y: number },
	bounds: { width: number; height: number }
): FeedbackArea {
	const clampX = (value: number) => Math.max(0, Math.min(bounds.width, value));
	const clampY = (value: number) => Math.max(0, Math.min(bounds.height, value));
	const left = clampX(Math.min(start.x, end.x));
	const top = clampY(Math.min(start.y, end.y));
	return {
		x: left,
		y: top,
		width: clampX(Math.max(start.x, end.x)) - left,
		height: clampY(Math.max(start.y, end.y)) - top
	};
}

export function isMarkableArea(area: FeedbackArea) {
	return area.width >= SMALLEST_AREA_SIDE && area.height >= SMALLEST_AREA_SIDE;
}

/** The viewport as a canvas; null when it cannot be drawn in time. */
export async function captureViewport(): Promise<FeedbackShot | null> {
	const width = window.innerWidth;
	const height = window.innerHeight;
	const ratio = Math.min(window.devicePixelRatio || 1, 2, LONGEST_SIDE / Math.max(width, height));
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const late = new Promise<null>((resolve) => {
			timer = setTimeout(() => resolve(null), CAPTURE_TIMEOUT_MS);
		});
		const canvas = await Promise.race([drawViewport(width, height, ratio), late]);
		if (!canvas) return null;
		return { canvas, url: canvas.toDataURL('image/jpeg', 0.9), width, height };
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}

async function drawViewport(width: number, height: number, ratio: number) {
	const filter = drawnFilter(width, height);
	const [{ domToCanvas }, pictures] = await Promise.all([
		import('modern-screenshot'),
		readPictures(width, height, ratio)
	]);
	const style: Partial<CSSStyleDeclaration> = { overflow: 'hidden' };
	if (window.scrollX || window.scrollY) {
		style.transform = `translate(${-window.scrollX}px, ${-window.scrollY}px)`;
		style.transformOrigin = 'top left';
	}
	return domToCanvas(document.documentElement, {
		width,
		height,
		scale: ratio,
		style,
		backgroundColor: getComputedStyle(document.documentElement).backgroundColor || '#ffffff',
		includeStyleProperties: plainStyleProperties(),
		filter,
		// Scrolled panels are drawn where the person left them.
		features: { restoreScrollPosition: true },
		fetch: { placeholderImage: EMPTY_PICTURE },
		fetchFn: async (url) => pictures.get(url) ?? false,
		onCloneEachNode: (clone) => finishClone(clone, pictures),
		timeout: RESOURCE_TIMEOUT_MS
	});
}

const EMPTY_PICTURE = 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';

/**
 * The pictures in view as data URLs, by address, no larger than they are shown.
 * Pictures from this server are copied from the page. Another server's picture
 * can only be copied if that server allows it (CORS); the others are missing.
 */
async function readPictures(width: number, height: number, ratio: number) {
	const shown = new Map<string, { image: HTMLImageElement; box: DOMRect }>();
	for (const image of document.images) {
		const address = image.currentSrc;
		if (!address || address.startsWith('data:') || !image.complete || !image.naturalWidth) continue;
		const box = image.getBoundingClientRect();
		if (!box.width || !box.height || !overlaps(box, width, height)) continue;
		if (image.closest('[data-feedback-ignore],[data-feedback-redact]')) continue;
		const known = shown.get(address);
		if (!known || known.box.width * known.box.height < box.width * box.height) {
			shown.set(address, { image, box });
		}
	}
	const pictures = new Map<string, string>();
	await Promise.all(
		Array.from(shown, async ([address, { image, box }]) => {
			try {
				const picture = isRemote(address)
					? await fetchPicture(address, box, ratio)
					: copyPicture(image, box, ratio);
				if (picture) pictures.set(address, picture);
			} catch {
				// Not readable: the avatar shows its letters, other pictures stay blank.
			}
		})
	);
	return pictures;
}

function isRemote(address: string) {
	const url = new URL(address, window.location.href);
	return url.protocol.startsWith('http') && url.origin !== window.location.origin;
}

async function fetchPicture(address: string, box: DOMRect, ratio: number) {
	const response = await fetch(address, {
		mode: 'cors',
		credentials: 'omit',
		referrerPolicy: 'no-referrer',
		// The copy the page loaded may be cached without its CORS header.
		cache: 'reload',
		signal: AbortSignal.timeout(REMOTE_PICTURE_TIMEOUT_MS)
	});
	if (!response.ok) return null;
	const local = URL.createObjectURL(await response.blob());
	try {
		const image = new Image();
		image.src = local;
		await image.decode();
		return copyPicture(image, box, ratio);
	} finally {
		URL.revokeObjectURL(local);
	}
}

function copyPicture(image: HTMLImageElement, box: DOMRect, ratio: number) {
	const { naturalWidth, naturalHeight } = image;
	const scale = Math.min(
		1,
		Math.max((box.width * ratio) / naturalWidth, (box.height * ratio) / naturalHeight)
	);
	const copy = document.createElement('canvas');
	copy.width = Math.max(1, Math.round(naturalWidth * scale));
	copy.height = Math.max(1, Math.round(naturalHeight * scale));
	const context = copy.getContext('2d');
	if (!context) return null;
	context.imageSmoothingQuality = 'high';
	context.drawImage(image, 0, 0, copy.width, copy.height);
	return copy.toDataURL('image/webp', 0.9);
}

/** Fixes what a copied element loses: typed text, choices and missing avatars. */
function finishClone(clone: Node, pictures: Map<string, string>) {
	if (clone instanceof HTMLInputElement) {
		if (isSecretField(clone)) clone.setAttribute('value', '');
		clone.toggleAttribute('checked', clone.checked);
	} else if (clone instanceof HTMLTextAreaElement) {
		clone.textContent = isSecretField(clone) ? '' : clone.getAttribute('value');
	} else if (clone instanceof HTMLSelectElement) {
		const value = clone.getAttribute('value');
		for (const option of clone.options) option.toggleAttribute('selected', option.value === value);
	} else if (clone instanceof HTMLElement && clone.dataset.slot === 'avatar') {
		const image = clone.querySelector('img');
		const letters = clone.querySelector<HTMLElement>('[data-slot="avatar-fallback"]');
		if (!image || !letters || image.src.startsWith('data:') || pictures.has(image.src)) return;
		image.remove();
		letters.style.visibility = 'visible';
		if (letters.style.display === 'none') letters.style.display = 'flex';
	}
}

/** Drawn as an empty field, so the form around it keeps its shape. */
function isSecretField(field: HTMLInputElement | HTMLTextAreaElement) {
	return (
		field.type === 'password' ||
		field.hasAttribute('data-feedback-redact') ||
		/one-time-code|current-password|new-password|(^|\s)cc-/.test(
			field.getAttribute('autocomplete') ?? ''
		)
	);
}

function overlaps(box: DOMRect, width: number, height: number) {
	return box.bottom > 0 && box.right > 0 && box.top < height && box.left < width;
}

/**
 * Every computed property except custom properties. The theme defines hundreds
 * of `--*` tokens that every element inherits; computed values already resolve
 * them, and copying them per element made a capture take seconds.
 */
function plainStyleProperties() {
	const computed = getComputedStyle(document.documentElement);
	const names: string[] = [];
	for (let index = 0; index < computed.length; index++) {
		const name = computed[index];
		if (name && !name.startsWith('--')) names.push(name);
	}
	return names;
}

/**
 * Leaves out private content and anything inside an element scrolled out of
 * view. Out-of-view elements keep their own box, so the layout does not move.
 */
function drawnFilter(width: number, height: number) {
	const visible = new Map<Element, boolean>();
	const inView = (element: Element) => {
		let answer = visible.get(element);
		if (answer === undefined) {
			const box = element.getBoundingClientRect();
			answer = (box.width === 0 && box.height === 0) || overlaps(box, width, height);
			visible.set(element, answer);
		}
		return answer;
	};
	return (node: Node) => {
		if (!includeFeedbackNode(node)) return false;
		const parent = node.parentElement;
		return !parent || parent === document.documentElement || inView(parent);
	};
}

/**
 * The shot with everything outside `area` dimmed and the area outlined, or the
 * shot unchanged when nothing was marked.
 */
export function markShot(shot: FeedbackShot, area: FeedbackArea | null): HTMLCanvasElement {
	if (!area) return shot.canvas;
	const scale = shot.canvas.width / shot.width;
	const marked = document.createElement('canvas');
	marked.width = shot.canvas.width;
	marked.height = shot.canvas.height;
	const context = marked.getContext('2d');
	if (!context) return shot.canvas;
	const box = {
		x: area.x * scale,
		y: area.y * scale,
		width: area.width * scale,
		height: area.height * scale
	};
	context.drawImage(shot.canvas, 0, 0);
	context.fillStyle = 'rgba(0, 0, 0, 0.45)';
	context.beginPath();
	context.rect(0, 0, marked.width, marked.height);
	context.rect(box.x, box.y, box.width, box.height);
	context.fill('evenodd');
	context.strokeStyle = '#e5484d';
	context.strokeStyle = highlightColor();
	context.lineWidth = Math.max(2, 3 * scale);
	context.strokeRect(box.x, box.y, box.width, box.height);
	return marked;
}

/** A JPEG data URL within `maxBytes`, shrinking the image once if needed. */
export function encodeShot(
	canvas: HTMLCanvasElement,
	maxBytes: number
): { dataURL: string; bytes: number } | null {
	let dataURL = canvas.toDataURL('image/jpeg', 0.78);
	let bytes = encodedDataURLBytes(dataURL);
	if (bytes > maxBytes) {
		const scale = Math.sqrt(maxBytes / bytes) * 0.9;
		const resized = document.createElement('canvas');
		resized.width = Math.max(1, Math.floor(canvas.width * scale));
		resized.height = Math.max(1, Math.floor(canvas.height * scale));
		resized.getContext('2d')?.drawImage(canvas, 0, 0, resized.width, resized.height);
		dataURL = resized.toDataURL('image/jpeg', 0.68);
		bytes = encodedDataURLBytes(dataURL);
	}
	return bytes > maxBytes ? null : { dataURL, bytes };
}

function encodedDataURLBytes(dataURL: string) {
	const encoded = dataURL.split(',', 2)[1] ?? '';
	return Math.floor((encoded.length * 3) / 4);
}

function highlightColor() {
	return (
		getComputedStyle(document.documentElement).getPropertyValue('--destructive').trim() || '#e5484d'
	);
}

function includeFeedbackNode(node: Node) {
	if (!(node instanceof Element)) return true;
	if (node.closest('[data-feedback-ignore]')) return false;
	const redacted = node.closest('[data-feedback-redact]');
	const isField = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement;
	if (redacted && !(redacted === node && isField)) return false;
	if (node instanceof HTMLVideoElement || node instanceof HTMLIFrameElement) return false;
	return !(node instanceof HTMLCanvasElement && node.width * node.height > LARGEST_CANVAS_PIXELS);
}
