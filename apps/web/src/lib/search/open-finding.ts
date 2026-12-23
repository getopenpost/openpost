import { goto } from '$app/navigation';
import type { Finding } from '@openpost/query-catalog';
import { resolveAppPath } from '#lib/app-path.ts';
import { commandPalette } from '#lib/components/command-palette/palette-store.svelte.ts';
import { findingKey, findingPath } from './findings.ts';
import { recentFindings } from './recent-findings.svelte.ts';
import { showMatch } from './show-match.ts';

/** Opens a result where its words are. */
export async function openFinding(finding: Finding) {
	recentFindings.remember(finding);
	commandPalette.remember(findingKey(finding));
	await goto(resolveAppPath(findingPath(finding)));
	showMatch(finding);
}
