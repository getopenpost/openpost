<script lang="ts">
	import SocialAccountIdentity from '@openpost/web/lib/components/social-account-identity.svelte';

	const picture = '/samples/logo.svg';
</script>

<div class="grid w-full max-w-xs gap-4">
	<SocialAccountIdentity name="littletram" platform="instagram" avatarUrl={picture} />
	<SocialAccountIdentity
		name="Little Tram Studio"
		platform="linkedin"
		avatarUrl={picture}
		detail="Connect again"
	/>
	<SocialAccountIdentity name="Little Tram Studio" platform="youtube" avatarUrl={picture} />
</div>
