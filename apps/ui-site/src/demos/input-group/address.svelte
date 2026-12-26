<script lang="ts">
	import * as InputGroup from '@openpost/ui/components/input-group';
	import { Label } from '@openpost/ui/components/label';
</script>

<div class="grid w-full max-w-xs gap-2">
	<Label for="link-ending">Short link</Label>
	<InputGroup.Root dir="ltr">
		<InputGroup.Addon><InputGroup.Text>tram.example/</InputGroup.Text></InputGroup.Addon>
		<InputGroup.Input id="link-ending" value="print-sale" class="ps-0!" />
	</InputGroup.Root>
</div>
