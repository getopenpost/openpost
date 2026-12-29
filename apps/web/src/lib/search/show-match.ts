import type { Finding } from '@openpost/query-catalog';

const highlightName = 'search-match';
const lookFor = 6_000;
const keepFor = 5_000;
let stop = () => {};

const oneLine = (text: string) => text.replace(/\s+/g, ' ');

function visible(element: Element | null) {
	return element?.getClientRects().length && !element.closest('[aria-hidden="true"], [inert]');
}

/** Translate a position in the single-line excerpt back to the original DOM text. */
function originalOffset(value: string, offset: number) {
	for (const gap of value.matchAll(/\s{2,}/g)) {
		if (gap.index >= offset) break;
		offset += gap[0].length - 1;
	}
	return offset;
}

/** The matched words and the few characters around them, which tell two mentions apart. */
export function matchedPhrase(finding: Pick<Finding, 'excerpt'>) {
	const at = finding.excerpt.findIndex(({ match }) => match);
	if (at < 0) return null;
	const words = finding.excerpt[at].text;
	const before = (finding.excerpt[at - 1]?.text ?? '').replace(/^…/, '').slice(-12);
	const after = (finding.excerpt[at + 1]?.text ?? '').replace(/…$/, '').slice(0, 12);
	return { words, around: before + words + after };
}

/** The first text under `root` that holds the words, or a field whose value does. */
export function findText(root: Element, words: string, around = words): Range | Element | null {
	const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const context = oneLine(around);
	const lead = context.indexOf(oneLine(words));
	for (let node = texts.nextNode(); node; node = texts.nextNode()) {
		const value = node.nodeValue;
		if (!value?.includes(words)) continue;
		const at = oneLine(value).indexOf(context);
		if (at < 0) continue;
		const parent = node.parentElement;
		// The textarea's child text is its initial content, not the current value.
		if (parent instanceof HTMLTextAreaElement || !visible(parent)) continue;
		const start = originalOffset(value, at + lead);
		if (!value.startsWith(words, start)) continue;
		const range = document.createRange();
		range.setStart(node, start);
		range.setEnd(node, start + words.length);
		return range;
	}
	return (
		[...root.querySelectorAll('textarea')].find(
			(field) =>
				field.value.includes(words) && oneLine(field.value).includes(context) && visible(field)
		) ?? null
	);
}

/**
 * Brings the words someone searched for into view on the page they opened, and marks them for a
 * moment. It waits for the page to load and gives up as soon as the person does something else.
 */
export function showMatch(finding: Pick<Finding, 'excerpt'>) {
	stop();
	const phrase = matchedPhrase(finding);
	const root = document.getElementById('main-content');
	if (!phrase || !root) return;
	const path = location.href;
	const started = performance.now();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const finish = () => {
		stop = () => {};
		clearTimeout(timer);
		CSS.highlights?.delete(highlightName);
		for (const event of ['pointerdown', 'keydown', 'wheel'])
			window.removeEventListener(event, finish, true);
	};
	const look = () => {
		if (!root.isConnected || location.href !== path) return finish();
		// The exact place first. After a moment, any mention is better than none.
		const waited = performance.now() - started;
		const found =
			findText(root, phrase.words, phrase.around) ??
			(waited > 1_200 ? findText(root, phrase.words) : null);
		if (!found) {
			timer = setTimeout(waited > lookFor ? finish : look, 100);
			return;
		}
		const element = found instanceof Range ? found.startContainer.parentElement : found;
		const box = found.getBoundingClientRect();
		if (box.top < 96 || box.bottom > innerHeight - 96) element?.scrollIntoView({ block: 'center' });
		if (found instanceof Range && 'Highlight' in window)
			CSS.highlights?.set(highlightName, new Highlight(found));
		timer = setTimeout(finish, keepFor);
	};
	for (const event of ['pointerdown', 'keydown', 'wheel'])
		window.addEventListener(event, finish, { capture: true, passive: true });
	stop = finish;
	look();
}
