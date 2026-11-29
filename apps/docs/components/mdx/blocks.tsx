import { staticActionTexture } from "@openpost/ui/static-action";
import { ArrowUpRight } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

/** A key or key combination: `<Kbd>⌘ K</Kbd>`. */
export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="op-kbd">{children}</kbd>;
}

/** Requirements at the top of a task or section: a short list, never mid-paragraph. */
export function BeforeYouStart({ children }: { children: ReactNode }) {
  return (
    <aside className="op-prereqs" aria-label="Before you start">
      <p className="op-prereqs-title">Before you start</p>
      <div className="op-prereqs-body">{children}</div>
    </aside>
  );
}

/**
 * The opening of a section landing page: the section's demo or screenshot
 * and its one primary action.
 */
export function SectionHero({
  href,
  action,
  children,
}: {
  href?: string;
  action?: string;
  children?: ReactNode;
}) {
  return (
    <div className="op-section-hero not-prose">
      {href && action && (
        <a
          className="op-section-hero-action"
          href={href}
          data-static-action
          data-dither-button="always"
          style={staticActionTexture as CSSProperties}
        >
          {action}
          <ArrowUpRight size={16} aria-hidden="true" />
        </a>
      )}
      {children && <div className="op-section-hero-media">{children}</div>}
    </div>
  );
}
