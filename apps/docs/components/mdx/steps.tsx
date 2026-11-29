import type { ReactNode } from "react";

/** Numbered task steps on a dithered rail. Each `Step` is one action. */
export function Steps({ children }: { children: ReactNode }) {
  return <ol className="op-steps">{children}</ol>;
}

/** One step: a bold verb sentence (`title`), then optional detail, an image or a result. */
export function Step({ title, children }: { title?: string; children?: ReactNode }) {
  return (
    <li className="op-step">
      {title && <p className="op-step-title">{title}</p>}
      {children && <div className="op-step-body">{children}</div>}
    </li>
  );
}
