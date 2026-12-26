<script lang="ts">
	import SocialAccountAvatar from '@openpost/web/lib/components/social-account-avatar.svelte';

	const sizes = ['sm', 'default', 'lg'] as const;
	const name = 'Little Tram Studio';
</script>

{#each sizes as size (size)}
	<SocialAccountAvatar {name} platform="instagram" avatarUrl="/samples/logo.svg" {size} />
{/each}
{#each sizes as size (size)}
	<SocialAccountAvatar {name} platform="bluesky" {size} />
{/each}
