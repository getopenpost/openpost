import { BottomDrawer } from "@/components/bottom-drawer";
import { PressableRow, RowGroup } from "@/components/pressable-row";

export type InboxItemChange = { read?: boolean; archived?: boolean; follow_up?: boolean };

/** What can be done with a chat or an activity item, from its row or while it is open. */
export function InboxItemActions({
  title,
  unread,
  followUp,
  archived,
  onChange,
  onDismiss,
}: {
  title: string;
  unread: boolean;
  followUp: boolean;
  archived: boolean;
  onChange: (change: InboxItemChange) => void;
  onDismiss: () => void;
}) {
  const choose = (change: InboxItemChange) => () => {
    onDismiss();
    onChange(change);
  };
  return (
    <BottomDrawer compact open title={title} onDismiss={onDismiss}>
      <RowGroup>
        <PressableRow
          title={unread ? "Mark as read" : "Mark as unread"}
          onPress={choose({ read: unread })}
        />
        <PressableRow
          title={followUp ? "Clear follow-up" : "Flag for follow-up"}
          onPress={choose({ follow_up: !followUp })}
        />
        <PressableRow
          title={archived ? "Reopen" : "Archive"}
          onPress={choose({ archived: !archived })}
        />
      </RowGroup>
    </BottomDrawer>
  );
}
