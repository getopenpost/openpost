import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const WEB_SRC = path.resolve(import.meta.dirname, '../../..');
const EDITOR_PAGE = path.join(WEB_SRC, 'routes/video-editor/[id]/+page.svelte');

const FORBIDDEN_PACKAGES = new Set(['mediabunny', '@lottiefiles/dotlottie-web']);
const FORBIDDEN_FILES = [
	path.join(WEB_SRC, 'lib/video-editor/media/render-export.ts'),
	path.join(WEB_SRC, 'lib/video-editor/media/aac-lc-encoder.ts'),
	path.join(WEB_SRC, 'lib/video-editor/lottie/frame-provider.ts'),
	path.join(WEB_SRC, 'lib/video-editor/audio/mix-check.ts'),
	path.join(WEB_SRC, 'lib/video-editor/audio/beat-detection/cuts-to-beats.ts'),
	path.join(WEB_SRC, 'lib/video-editor/media/good-moments.ts'),
	path.join(WEB_SRC, 'lib/video-editor/media/media-quick-probe.ts'),
	path.join(WEB_SRC, 'lib/video-editor/timeline/check-measurements.ts')
];

function extractStaticValueImports(source: string, isSvelte: boolean): string[] {
	let code = source;
	if (isSvelte) {
		const scripts: string[] = [];
		for (const match of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
			scripts.push(match[1] ?? '');
		}
		code = scripts.join('\n');
	}
	// Strip block comments and line comments to avoid matching commented-out imports
	const stripped = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
	const specifiers: string[] = [];
	// Linear-time match: import/export clause cannot contain ';' or quotes
	const importExportRe =
		/(?:^|\n)[ \t]*(?:import|export)[ \t]+(?!type\b|function\b|async\b|const\b|let\b|var\b|class\b|interface\b|enum\b|default\b)([^;'"`]+?)[ \t]+from[ \t]+['"]([^'"]+)['"]/g;
	for (const match of stripped.matchAll(importExportRe)) {
		const clause = match[1]?.trim() ?? '';
		const specifier = match[2];
		if (!specifier) continue;
		// Skip imports where every named specifier is `type ...`
		if (clause.startsWith('{') && clause.endsWith('}')) {
			const inner = clause.slice(1, -1).trim();
			const names = inner
				.split(',')
				.map((part) => part.trim())
				.filter(Boolean);
			if (names.length > 0 && names.every((name) => /^type\s+/.test(name))) {
				continue;
			}
		}
		specifiers.push(specifier);
	}
	// Side-effect imports: `import '...'`
	const sideEffectRe = /(?:^|\n)[ \t]*import[ \t]+['"]([^'"]+)['"]/g;
	for (const match of stripped.matchAll(sideEffectRe)) {
		const specifier = match[1];
		if (specifier) specifiers.push(specifier);
	}
	return specifiers;
}

function resolveLocalImport(fromFile: string, specifier: string): string | null {
	let candidateBase: string;
	if (specifier.startsWith('#lib/')) {
		candidateBase = path.join(WEB_SRC, 'lib', specifier.slice('#lib/'.length));
	} else if (specifier.startsWith('$lib/')) {
		candidateBase = path.join(WEB_SRC, 'lib', specifier.slice('$lib/'.length));
	} else if (specifier.startsWith('.')) {
		candidateBase = path.resolve(path.dirname(fromFile), specifier);
	} else {
		return null;
	}
	// Ignore query strings like ?worker or ?url
	const cleanBase = candidateBase.split('?')[0]!;
	if (candidateBase.includes('?worker') || candidateBase.includes('?url')) {
		return null;
	}
	if (cleanBase.includes(`${path.sep}lib${path.sep}paraglide`)) {
		return null;
	}
	const candidates = [
		cleanBase,
		`${cleanBase}.ts`,
		`${cleanBase}.svelte.ts`,
		`${cleanBase}.js`,
		`${cleanBase}.svelte`,
		path.join(cleanBase, 'index.ts'),
		path.join(cleanBase, 'index.js')
	];
	for (const candidate of candidates) {
		if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
	}
	return null;
}

describe('video editor startup import graph', () => {
	it('does not statically pull export, mediabunny, AAC encoder, or dotLottie into the editor route', () => {
		const visited = new Set<string>();
		const parent = new Map<string, string>();
		const queue: string[] = [EDITOR_PAGE];
		const violations: string[] = [];

		function tracePath(node: string): string {
			const chain: string[] = [path.relative(WEB_SRC, node)];
			let current = parent.get(node);
			while (current) {
				chain.push(path.relative(WEB_SRC, current));
				current = parent.get(current);
			}
			return chain.reverse().join(' -> ');
		}

		while (queue.length > 0) {
			const current = queue.shift()!;
			if (visited.has(current)) continue;
			visited.add(current);

			const content = readFileSync(current, 'utf8');
			for (const specifier of extractStaticValueImports(content, current.endsWith('.svelte'))) {
				const cleanSpec = specifier.split('?')[0]!;
				if (FORBIDDEN_PACKAGES.has(cleanSpec)) {
					violations.push(`${tracePath(current)} -> ${cleanSpec}`);
					continue;
				}
				const resolved = resolveLocalImport(current, specifier);
				if (!resolved) continue;
				if (FORBIDDEN_FILES.includes(resolved)) {
					violations.push(`${tracePath(current)} -> ${path.relative(WEB_SRC, resolved)}`);
					continue;
				}
				if (!visited.has(resolved) && !parent.has(resolved)) {
					parent.set(resolved, current);
					queue.push(resolved);
				}
			}
		}

		expect(violations).toEqual([]);
	}, 30_000);

	it('does not statically pull dotLottie into render-export', () => {
		const renderExport = path.join(WEB_SRC, 'lib/video-editor/media/render-export.ts');
		const content = readFileSync(renderExport, 'utf8');
		const imports = extractStaticValueImports(content, false);
		expect(imports.some((s) => s.includes('frame-provider') || s.includes('dotlottie'))).toBe(
			false
		);
	});
});
