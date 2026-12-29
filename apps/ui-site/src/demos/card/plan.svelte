<script lang="ts">
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import * as Card from '@openpost/ui/components/card';
</script>

<Card.Root class="@container w-full max-w-xs">
	<Card.Header class="@max-[15rem]:flex @max-[15rem]:flex-col">
		<Card.Title>Autumn sale</Card.Title>
		<Card.Description>5 posts, 13 to 24 October</Card.Description>
		<Card.Action><Badge tone="success">Running</Badge></Card.Action>
	</Card.Header>
	<Card.Content>
		<p class="text-2xl font-semibold tabular-nums">12,840</p>
		<p class="text-muted-foreground">views so far</p>
	</Card.Content>
	<Card.Footer><Button variant="outline" size="sm" multiline>Open campaign</Button></Card.Footer>
</Card.Root>
