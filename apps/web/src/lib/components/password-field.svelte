<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';

	type Props = {
		id: string;
		label: string;
		value?: string;
		autocomplete: 'current-password' | 'new-password';
		placeholder?: string;
		describedby?: string;
		minlength?: number;
		maxlength?: number;
		required?: boolean;
		disabled?: boolean;
	};

	let {
		id,
		label,
		value = $bindable(''),
		autocomplete,
		placeholder,
		describedby,
		minlength,
		maxlength,
		required = false,
		disabled = false
	}: Props = $props();

	let visible = $state(false);
</script>

<div class="space-y-2">
	<Label for={id}>{label}</Label>
	<div class="relative">
		<Input
			type={visible ? 'text' : 'password'}
			{id}
			bind:value
			{required}
			{disabled}
			{autocomplete}
			{placeholder}
			{minlength}
			{maxlength}
			aria-describedby={describedby}
			class="pe-12"
		/>
		<Tip label={visible ? m.auth_password_hide() : m.auth_password_show()}>
			{#snippet trigger(tipProps)}
				<Button
					{...tipProps}
					type="button"
					variant="ghost"
					size="icon-sm"
					class="absolute end-0 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
					aria-label={visible ? m.auth_password_hide() : m.auth_password_show()}
					aria-pressed={visible}
					onclick={() => (visible = !visible)}
					{disabled}
				>
					{#if visible}
						<ThemeIcon role="eye-off" />
					{:else}
						<ThemeIcon role="eye" />
					{/if}
				</Button>
			{/snippet}
		</Tip>
	</div>
</div>
