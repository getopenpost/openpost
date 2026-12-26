<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import CalendarClock from '@lucide/svelte/icons/calendar-clock';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import Ellipsis from '@lucide/svelte/icons/ellipsis';
	import ImagePlus from '@lucide/svelte/icons/image-plus';
</script>

<Button><CalendarClock data-icon="inline-start" />Schedule</Button>
<Button variant="outline">Add account<ChevronDown data-icon="inline-end" /></Button>
<Button variant="outline" size="icon" aria-label="Add image"><ImagePlus /></Button>
<Button variant="ghost" size="icon" aria-label="More actions"><Ellipsis /></Button>
