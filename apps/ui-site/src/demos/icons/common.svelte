<script lang="ts">
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	const roles = [
		...(['home', 'compose', 'calendar', 'inbox', 'analytics', 'media'] as const),
		...(['add', 'edit', 'copy', 'delete', 'save', 'undo'] as const),
		...(['search', 'filter', 'sort', 'settings', 'link', 'share'] as const),
		...(['image', 'video', 'send', 'time', 'users', 'sparkles'] as const)
	];
</script>

<div class="@container w-full">
	<ul class="grid grid-cols-4 gap-x-2 gap-y-5 @lg:grid-cols-6 @2xl:grid-cols-8">
		{#each roles as role (role)}
			<li class="grid justify-items-center gap-2 text-xs text-muted-foreground">
				<ThemeIcon {role} class="size-5 text-foreground" />
				{role}
			</li>
		{/each}
	</ul>
</div>
