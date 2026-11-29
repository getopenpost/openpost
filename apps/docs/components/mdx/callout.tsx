import { Info, Lightbulb, PencilLine, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

const tones = {
  note: { icon: Info, label: "Note" },
  tip: { icon: Lightbulb, label: "Tip" },
  warning: { icon: TriangleAlert, label: "Warning" },
  todo: { icon: PencilLine, label: "This page is being written" },
} as const;

// Fumadocs names, so pasted examples keep working.
const aliases: Record<string, keyof typeof tones> = {
  info: "note",
  idea: "tip",
  warn: "warning",
  error: "warning",
};

export type CalloutType = keyof typeof tones | keyof typeof aliases;

/**
 * A note, tip or warning beside the step it changes. Keep warnings for data
 * loss, security and cost, and at most one per screen. `todo` marks a stub page.
 */
export function Callout({
  type = "note",
  title,
  children,
}: {
  type?: CalloutType;
  title?: ReactNode;
  children?: ReactNode;
}) {
  const tone = aliases[type] ?? (type as keyof typeof tones);
  const { icon: Icon, label } = tones[tone] ?? tones.note;
  return (
    <aside className="op-callout" data-tone={tone}>
      <Icon className="op-callout-icon" aria-hidden="true" />
      <div className="op-callout-content">
        <p className="op-callout-title">{title ?? label}</p>
        {children && <div className="op-callout-body">{children}</div>}
      </div>
    </aside>
  );
}
