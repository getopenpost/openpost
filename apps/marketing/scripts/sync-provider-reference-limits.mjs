// Syncs the generated provider limit tables in docs/reference/providers/*.md
// from the capability owners: @openpost/platform-text for text limits and
// apps/server/internal/providerlimits for the X account video caps. This
// follows the scripts/sync-docs-openapi.mjs pattern used for media-limits.mdx:
// generated regions sit between provider-limits markers, and --check fails
// when a region is stale. Public palette, layout and copy voice are unchanged;
// only where the numbers come from changes.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPlatform } from '../src/routes/_marketing.ts';
import {
	PLATFORM_LIMITS,
	X_PREMIUM_CHAR_LIMIT
} from '../../../packages/platform-text/src/index.ts';

const check = process.argv.includes('--check');
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptDir, '../../..');

const formatCount = (value) => value.toLocaleString('en-US');
const formatDate = (iso) =>
	new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', {
		day: 'numeric',
		month: 'long',
		year: 'numeric',
		timeZone: 'UTC'
	});

async function providerSource(file) {
	return readFile(path.join(root, 'apps/server/internal/providerlimits', file), 'utf8');
}

function verifiedDate(source, reference) {
	const line = source.split('\n').find((line) => line.includes(`against ${reference}`));
	const match = /Verified (\d{4}-\d{2}-\d{2})/.exec(line ?? '');
	if (!match) throw new Error(`verified date is missing for ${reference}`);
	return formatDate(match[1]);
}

function goLimit(source, name, unit = 1) {
	const match = new RegExp(
		`^\\s*(?:const\\s+)?${name}\\s*=\\s*([\\d_]+(?:\\s*\\*\\s*[\\d_]+)*)\\s*$`,
		'm'
	).exec(source);
	if (!match) throw new Error(`${name} declaration is missing in providerlimits`);
	return (
		match[1]
			.replaceAll('_', '')
			.split('*')
			.reduce((value, factor) => value * Number(factor), 1) / unit
	);
}

const [xSource, instagramSource, xDocSource, instagramDocSource] = await Promise.all([
	providerSource('x.go'),
	providerSource('instagram.go'),
	readFile(path.join(root, 'docs/reference/providers/x.md'), 'utf8'),
	readFile(path.join(root, 'docs/reference/providers/instagram.md'), 'utf8')
]);
const standardGib = goLimit(xSource, 'XPostVideoMaxBytes', 1024 ** 3);
const standardMinutes = goLimit(xSource, 'XPostVideoMaxDurationSeconds', 60);
const premiumGib = goLimit(xSource, 'XPremiumPostVideoMaxBytes', 1024 ** 3);
const premiumMinutes = goLimit(xSource, 'XPremiumPostVideoMaxDurationSeconds', 60);
const instagramAltText = goLimit(instagramSource, 'InstagramAltTextMaxCharacters');

if (check) {
	const video = getPlatform('x')?.limits.find((limit) => limit.startsWith('Video:'));
	for (const claim of [
		`${standardMinutes} minutes and ${standardGib} GiB standard`,
		`${premiumMinutes} minutes and ${premiumGib} GiB subscribed`
	]) {
		if (!video?.includes(` ${claim}`))
			throw new Error(`X marketing video limits must state ${claim}`);
	}
}

const standardText = PLATFORM_LIMITS.x.charLimit;
const premiumText = X_PREMIUM_CHAR_LIMIT;
const instagramCaption = PLATFORM_LIMITS.instagram.charLimit;

const blocks = [
	{
		file: 'docs/reference/providers/x.md',
		source: xDocSource,
		block: [
			'| Connected X account | Text limit | Video duration | Video size |',
			'| --- | ---: | ---: | ---: |',
			`| Standard, unknown, or stale tier | ${formatCount(standardText)} weighted characters | ${formatCount(standardMinutes)} minutes | ${standardGib} GiB |`,
			`| Basic, Premium, or Premium+ | ${formatCount(premiumText)} weighted characters | ${formatCount(premiumMinutes)} minutes | ${premiumGib} GiB |`,
			'',
			`Text limits come from the capability catalogue for the standard and subscribed X tiers; video caps come from the provider limits. Provider documentation verified ${verifiedDate(xSource, "X's media documentation")}; see the links below.`
		].join('\n')
	},
	{
		file: 'docs/reference/providers/instagram.md',
		source: instagramDocSource,
		block: [
			'| Format | Caption limit |',
			'| --- | ---: |',
			`| Feed, carousel, Reel | ${formatCount(instagramCaption)} characters |`,
			'| Story | No caption |',
			'',
			`Caption limits come from the capability catalogue. Meta documents publishing in the [Content Publishing guide](https://developers.facebook.com/documentation/instagram-platform/content-publishing) (verified there ${verifiedDate(instagramSource, "Meta's Content Publishing guide")}). Alt text on image posts is limited to ${formatCount(instagramAltText)} characters, per Meta's [IG User Media reference](https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media) (verified ${verifiedDate(instagramSource, "Meta's IG User Media")}).`
		].join('\n')
	}
];

const stale = [];
// The repository format gate owns the final table layout, so the generator
// formats its own output. Otherwise the committed file and the generated
// expectation disagree on cell padding and the check reports a false stale.
async function formatFile(file, source) {
	const proc = Bun.spawn(['bun', 'fmt', '--no-script', `--stdin-filepath=${file}`], {
		cwd: root,
		stdin: Buffer.from(source, 'utf8'),
		stdout: 'pipe',
		stderr: 'pipe'
	});
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited
	]);
	if (exitCode !== 0) throw new Error(`Failed to format ${file}: ${stderr}`);
	return stdout;
}

const pattern = /(<!-- provider-limits:start -->)[\s\S]*?(<!-- provider-limits:end -->)/;
const formattedBlocks = await Promise.all(
	blocks.map(async ({ file, source, block }) => {
		if (!pattern.test(source)) {
			throw new Error(`${file} has no provider-limits markers`);
		}
		const next = await formatFile(file, source.replace(pattern, `$1\n${block}\n$2`));
		return { file, source, next };
	})
);

for (const { file, source, next } of formattedBlocks) {
	if (next === source) continue;
	if (check) {
		stale.push(file);
		continue;
	}
	await writeFile(path.join(root, file), next);
	console.log(`Updated provider limits -> ${file}`);
}

if (stale.length > 0) {
	console.error(
		`Provider reference limit tables are stale:\n${stale.map((file) => `- ${file}`).join('\n')}\nRun bun apps/marketing/scripts/sync-provider-reference-limits.mjs`
	);
	process.exit(1);
}
console.log('Provider reference limit tables are current.');
