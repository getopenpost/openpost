import { Info, Lightbulb, PencilLine, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { calloutAliases, calloutLabels } from "./callout-tones.mjs";

type Tone = keyof typeof calloutLabels;

const icons = { note: Info, tip: Lightbulb, warning: TriangleAlert, todo: PencilLine } as const;
const aliases: Partial<Record<string, Tone>> = calloutAliases;

export type CalloutType = Tone | keyof typeof calloutAliases;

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
  const tone = aliases[type] ?? (type as Tone);
  const Icon = icons[tone] ?? icons.note;
  const label = calloutLabels[tone] ?? calloutLabels.note;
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
