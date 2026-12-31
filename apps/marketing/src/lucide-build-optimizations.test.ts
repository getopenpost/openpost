import ts from 'typescript';
import { expect, test } from 'vitest';
import { rewriteLucideSource } from '../vite.config.ts';

function parseErrors(source: string): string[] {
	const result = ts.transpileModule(source, {
		reportDiagnostics: true,
		compilerOptions: {
			target: ts.ScriptTarget.ESNext,
			module: ts.ModuleKind.ESNext
		}
	});
	return (result.diagnostics ?? []).map((diagnostic) =>
		ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
	);
}

test('rewrites multiline barrel imports with inline comments, aliases, types, and non-icon exports cleanly', () => {
	const source = [
		"import type { IconProps } from '@lucide/svelte';",
		'import {',
		'\t// Primary directional icon',
		'\tArrowRight, // trailing comment',
		'\t/* aliased icon */',
		'\tCheck as CheckMark,',
		'\ttype Icon as IconType,',
		'\tIcon,',
		'\tdefaultAttributes',
		"} from '@lucide/svelte';",
		'const doc = "import { Mail } from \'@lucide/svelte\';";',
		'const snippet = `import { Search } from "@lucide/svelte";`;',
		'export { ArrowRight, CheckMark, Icon, defaultAttributes, doc, snippet };',
		'export type { IconProps, IconType };'
	].join('\n');

	const rewritten = rewriteLucideSource(source, '/repo/apps/marketing/src/example.ts');
	expect(rewritten).not.toBeNull();
	expect(parseErrors(rewritten!)).toEqual([]);
	expect(rewritten).toContain("import type { IconProps } from '@lucide/svelte';");
	expect(rewritten).toContain('import ArrowRight from "@lucide/svelte/icons/arrow-right";');
	expect(rewritten).toContain('import CheckMark from "@lucide/svelte/icons/check";');
	expect(rewritten).toContain(
		'import { type Icon as IconType, Icon, defaultAttributes } from "@lucide/svelte";'
	);
	expect(rewritten).toContain('const doc = "import { Mail } from \'@lucide/svelte\';";');
	expect(rewritten).toContain('const snippet = `import { Search } from "@lucide/svelte";`;');
});

test('rewrites only script blocks in Svelte files and leaves template markup untouched', () => {
	const svelte = `<script module lang="ts">
	import { Mail } from '@lucide/svelte';
	export const mailIcon = Mail;
</script>
<script lang="ts">
	import {
		// keep valid JS even with comments
		ArrowRight,
		CircleHelp as HelpIcon
	} from '@lucide/svelte';
</script>
<pre><code>import { ArrowRight } from '@lucide/svelte';</code></pre>
<p>{ArrowRight}{HelpIcon}</p>`;

	const rewritten = rewriteLucideSource(svelte, '/repo/apps/marketing/src/routes/Demo.svelte');
	expect(rewritten).not.toBeNull();
	expect(rewritten).toContain('import Mail from "@lucide/svelte/icons/mail";');
	expect(rewritten).toContain('import ArrowRight from "@lucide/svelte/icons/arrow-right";');
	expect(rewritten).toContain('import HelpIcon from "@lucide/svelte/icons/circle-help";');
	expect(rewritten).toContain(
		"<pre><code>import { ArrowRight } from '@lucide/svelte';</code></pre>"
	);

	const markupOnly = "<pre><code>import { ArrowRight } from '@lucide/svelte';</code></pre>";
	expect(rewriteLucideSource(markupOnly, '/repo/apps/marketing/src/routes/CodeSample.svelte')).toBe(
		null
	);
});

test('stubs the LogoMaker icon glob only in SSR builds', () => {
	const logoIcons = `import type Rocket from '@lucide/svelte/icons/rocket';
const modules = import.meta.glob< { default: typeof Rocket } >(
	'../../../../../../node_modules/@lucide/svelte/dist/icons/*.svelte'
);
export { modules };`;

	expect(
		rewriteLucideSource(
			logoIcons,
			'/repo/apps/marketing/src/routes/_components/tools/logo-icons.ts',
			{
				isSsr: false
			}
		)
	).toBe(null);

	const ssrRewritten = rewriteLucideSource(
		logoIcons,
		'/repo/apps/marketing/src/routes/_components/tools/logo-icons.ts',
		{ isSsr: true }
	);
	expect(ssrRewritten).not.toBeNull();
	expect(parseErrors(ssrRewritten!)).toEqual([]);
	expect(ssrRewritten).not.toContain('import.meta.glob');
	expect(ssrRewritten).toContain('rocket.svelte');
});

test('keeps every other line at its original position so build source maps stay accurate', () => {
	const component = `<script lang="ts">
	import { ArrowRight, Check, CircleHelp } from '@lucide/svelte';
	const afterSingleLine = 1;
	import {
		// a comment inside the import
		Mail,
		Search as SearchIcon,
		defaultAttributes
	} from '@lucide/svelte';
	const afterMultiline = 2;
</script>
<ArrowRight /><Check /><CircleHelp /><Mail /><SearchIcon />`;
	const logoIcons = `const modules = import.meta.glob(
	'../../../../../../node_modules/@lucide/svelte/dist/icons/*.svelte'
);
export { modules };`;

	for (const { source, file, importLines } of [
		{ source: component, file: 'routes/Demo.svelte', importLines: [2, 4, 5, 6, 7, 8, 9] },
		{ source: logoIcons, file: 'routes/logo-icons.ts', importLines: [1, 2, 3] }
	]) {
		const rewritten = rewriteLucideSource(source, `/repo/apps/marketing/src/${file}`, {
			isSsr: true
		});
		expect(rewritten).not.toBeNull();
		const before = source.split('\n');
		const after = rewritten!.split('\n');
		expect(after).toHaveLength(before.length);
		const changedLines = before.flatMap((line, index) =>
			line === after[index] ? [] : [index + 1]
		);
		expect(changedLines).toEqual(importLines);
	}
});
