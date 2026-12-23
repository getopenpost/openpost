<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import {
		applyThemeBackground,
		applyThemeBrandColor,
		themeBackground,
		themeBrandColor,
		themeColorIssues,
		type ThemeColorIssue,
		type ThemeManifest,
		type ThemeScheme
	} from '@openpost/ui/themes/index';

	/** Says whether every scheme can be read, and repairs the colours that make it fail. */
	interface Props {
		theme: ThemeManifest;
		disabled?: boolean;
		onApply: (label: string, next: ThemeManifest) => void;
	}

	let { theme, disabled = false, onApply }: Props = $props();

	function issuesOf(manifest: ThemeManifest) {
		return manifest.supportedSchemes.flatMap((scheme) => {
			const colors = manifest.schemes[scheme];
			return colors ? themeColorIssues(colors).map((issue) => ({ scheme, issue })) : [];
		});
	}

	const issues = $derived(issuesOf(theme));

	// Move as little as possible: the brand colour first, then the neutrals around it.
	const repaired = $derived.by(() => {
		if (issues.length === 0) return undefined;
		// SAFETY: the manifest is plain JSON data, so its snapshot has the same shape.
		const current = $state.snapshot(theme) as ThemeManifest;
		const brand = themeBrandColor(current);
		const background = themeBackground(current) ?? 'soft-white';
		return [
			() => applyThemeBrandColor(current, brand),
			() => applyThemeBrandColor(applyThemeBackground(current, background), brand)
		]
			.map((repair) => repair())
			.find((candidate) => issuesOf(candidate).length === 0);
	});

	function message({ scheme: id, issue }: { scheme: ThemeScheme; issue: ThemeColorIssue }) {
		const scheme = id === 'light' ? m.sidebar_appearance_light() : m.common_dark();
		const ratio = issue.ratio?.toFixed(1) ?? '';
		const minimum = issue.minimum?.toFixed(1) ?? '';
		switch (issue.check) {
			case 'text-contrast':
				return m.theme_studio_issue_text({ scheme, ratio, minimum });
			case 'action-contrast':
				return m.theme_studio_issue_button_text({ scheme, ratio, minimum });
			case 'dither-texture':
				return m.theme_studio_issue_texture({ scheme });
			case 'focus':
				return m.theme_studio_issue_focus({ scheme });
			case 'action-states':
				return m.theme_studio_issue_states({ scheme });
			case 'destructive':
				return m.theme_studio_issue_destructive({ scheme });
			case 'status':
				return m.theme_studio_issue_status({ scheme });
			case 'invalid-color':
				return m.theme_studio_issue_invalid({ scheme });
		}
	}
</script>

<div
	class="shrink-0 border-t border-border bg-background px-4 py-3 text-sm max-lg:sticky max-lg:bottom-0"
	role="group"
	aria-label={m.theme_studio_readability()}
>
	{#if issues.length === 0}
		<p class="flex items-center gap-2 text-muted-foreground" data-readability="pass">
			<ThemeIcon role="check" class="size-4 shrink-0 text-success-foreground" />
			{m.theme_studio_readable()}
		</p>
	{:else}
		<div class="flex items-start gap-3" data-readability="fail">
			<ul class="max-h-32 min-w-0 flex-1 space-y-1 overflow-y-auto text-destructive">
				{#each issues as entry, index (index)}
					<li>{message(entry)}</li>
				{/each}
			</ul>
			{#if repaired}
				<Button
					size="sm"
					intent="ordinary"
					class="shrink-0"
					{disabled}
					onclick={() => repaired && onApply(m.theme_studio_fix_colors(), repaired)}
					>{m.theme_studio_fix_colors()}</Button
				>
			{/if}
		</div>
	{/if}
</div>
