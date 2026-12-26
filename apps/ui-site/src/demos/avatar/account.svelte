<script lang="ts">
	import * as Avatar from '@openpost/ui/components/avatar';
</script>

<div class="flex items-center gap-3">
	<Avatar.Root>
		<Avatar.Fallback>{Avatar.monogramFor('Little Tram Studio')}</Avatar.Fallback>
		<Avatar.Badge />
	</Avatar.Root>
	<div class="text-sm">
		<p class="font-medium">Little Tram Studio</p>
		<p class="text-muted-foreground">@littletram.example</p>
	</div>
</div>
