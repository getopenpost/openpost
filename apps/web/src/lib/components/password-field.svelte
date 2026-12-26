<script lang="ts">
	import type { HTMLInputAttributes } from 'svelte/elements';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	type Props = {
		id: string;
		label?: string;
		invalid?: boolean;
		value?: string;
		autocomplete: HTMLInputAttributes['autocomplete'];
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
		invalid,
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
	{#if label}<Label for={id}>{label}</Label>{/if}
	<div class="relative">
		<Input
			type={visible ? 'text' : 'password'}
			data-feedback-redact
			{id}
			bind:value
			{required}
			{disabled}
			{autocomplete}
			{placeholder}
			{minlength}
			{maxlength}
			aria-describedby={describedby}
			aria-invalid={invalid}
			autocapitalize="none"
			autocorrect="off"
			spellcheck="false"
			class="pe-12"
		/>
		<Button
			type="button"
			variant="ghost"
			size="icon-sm"
			class="absolute end-0 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground [@media(pointer:coarse)]:size-11"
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
