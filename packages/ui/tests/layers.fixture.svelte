<script lang="ts">
  import * as Panel from "../src/lib/components/panel/index.js";
  import * as Menu from "../src/lib/components/dropdown-menu/index.js";
  import * as Popover from "../src/lib/components/popover/index.js";
  import { Button } from "../src/lib/components/button/index.js";
  import { Badge } from "../src/lib/components/badge/index.js";

  let {
    label = "Edit link",
    onBeforeClose,
  }: { label?: string; onBeforeClose?: () => Promise<boolean> } = $props();
  let open = $state(false);
</script>

<Panel.Root bind:open {onBeforeClose}>
  <Panel.Trigger>Edit</Panel.Trigger>
  <Panel.Content>
    <Panel.Header title="Edit link" />
    <Panel.Body>
      <Badge>{label}</Badge>
      <Popover.Root>
        <Popover.Trigger>Options</Popover.Trigger>
        <Popover.Content>{label}</Popover.Content>
      </Popover.Root>
      <Menu.Root>
        <Menu.Trigger>Actions</Menu.Trigger>
        <Menu.Content>
          <Menu.Item disabled reason="Requires access">{label}</Menu.Item>
          <Menu.Item>Copy</Menu.Item>
        </Menu.Content>
      </Menu.Root>
      <button onpointerdown={(e) => e.stopPropagation()}>Canvas</button>
    </Panel.Body>
    <Panel.Footer>
      <Button multiline onclick={() => (open = false)}>{label}</Button>
    </Panel.Footer>
  </Panel.Content>
</Panel.Root>
