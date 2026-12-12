<script lang="ts">
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
</script>

<!--
	Shared loading placeholder for delete dialogs. The live status exposes the
	loading label to assistive technology instead of silently ignoring it on a
	role-less container.
-->
<div
	class="flex min-h-32 items-center justify-center"
	role="status"
	aria-label={m.common_loading()}
>
	<ProtectedIcon icon="loading" class="size-5 animate-spin motion-reduce:animate-none" />
</div>
