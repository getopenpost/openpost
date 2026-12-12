<script lang="ts">
	import { Badge } from '@openpost/ui/components/badge';
	import { m } from '#lib/paraglide/messages.js';

	let { isAdmin }: { isAdmin: boolean } = $props();
</script>

<Badge tone={isAdmin ? 'info' : 'neutral'}>
	{isAdmin ? m.settings_instance_user_admin() : m.settings_instance_user_member()}
</Badge>
