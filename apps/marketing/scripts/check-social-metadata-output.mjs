import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { marketingSocialEntries } from '@openpost/social-images';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(scriptDir, '../dist');
const pngSignature = [0x50, 0x4e, 0x47]; // "PNG"
const concurrency = 32;

function outputFile(routePath) {
	return routePath === '/'
		? path.join(dist, 'index.html')
		: path.join(dist, `${routePath.slice(1)}.html`);
}

function hasExactlyOne(html, value) {
	const first = html.indexOf(value);
	return first !== -1 && html.indexOf(value, first + value.length) === -1;
}

async function checkPngHeader(imageFile) {
	try {
		const header = await Bun.file(imageFile).slice(0, 24).bytes();
		if (
			header.length < 24 ||
			header[1] !== pngSignature[0] ||
			header[2] !== pngSignature[1] ||
			header[3] !== pngSignature[2]
		) {
			return 'not-png';
		}
		const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
		if (view.getUint32(16) !== 1200 || view.getUint32(20) !== 630) {
			return 'bad-dimensions';
		}
		return 'ok';
	} catch {
		return 'missing';
	}
}

async function checkEntry(entry) {
	const entryProblems = [];
	const file = outputFile(entry.path);
	const image = entry.imageUrl;
	const imageFile = path.join(dist, new URL(image).pathname.slice(1));

	let html;
	let pngStatus;
	try {
		[html, pngStatus] = await Promise.all([readFile(file, 'utf8'), checkPngHeader(imageFile)]);
	} catch {
		return {
			imageUrl: null,
			problems: [`${entry.path}: missing prerendered HTML at ${path.relative(dist, file)}`]
		};
	}

	// Svelte writes attribute values with ampersands escaped, so compare against that form.
	const serialized = (value) => value.replaceAll('&', '&amp;');
	const expected = [
		['property="og:title"', serialized(entry.socialTitle)],
		['property="og:description"', serialized(entry.description)],
		['property="og:url"', entry.canonical],
		['property="og:image"', serialized(image)],
		['property="og:image:alt"', serialized(entry.imageAlt)],
		['name="twitter:card"', 'summary_large_image'],
		['name="twitter:image"', serialized(image)]
	];

	for (const [attribute, value] of expected) {
		if (!html.includes(attribute) || !html.includes(value)) {
			entryProblems.push(`${entry.path}: missing ${attribute} with ${value}`);
		}
	}

	if (!hasExactlyOne(html, 'property="og:image"')) {
		entryProblems.push(`${entry.path}: expected exactly one og:image tag`);
	}

	if (pngStatus === 'not-png') {
		entryProblems.push(`${entry.path}: social image is not a PNG`);
	} else if (pngStatus === 'bad-dimensions') {
		entryProblems.push(`${entry.path}: social image is not 1200x630`);
	} else if (pngStatus === 'missing') {
		entryProblems.push(`${entry.path}: missing social image at ${path.relative(dist, imageFile)}`);
	}

	return { imageUrl: image, problems: entryProblems };
}

const results = new Array(marketingSocialEntries.length);
let nextIndex = 0;
const [ogEntries] = await Promise.all([
	readdir(path.join(dist, 'og')),
	...Array.from({ length: Math.min(concurrency, marketingSocialEntries.length) }, async () => {
		while (nextIndex < marketingSocialEntries.length) {
			const index = nextIndex++;
			results[index] = await checkEntry(marketingSocialEntries[index]);
		}
	})
]);

const problems = [];
const imageUrls = new Set();
for (const result of results) {
	if (result.problems.length) problems.push(...result.problems);
	if (result.imageUrl !== null) imageUrls.add(result.imageUrl);
}

if (imageUrls.size !== marketingSocialEntries.length) {
	problems.push('marketing routes do not have unique social image URLs');
}
const generatedImages = ogEntries.filter((file) => file.endsWith('.png'));
if (generatedImages.length !== marketingSocialEntries.length) {
	problems.push(
		`expected ${marketingSocialEntries.length} generated images, found ${generatedImages.length}`
	);
}

if (problems.length) {
	console.error(
		`Marketing social metadata check failed:\n${problems.map((item) => `- ${item}`).join('\n')}`
	);
	process.exit(1);
}

console.log(`Checked social metadata for ${marketingSocialEntries.length} marketing routes.`);
