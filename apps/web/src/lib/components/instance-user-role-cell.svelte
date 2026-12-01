<script lang="ts">
	import { Badge } from '#lib/components/ui/badge/index.ts';
	import { m } from '#lib/paraglide/messages.js';

	let { isAdmin }: { isAdmin: boolean } = $props();
</script>

<Badge tone={isAdmin ? 'info' : 'neutral'}>
	{isAdmin ? m.settings_instance_user_admin() : m.settings_instance_user_member()}
</Badge>
