import type { Finding } from '@openpost/query-catalog';

const highlightName = 'search-match';
const lookFor = 6_000;
const keepFor = 5_000;
let stop = () => {};

const oneLine = (text: string) => text.replace(/\s+/g, ' ');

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
	for (let node = texts.nextNode(); node; node = texts.nextNode()) {
		if (!node.nodeValue?.includes(words) || !oneLine(node.nodeValue).includes(oneLine(around)))
			continue;
		const parent = node.parentElement;
		if (!parent?.getClientRects().length || parent.closest('[aria-hidden="true"], [inert]'))
			continue;
		// Skip an earlier mention of the same words in this text.
		const lead = around.slice(0, around.indexOf(words));
		const exact = node.nodeValue.indexOf(lead + words);
		const start = exact < 0 ? node.nodeValue.indexOf(words) : exact + lead.length;
		const range = document.createRange();
		range.setStart(node, start);
		range.setEnd(node, start + words.length);
		return range;
	}
	return (
		[...root.querySelectorAll('textarea')].find(
			(field) => field.value.includes(words) && field.getClientRects().length > 0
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
	const path = location.pathname;
	const started = performance.now();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const finish = () => {
		clearTimeout(timer);
		CSS.highlights?.delete(highlightName);
		for (const event of ['pointerdown', 'keydown', 'wheel'])
			window.removeEventListener(event, finish, true);
	};
	const look = () => {
		if (location.pathname !== path) return finish();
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
