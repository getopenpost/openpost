<script module lang="ts">
	import type { ThemeIconPackId, ThemeIconRole } from '../contracts.js';
	import {
		getThemeIconPackTracker,
		readThemeIconPackFromElement,
		type ThemeIconPackDocument,
		type ThemeIconPackScopeElement
	} from './pack-scope.js';

	// Icons that point along the reading direction mirror in right-to-left
	// text. style.css mirrors them with :dir(rtl), which follows the nearest
	// dir attribute, so left-to-right regions such as timelines keep them.
	const MIRRORED_ROLES: ReadonlySet<ThemeIconRole> = new Set([
		'arrow-left',
		'arrow-right',
		'chevron-left',
		'chevron-right',
		'logout',
		'redo',
		'reply',
		'send',
		'undo'
	]);

	interface SharedPackBox {
		pack: ThemeIconPackId;
	}

	interface RetainedScopeEntry {
		box: SharedPackBox;
		count: number;
		stop: () => void;
	}

	let rootPack = $state<ThemeIconPackId>('lucide');
	let nonRootThemeEpoch = $state(0);
	let rootCount = 0;
	let stopRoot: (() => void) | null = null;
	let stopNonRoot: (() => void) | null = null;
	const scopedEntries = new Map<ThemeIconPackScopeElement, RetainedScopeEntry>();

	function retainRootPack(doc: ThemeIconPackDocument): () => void {
		rootCount += 1;
		if (rootCount === 1 && doc.documentElement) {
			const tracker = getThemeIconPackTracker(doc);
			rootPack = readThemeIconPackFromElement(doc.documentElement);
			stopRoot = tracker.subscribeScope(doc.documentElement, (next) => {
				rootPack = next;
			});
			stopNonRoot = tracker.subscribeNonRootThemeChange(() => {
				nonRootThemeEpoch += 1;
			});
		}
		let released = false;
		return () => {
			if (released) return;
			released = true;
			rootCount -= 1;
			if (rootCount === 0) {
				stopRoot?.();
				stopRoot = null;
				stopNonRoot?.();
				stopNonRoot = null;
			}
		};
	}

	function retainScopedPack(
		doc: ThemeIconPackDocument,
		scope: ThemeIconPackScopeElement
	): { box: SharedPackBox; release: () => void } {
		let entry = scopedEntries.get(scope);
		if (!entry) {
			const box = $state<SharedPackBox>({ pack: readThemeIconPackFromElement(scope) });
			const tracker = getThemeIconPackTracker(doc);
			const stop = tracker.subscribeScope(scope, (next) => {
				box.pack = next;
			});
			entry = { box, count: 0, stop };
			scopedEntries.set(scope, entry);
		}
		entry.count += 1;
		let released = false;
		return {
			box: entry.box,
			release: () => {
				if (released) return;
				released = true;
				entry.count -= 1;
				if (entry.count === 0) {
					entry.stop();
					scopedEntries.delete(scope);
				}
			}
		};
	}
</script>

<script lang="ts">
	import type { SVGAttributes } from 'svelte/elements';
	import { getLoadedThemeIcon, getThemeIcon, loadThemeIcon } from './registry.js';
	import type { ThemeIconData } from './types.js';

	type Props = Omit<SVGAttributes<SVGSVGElement>, 'role'> & {
		role: ThemeIconRole;
		pack?: ThemeIconPackId;
		label?: string;
	};

	let {
		role,
		pack,
		label,
		class: className,
		width = '1em',
		height = '1em',
		...restProps
	}: Props = $props();

	let element = $state<SVGSVGElement>();
	let scopedBox = $state<SharedPackBox>();
	let asyncIcon = $state<{ pack: ThemeIconPackId; role: ThemeIconRole; data: ThemeIconData }>();

	const activeScopePack = $derived(scopedBox ? scopedBox.pack : rootPack);
	const selectedPack = $derived(pack ?? activeScopePack);
	const syncIcon = $derived(getLoadedThemeIcon(selectedPack, role));
	const icon = $derived(
		syncIcon ??
			(asyncIcon && asyncIcon.pack === selectedPack && asyncIcon.role === role
				? asyncIcon.data
				: getThemeIcon(selectedPack, role))
	);

	$effect(() => {
		if (pack) {
			scopedBox = undefined;
			return;
		}
		// Re-resolve scope when a non-root preview ancestor dispatches openpost:themechange.
		void nonRootThemeEpoch;
		const el = element;
		if (!el) return;
		const doc = el.ownerDocument;
		const ancestor = el.closest('[data-theme-icon-pack]');
		if (!ancestor || ancestor === doc.documentElement) {
			scopedBox = undefined;
			return retainRootPack(doc);
		}
		const retained = retainScopedPack(doc, ancestor);
		scopedBox = retained.box;
		return retained.release;
	});

	$effect(() => {
		if (syncIcon) return;
		const targetPack = selectedPack;
		const targetRole = role;
		let cancelled = false;
		loadThemeIcon(targetPack, targetRole).then(
			(loaded) => {
				if (!cancelled) asyncIcon = { pack: targetPack, role: targetRole, data: loaded };
			},
			() => {
				if (!cancelled) {
					asyncIcon = {
						pack: targetPack,
						role: targetRole,
						data: getThemeIcon('lucide', targetRole)
					};
				}
			}
		);
		return () => {
			cancelled = true;
		};
	});
</script>

<svg
	bind:this={element}
	class={className}
	{width}
	{height}
	viewBox={icon.viewBox}
	fill="currentColor"
	xmlns="http://www.w3.org/2000/svg"
	focusable="false"
	role={label ? 'img' : undefined}
	aria-label={label}
	aria-hidden={label ? undefined : 'true'}
	data-theme-icon={role}
	data-mirror-rtl={MIRRORED_ROLES.has(role) ? '' : undefined}
	data-icon-pack={selectedPack}
	{...restProps}
>
	<!-- Icon bodies are compiled from pinned, local Iconify JSON packages. -->
	<!-- eslint-disable-next-line svelte/no-at-html-tags -->
	{@html icon.body}
</svg>
