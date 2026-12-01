<script lang="ts">
	// The one onboarding question: what opens first. Owners answer it while
	// creating a workspace; invitees answer it after joining one.
	import * as RadioGroup from '#lib/components/ui/radio-group/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { sidebarPreferences } from '#lib/stores/sidebar-preferences.svelte.ts';

	let value = $state('');

	function choose(next: string) {
		value = next;
		// Writing-first also shows Drafts in the sidebar; the overview choice keeps the defaults.
		if (next === 'compose') sidebarPreferences.applyWritingFirstDefaults();
	}

	const options = $derived([
		{
			value: 'compose',
			label: m.onboarding_work_style_write(),
			hint: m.onboarding_work_style_write_hint()
		},
		{
			value: 'home',
			label: m.onboarding_work_style_business(),
			hint: m.onboarding_work_style_business_hint()
		}
	]);
</script>

<fieldset class="space-y-2">
	<legend class="text-sm font-medium">{m.onboarding_work_style_heading()}</legend>
	<RadioGroup.Root name="work_style" class="grid gap-2" onValueChange={choose}>
		{#each options as option (option.value)}
			<label
				class={[
					'flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 has-focus-visible:ring-2 has-focus-visible:ring-ring',
					value === option.value ? 'border-primary bg-primary/5' : 'border-border'
				]}
			>
				<RadioGroup.Item value={option.value} aria-label={option.label} />
				<span class="min-w-0 flex-1">
					<span class="block font-medium">{option.label}</span>
					<span class="block text-xs leading-5 text-muted-foreground">{option.hint}</span>
				</span>
			</label>
		{/each}
	</RadioGroup.Root>
</fieldset>
