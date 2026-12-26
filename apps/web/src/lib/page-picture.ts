/**
 * Draws the page as it is on screen, without asking to record the screen.
 *
 * It is copied into an SVG picture together with its own style sheets, so
 * the browser lays the copy out by the same rules as the original. Measured
 * sizes are never frozen into it: at 110% zoom they are a fraction too small
 * for their own text, which then wraps and pushes everything around it.
 *
 * An SVG picture cannot load anything, so fonts and images travel inside it.
 * Passwords, codes, card numbers and `[data-feedback-redact]` content are left
 * blank, videos and frames stay empty, and `[data-feedback-ignore]` is removed.
 */

// A font or image that does not load in this time is left out of the picture.
const RESOURCE_TIMEOUT_MS = 3000;
// Pictures on other servers are asked for again, so one slow server is not waited for.
const REMOTE_PICTURE_TIMEOUT_MS = 2000;
// Copying a larger drawing surface could take more memory than the page itself.
const LARGEST_CANVAS_PIXELS = 16_000_000;
const EMPTY_PICTURE = 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';
const SVG = 'http://www.w3.org/2000/svg';
// The first layer wins among important rules. Entrance animations would start over.
const STILL =
	'@layer page-picture{*,::before,::after{animation:none!important;transition:none!important}}';

/** The page in its window, `ratio` canvas pixels to a CSS pixel. */
export function drawPage(ratio: number) {
	return draw(document.documentElement, window.innerWidth, window.innerHeight, ratio);
}

/** One element on its own, `ratio` canvas pixels to a CSS pixel. */
export function drawElement(element: HTMLElement, ratio: number) {
	return draw(element, element.offsetWidth, element.offsetHeight, ratio);
}

async function draw(source: HTMLElement, width: number, height: number, ratio: number) {
	const page = document.documentElement;
	const [sheets, fonts, pictures] = await Promise.all([
		Promise.all([...document.styleSheets, ...document.adoptedStyleSheets].map(sheetText)),
		usedFonts(),
		readPictures(source, ratio)
	]);
	const copy = copyOf(source, pictures);
	const root = source === page ? copy : inPage(copy);
	await Promise.all([root, ...root.querySelectorAll('[style*="url("]')].map(embedStyleUrls));

	const svg = document.implementation.createDocument(SVG, 'svg').documentElement;
	// `:root` is the picture here: it carries the theme, and `rem` follows its size.
	for (const { name, value } of page.attributes) svg.setAttribute(name, value);
	await embedStyleUrls(svg);
	const rootStyle = `width:${width}px;height:${height}px;font-size:${getComputedStyle(page).fontSize}`;
	svg.setAttribute('style', `${svg.getAttribute('style') ?? ''};${rootStyle}`);
	svg.setAttribute('width', String(width));
	svg.setAttribute('height', String(height));
	const style = document.createElementNS(SVG, 'style');
	style.textContent = [STILL, ...sheets.map(asShown), ...fonts].join('\n');
	// At 110% zoom, Chromium rounds sizes to screen pixels. Laid out in those and shrunk back.
	const isChromium = navigator.userAgent.includes('Chrome/');
	const scale = window.devicePixelRatio;
	const zoom = isChromium && !Number.isInteger(scale) ? scale : 1;
	const frame = document.createElementNS(SVG, 'foreignObject');
	// The page may leave room for a scrollbar beside it.
	const room = source === page ? page.getBoundingClientRect().width : width;
	frame.setAttribute('width', String(room * zoom));
	frame.setAttribute('height', String(height * zoom));
	frame.setAttribute('transform', `scale(${1 / zoom})`);
	// Sticky bars need something that scrolls around them, as the window does.
	root.style.cssText += `;zoom:${zoom};height:${height}px;overflow:hidden;scrollbar-gutter:auto`;
	frame.append(root);
	svg.append(style, frame);

	const image = new Image();
	image.decoding = 'sync';
	const markup = validXml(new XMLSerializer().serializeToString(svg));
	image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
	await image.decode();
	const canvas = document.createElement('canvas');
	canvas.width = Math.floor(width * ratio);
	canvas.height = Math.floor(height * ratio);
	const context = canvas.getContext('2d');
	if (!context) return null;
	const paint = () => {
		for (const color of ['#fff', ...[page, document.body].map(backgroundOf)]) {
			context.fillStyle = color;
			context.fillRect(0, 0, canvas.width, canvas.height);
		}
		context.drawImage(image, 0, 0, canvas.width, canvas.height);
	};
	paint();
	if (!isChromium) {
		// Safari can draw the picture before the fonts and images inside it are ready.
		await new Promise((resolve) => setTimeout(resolve, 100));
		paint();
	}
	return canvas;
}

/** An element on its own still takes its font and theme from the page around it. */
function inPage(element: HTMLElement) {
	const root = document.importNode(document.documentElement, false);
	const body = document.importNode(document.body, false);
	body.removeAttribute('style');
	body.append(element);
	root.append(body);
	return root;
}

function backgroundOf(element: Element) {
	return getComputedStyle(element).backgroundColor;
}

/** A copy with what the markup alone does not say: written text, choices, scrolling. */
function copyOf(source: HTMLElement, pictures: Map<string, string>) {
	// Copied into a document that is never shown, so its images and frames do not load.
	const inert = document.implementation.createHTMLDocument('');
	const root = inert.importNode(source, true);
	const copies = root.querySelectorAll<SVGElement | HTMLElement>('*');
	const left: Node[] = [];
	source.querySelectorAll('*').forEach((original, index) => {
		if (original.matches('head,script,style,link,noscript,template,[data-feedback-ignore]')) {
			left.push(copies[index]);
		} else {
			finishCopy(original, copies[index], pictures);
		}
	});
	if (source.scrollTop || source.scrollLeft) scrollCopy(source, root);
	const comments = inert.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
	while (comments.nextNode()) left.push(comments.currentNode);
	for (const node of left) node.parentNode?.removeChild(node);
	return root;
}

function finishCopy(
	original: Element,
	copy: SVGElement | HTMLElement,
	pictures: Map<string, string>
) {
	if (original instanceof HTMLInputElement || original instanceof HTMLTextAreaElement) {
		const secret = isSecretField(original);
		if (secret) copy.removeAttribute('placeholder');
		const text = secret ? '' : original.value;
		if (original instanceof HTMLTextAreaElement) copy.textContent = text;
		else copy.setAttribute('value', text);
		if (original instanceof HTMLInputElement) copy.toggleAttribute('checked', original.checked);
	} else if (original.hasAttribute('data-feedback-redact')) {
		copy.style.setProperty('opacity', '0', 'important');
	} else if (original instanceof HTMLOptionElement) {
		copy.toggleAttribute('selected', original.selected);
	} else if (original instanceof HTMLImageElement) {
		finishImage(original, copy, pictures);
	} else if (original instanceof HTMLCanvasElement) {
		const drawing = readCanvas(original);
		copy.style.setProperty('background', `url("${drawing}") 0 0 / 100% 100%`, 'important');
	} else if (original.matches('source,video,audio,iframe,embed,object')) {
		for (const name of ['src', 'srcset', 'srcdoc', 'poster', 'data']) copy.removeAttribute(name);
	}
	if (original instanceof HTMLElement) finishScroller(original, copy);
}

/** Drawn at the size it has on the page, whatever size its copy is. */
function finishImage(
	original: HTMLImageElement,
	copy: SVGElement | HTMLElement,
	pictures: Map<string, string>
) {
	const address = original.currentSrc;
	const picture = address.startsWith('data:') ? address : pictures.get(address);
	const { width, height } = getComputedStyle(original);
	copy.setAttribute('src', picture ?? EMPTY_PICTURE);
	for (const name of ['srcset', 'sizes', 'loading']) copy.removeAttribute(name);
	copy.style.width = width;
	copy.style.height = height;
	const letters = copy
		.closest('[data-slot="avatar"]')
		?.querySelector<HTMLElement>('[data-slot="avatar-fallback"]');
	if (picture || !address || !letters) return;
	copy.style.display = 'none';
	letters.style.removeProperty('display');
	letters.style.visibility = 'visible';
}

/** A scrollbar takes room in the copy only if it does on the page. */
function finishScroller(original: HTMLElement, copy: SVGElement | HTMLElement) {
	const { scrollHeight, clientHeight, scrollWidth, clientWidth } = original;
	if (scrollHeight <= clientHeight && scrollWidth <= clientWidth) return;
	const { borderLeftWidth, borderRightWidth, borderTopWidth, borderBottomWidth } =
		getComputedStyle(original);
	const across = parseFloat(borderLeftWidth) + parseFloat(borderRightWidth) + clientWidth;
	const along = parseFloat(borderTopWidth) + parseFloat(borderBottomWidth) + clientHeight;
	const hasBarBeside = original.offsetWidth - across >= 1;
	const hasBarBelow = original.offsetHeight - along >= 1;
	if (!hasBarBeside && !hasBarBelow) copy.style.scrollbarWidth = 'none';
	if (!original.scrollTop && !original.scrollLeft) return;
	// Scrolled content is shorter in the copy. Keep the room, without a bar in the wrong place.
	if (hasBarBeside) copy.style.overflowY = 'scroll';
	if (hasBarBelow) copy.style.overflowX = 'scroll';
	copy.style.scrollbarColor = 'transparent transparent';
	scrollCopy(original, copy);
}

/** A picture has no scroll position, so its content starts that much further up instead. */
function scrollCopy(original: Element, copy: SVGElement | HTMLElement) {
	const { scrollTop, scrollLeft } = original;
	const style = getComputedStyle(original);
	const isRow = style.display.endsWith('flex') && style.flexDirection.startsWith('row');
	let above = true;
	Array.from(original.children).forEach((child, index) => {
		const moved = copy.children[index];
		if (!(moved instanceof HTMLElement)) return;
		const { position, display, top, left, marginTop } = getComputedStyle(child);
		if (display === 'none' || position === 'fixed') return;
		if (position === 'absolute') {
			moved.style.top = `${parseFloat(top) - scrollTop}px`;
		} else if (above) {
			// What follows moves along with it, and sticky headings still stick.
			moved.style.marginTop = `${parseFloat(marginTop) - scrollTop}px`;
			above = isRow;
		}
		if (!scrollLeft || position === 'sticky') return;
		if (position === 'static') moved.style.position = 'relative';
		moved.style.left = `${(parseFloat(left) || 0) - scrollLeft}px`;
	});
}

/** Drawn as an empty field, so the form around it keeps its shape. */
function isSecretField(field: HTMLInputElement | HTMLTextAreaElement) {
	return (
		field.type === 'password' ||
		field.closest('[data-feedback-redact]') !== null ||
		/one-time-code|current-password|new-password|(^|\s)cc-/.test(
			field.getAttribute('autocomplete') ?? ''
		)
	);
}

/**
 * The pictures in view as data URLs, by address, no larger than they are shown.
 * Pictures from this server are copied from the page. Another server's picture
 * can only be copied if that server allows it (CORS); the others are missing.
 */
async function readPictures(source: HTMLElement, ratio: number) {
	const shown = new Map<string, { image: HTMLImageElement; box: DOMRect }>();
	for (const image of source.querySelectorAll('img')) {
		const address = image.currentSrc;
		if (!address || address.startsWith('data:') || !image.complete || !image.naturalWidth) continue;
		const box = image.getBoundingClientRect();
		if (!box.width || !box.height || !isInWindow(box)) continue;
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

function isInWindow({ top, right, bottom, left }: DOMRect) {
	return bottom > 0 && right > 0 && top < window.innerHeight && left < window.innerWidth;
}

function readCanvas(canvas: HTMLCanvasElement) {
	if (!canvas.width || canvas.width * canvas.height > LARGEST_CANVAS_PIXELS) return EMPTY_PICTURE;
	try {
		return canvas.toDataURL();
	} catch {
		// Another server's picture was drawn on it.
		return EMPTY_PICTURE;
	}
}

/** The sheet as written: the browser's own text of a rule loses shorthands with variables. */
async function sheetText(sheet: CSSStyleSheet) {
	if (sheet.disabled) return '';
	try {
		const written = sheet.href
			? await (await fetch(sheet.href, { signal: AbortSignal.timeout(RESOURCE_TIMEOUT_MS) })).text()
			: sheet.ownerNode?.textContent;
		const text = written || Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n');
		return sheet.media.length ? `@media ${sheet.media.mediaText}{${text}}` : text;
	} catch {
		return '';
	}
}

/**
 * Conditions and window sizes as they are here. A picture has no pointer, and
 * Firefox takes the size it is drawn at for its window.
 */
function asShown(css: string) {
	const { innerWidth, innerHeight } = window;
	const sides = new Map([
		['w', innerWidth],
		['i', innerWidth],
		['h', innerHeight],
		['b', innerHeight],
		['min', Math.min(innerWidth, innerHeight)],
		['max', Math.max(innerWidth, innerHeight)]
	]);
	return (
		css
			.replace(/@font-face\s*\{[^}]*\}/g, '')
			// Class names hold the same words, with a backslash before the punctuation.
			.replace(/(?<!\\)@media\s*([^{;]+)\{/g, (_, query: string) =>
				window.matchMedia(query).matches ? '@media all{' : '@media not all{'
			)
			.replace(
				/(?<=(?<!\\)[\s:(,+*/]-?)(\d*\.?\d+)[dsl]?v(w|h|i|b|min|max)\b/g,
				(_, amount: string, side: string) => `${(Number(amount) * (sides.get(side) ?? 0)) / 100}px`
			)
	);
}

/** The font files the page has loaded, as rules that carry them. */
async function usedFonts() {
	const loaded = new Set(
		Array.from(document.fonts)
			.filter((face) => face.status === 'loaded')
			.map((face) => fontKey(face.family, face.style, face.weight, face.unicodeRange))
	);
	const rules = Array.from(document.styleSheets).flatMap((sheet) => {
		try {
			return Array.from(sheet.cssRules).filter((rule) => rule instanceof CSSFontFaceRule);
		} catch {
			return [];
		}
	});
	return Promise.all(
		rules.map(async ({ style, cssText, parentStyleSheet }) => {
			const value = (name: string) => style.getPropertyValue(name);
			const key = fontKey(
				value('font-family'),
				value('font-style'),
				value('font-weight'),
				value('unicode-range')
			);
			if (!loaded.has(key)) return '';
			return embedUrls(cssText, parentStyleSheet?.href ?? undefined);
		})
	);
}

function fontKey(family: string, style: string, weight: string, range: string) {
	return [
		family.replace(/["']/g, ''),
		style || 'normal',
		(weight || '400').replace(/\bnormal\b/g, '400').replace(/\bbold\b/g, '700'),
		(range || 'U+0-10FFFF').replace(/\s/g, '').toUpperCase()
	].join('|');
}

async function embedStyleUrls(element: Element) {
	const style = element.getAttribute('style');
	if (style?.includes('url(')) element.setAttribute('style', await embedUrls(style));
}

/** Files named in CSS, as data URLs. One that cannot be read stays an address, which draws nothing. */
async function embedUrls(css: string, base = document.baseURI) {
	const addresses = new Set(
		Array.from(css.matchAll(/url\(\s*["']?(?!data:|#)([^"')]+)["']?\s*\)/g), (match) => match[1])
	);
	const files = await Promise.all(
		Array.from(addresses, async (address) => {
			try {
				const response = await fetch(new URL(address, base), {
					signal: AbortSignal.timeout(RESOURCE_TIMEOUT_MS)
				});
				return [address, response.ok ? await readDataUrl(await response.blob()) : address];
			} catch {
				return [address, address];
			}
		})
	);
	return files.reduce((text, [address, file]) => text.replaceAll(address, file), css);
}

function readDataUrl(blob: Blob) {
	return new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
}

/** XML refuses control characters, and an address refuses half of a character pair. */
function validXml(text: string) {
	// eslint-disable-next-line no-control-regex
	return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|\p{Surrogate}/gu, '');
}
