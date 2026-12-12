"use client";

import { TOCPopover, type TOCPopoverProps } from "fumadocs-ui/layouts/docs/page/slots/toc";
import { useRef } from "react";

export function ContentsPopover(props: TOCPopoverProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <TOCPopover
      {...props}
      trigger={{ ...props.trigger, ref: trigger }}
      container={{
        ...props.container,
        onKeyDown(event) {
          props.container?.onKeyDown?.(event);
          if (event.key !== "Escape" || event.defaultPrevented) return;
          const button = trigger.current;
          if (button?.ariaExpanded !== "true") return;
          event.preventDefault();
          button.click();
          button.focus();
        },
      }}
    />
  );
}
