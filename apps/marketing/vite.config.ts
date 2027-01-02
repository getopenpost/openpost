import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import adapter from '@sveltejs/adapter-static';
import { pdfPreviewAssets } from '../../packages/social-preview/pdf-assets.ts';
import { cssTarget } from '../../packages/ui/css-target.ts';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { parse as parseSvelte } from 'svelte/compiler';
import ts from 'typescript';
import { defineConfig, type Plugin } from 'vite';
import { postHogSourceMaps } from '../../scripts/posthog-source-maps.ts';

// FMT-03 (#393): marketing ships no messages and bundles no paraglide runtime,
// so it must not own a generator for apps/web/src/lib/paraglide. Web's
// `generate:i18n` is the single writer; marketing only reads web's lib
// components through its #lib/* subpath import. A clean checkout has no
// translations, so a page that reaches them would build only where the app
// happened to generate them. This refuses it everywhere.
function refuseTranslations(): Plugin {
	return {
		name: 'openpost-refuse-translations',
		apply: 'build',
		enforce: 'pre',
		resolveId: {
			filter: { id: /(?:^|\/)paraglide\// },
			handler(source, importer) {
				this.error(
					`The public site has no translations, but ${importer} imports ${source}. Import a module that needs none.`
				);
			}
		}
	};
}

const sourceMaps = postHogSourceMaps('marketing');
const logoGlobSpecifier = '../../../../../../node_modules/@lucide/svelte/dist/icons/*.svelte';

let cachedLucideState: { iconSubpaths: Map<string, string>; ssrLogoIconMap: string } | undefined;

function getLucideState() {
	if (cachedLucideState) return cachedLucideState;
	const require = createRequire(import.meta.url);
	const lucideDist = path.dirname(require.resolve('@lucide/svelte'));
	const iconSubpaths = new Map<string, string>();
	for (const relativeFile of [
		'icons/index.js',
		'aliases/aliases.js',
		'aliases/prefixed.js',
		'aliases/suffixed.js'
	]) {
		const source = readFileSync(path.join(lucideDist, relativeFile), 'utf8');
		for (const match of source.matchAll(
			/\bdefault\s+as\s+([A-Za-z0-9_$]+)\s*\}\s*from\s*['"](?:\.\/|\.\.\/icons\/)([a-z0-9-]+)\.(?:svelte|js)['"]/gu
		)) {
			iconSubpaths.set(match[1], `@lucide/svelte/icons/${match[2]}`);
		}
	}
	const keys = readdirSync(path.join(lucideDist, 'icons'))
		.filter((name) => /^[a-z0-9-]+\.svelte$/u.test(name))
		.sort()
		.map((name) => `../../../../../../node_modules/@lucide/svelte/dist/icons/${name}`);
	const serializedKeys = JSON.stringify(keys).replaceAll('<', '\\u003c');
	const ssrLogoIconMap = `(() => { const pending = new Promise(() => {}); const load = () => pending; return Object.fromEntries(${serializedKeys}.map((k) => [k, load])); })()`;
	cachedLucideState = { iconSubpaths, ssrLogoIconMap };
	return cachedLucideState;
}

function isLogoIconGlobCall(node: ts.Node): node is ts.CallExpression {
	if (!ts.isCallExpression(node) || node.arguments.length !== 1) return false;
	const [argument] = node.arguments;
	if (!ts.isStringLiteralLike(argument) || argument.text !== logoGlobSpecifier) return false;
	if (!ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== 'glob') {
		return false;
	}
	const target = node.expression.expression;
	return (
		ts.isMetaProperty(target) &&
		target.keywordToken === ts.SyntaxKind.ImportKeyword &&
		target.name.text === 'meta'
	);
}

function rewriteScriptSlice(
	slice: string,
	baseOffset: number,
	fileName: string,
	{
		isSsrLogoIcons,
		iconSubpaths,
		ssrLogoIconMap
	}: {
		isSsrLogoIcons: boolean;
		iconSubpaths: Map<string, string>;
		ssrLogoIconMap: string;
	}
): Array<{ start: number; end: number; replacement: string }> {
	const scriptKind =
		fileName.endsWith('.ts') || fileName.endsWith('.mts') || fileName.endsWith('.cts')
			? ts.ScriptKind.TS
			: fileName.endsWith('.svelte')
				? ts.ScriptKind.TS
				: ts.ScriptKind.JS;
	const sourceFile = ts.createSourceFile(
		fileName,
		slice,
		ts.ScriptTarget.Latest,
		false,
		scriptKind
	);
	const edits: Array<{ start: number; end: number; replacement: string }> = [];

	if (isSsrLogoIcons) {
		const visit = (node: ts.Node) => {
			if (isLogoIconGlobCall(node)) {
				edits.push({
					start: baseOffset + node.getStart(sourceFile),
					end: baseOffset + node.getEnd(),
					replacement: ssrLogoIconMap
				});
				return;
			}
			ts.forEachChild(node, visit);
		};
		visit(sourceFile);
	}

	for (const statement of sourceFile.statements) {
		if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
			continue;
		}
		const specifier = statement.moduleSpecifier.text;
		if (specifier !== '@lucide/svelte' && specifier !== '@lucide/svelte/icons') continue;
		const clause = statement.importClause;
		if (!clause || clause.isTypeOnly || clause.name) continue;
		if (!clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue;

		const direct: string[] = [];
		const remaining: string[] = [];
		for (const element of clause.namedBindings.elements) {
			if (element.isTypeOnly) {
				const original = element.propertyName
					? `${element.propertyName.text} as ${element.name.text}`
					: element.name.text;
				remaining.push(`type ${original}`);
				continue;
			}
			const importedName = (element.propertyName ?? element.name).text;
			const subpath = iconSubpaths.get(importedName);
			if (subpath) {
				direct.push(`import ${element.name.text} from ${JSON.stringify(subpath)};`);
			} else {
				remaining.push(
					element.propertyName
						? `${element.propertyName.text} as ${element.name.text}`
						: element.name.text
				);
			}
		}
		if (direct.length === 0) continue;
		if (remaining.length > 0) {
			direct.push(`import { ${remaining.join(', ')} } from ${JSON.stringify(specifier)};`);
		}
		edits.push({
			start: baseOffset + statement.getStart(sourceFile),
			end: baseOffset + statement.getEnd(),
			replacement: direct.join(' ')
		});
	}

	return edits;
}

export function rewriteLucideSource(
	code: string,
	id: string,
	{ isSsr = false }: { isSsr?: boolean } = {}
): string | null {
	if (!code.includes('@lucide/svelte') || /[?&](?:raw|url|inline)(?:&|$)/u.test(id)) return null;
	const cleanId = id.split('?', 1)[0].replaceAll('\\', '/');
	const ranges: Array<{ start: number; end: number }> = [];

	if (cleanId.endsWith('.svelte')) {
		const ast = parseSvelte(code, { modern: true });
		for (const block of [ast.module, ast.instance]) {
			if (!block) continue;
			const afterAttributes = block.attributes.reduce(
				(maxEnd, attribute) => Math.max(maxEnd, attribute.end),
				block.start
			);
			const openTagEnd = code.indexOf('>', afterAttributes);
			const closeTagStart = code.slice(block.start, block.end).search(/<\/script\s*>$/iu);
			if (openTagEnd !== -1 && closeTagStart !== -1) {
				const contentStart = openTagEnd + 1;
				const contentEnd = block.start + closeTagStart;
				if (contentStart < contentEnd) ranges.push({ start: contentStart, end: contentEnd });
			}
		}
	} else if (/\.(?:[cm]?[jt]s)$/u.test(cleanId)) {
		ranges.push({ start: 0, end: code.length });
	} else {
		return null;
	}

	if (ranges.length === 0) return null;
	const { iconSubpaths, ssrLogoIconMap } = getLucideState();
	const isSsrLogoIcons = isSsr && cleanId.endsWith('/logo-icons.ts');
	const edits = ranges.flatMap(({ start, end }) =>
		rewriteScriptSlice(code.slice(start, end), start, cleanId, {
			isSsrLogoIcons,
			iconSubpaths,
			ssrLogoIconMap
		})
	);
	if (edits.length === 0) return null;

	edits.sort((left, right) => right.start - left.start);
	let rewritten = code;
	for (const { start, end, replacement } of edits) {
		// Replacements are one line; keep the newlines they remove so later lines do not move.
		const newlines = code.slice(start, end).replace(/[^\n]/gu, '');
		rewritten = `${rewritten.slice(0, start)}${replacement}${newlines}${rewritten.slice(end)}`;
	}
	return rewritten;
}

// Rewrites `@lucide/svelte` barrel imports to exact icon subpaths (avoiding
// ~1,760 JS barrel/alias modules in both SSR and client builds) and stubs the
// LogoMaker SSR-only icon glob whose pending `{#await}` tiles never resolve
// during static prerendering. Rolldown's native `filter` keeps this hook off
// unrelated modules (including worker bundles), and the client bundle still
// compiles every lazy icon unchanged.
function lucideBuildOptimizations(): Plugin {
	return {
		name: 'openpost-lucide-build-optimizations',
		apply: 'build',
		enforce: 'pre',
		transform: {
			filter: {
				id: { exclude: /node_modules/ },
				code: /@lucide\/svelte/
			},
			handler(code, id) {
				const rewritten = rewriteLucideSource(code, id, {
					isSsr: this.environment?.name === 'ssr'
				});
				// `map: null` maps every position to itself. That holds because the rewrite
				// keeps each line in place and changes only the import statements on it.
				return rewritten ? { code: rewritten, map: null } : null;
			}
		}
	};
}

export default defineConfig(({ isSsrBuild }) => ({
	plugins: [
		refuseTranslations(),
		lucideBuildOptimizations(),
		pdfPreviewAssets(),
		tailwindcss(),
		sveltekit({
			dynamicCompileOptions: ({ filename }) =>
				filename.includes('node_modules') ? undefined : { runes: true },
			inlineStyleThreshold: Number.MAX_SAFE_INTEGER,
			adapter: adapter({ pages: 'dist', assets: 'dist', strict: true })
		}),
		...sourceMaps.plugins
	],
	define: {
		'import.meta.env.VITE_OPENPOST_REVISION': JSON.stringify(
			process.env.VITE_OPENPOST_REVISION || process.env.CF_PAGES_COMMIT_SHA || ''
		)
	},
	build: {
		cssTarget,
		sourcemap: sourceMaps.enabled && !isSsrBuild ? 'hidden' : false
	},
	ssr: {
		noExternal: ['bits-ui', '@openpost/platform-text']
	}
}));
