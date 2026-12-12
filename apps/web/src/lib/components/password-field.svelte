<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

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
		<Button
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
	</div>
</div>
