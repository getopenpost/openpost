import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const marketingSrc = dirname(fileURLToPath(import.meta.url));
const webLib = resolve(marketingSrc, '../../web/src/lib');
const stylesheet = join(marketingSrc, 'routes/layout.css');
const suffixes = ['', '.ts', '.js', '.svelte', '.svelte.ts', '/index.ts', '/index.js'];

function sourceFiles(directory: string): string[] {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) return sourceFiles(path);
		return /\.(svelte|ts|js)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
	});
}

function resolveImport(from: string, specifier: string): string | undefined {
	let base: string;
	if (specifier.startsWith('#lib/')) base = join(webLib, specifier.slice('#lib/'.length));
	else if (specifier.startsWith('@openpost/web/lib/'))
		base = join(webLib, specifier.slice('@openpost/web/lib/'.length));
	else if (specifier.startsWith('.')) base = resolve(dirname(from), specifier);
	else return undefined;
	const candidates = suffixes.map((suffix) => base + suffix);
	if (base.endsWith('.js')) candidates.push(`${base.slice(0, -3)}.ts`);
	return candidates.find((path) => existsSync(path) && statSync(path).isFile());
}

/** Web components that marketing compiles, followed through every import. */
function reachedWebComponents(): string[] {
	const queue = sourceFiles(marketingSrc);
	const seen = new Set<string>();
	const reached = new Set<string>();
	while (queue.length > 0) {
		const file = queue.pop()!;
		if (seen.has(file)) continue;
		seen.add(file);
		const source = readFileSync(file, 'utf8');
		for (const match of source.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)) {
			const target = resolveImport(file, match[1]);
			if (!target) continue;
			if (target.startsWith(join(webLib, 'components')) && target.endsWith('.svelte'))
				reached.add(target);
			queue.push(target);
		}
	}
	return [...reached].sort();
}

test('layout.css scans every web component that marketing compiles', () => {
	const scanned = [...readFileSync(stylesheet, 'utf8').matchAll(/@source\s+'([^']+)'/g)].map(
		(match) => resolve(dirname(stylesheet), match[1])
	);
	const reached = reachedWebComponents();
	expect(reached.length).toBeGreaterThan(0);
	const missing = reached.filter(
		(component) =>
			!scanned.some((source) => component === source || component.startsWith(`${source}/`))
	);
	expect(missing.map((component) => relative(webLib, component))).toEqual([]);
});
