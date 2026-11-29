import Link from "next/link";
import { icons, ArrowRight, ArrowUpRight } from "lucide-react";
import { Children, createElement, type ReactNode } from "react";

export type CardProps = {
  href: string;
  title: string;
  description?: string;
  /** A feature mark from `/docs/assets/brand/features/`, or a client logo. */
  mark?: string;
  /** Inverts a single-color black logo in dark mode. */
  monochrome?: boolean;
  /** A Lucide icon name, used when no feature mark fits. */
  icon?: string;
  /** A light thumbnail from `/docs/assets/screenshots/`; pair it with `darkImage`. */
  image?: string;
  darkImage?: string;
  /** A short fact such as a time estimate: "5 min". */
  meta?: string;
};

const external = (href: string) => /^https?:/u.test(href);

function CardMedia({ mark, monochrome, icon, image, darkImage }: CardProps) {
  if (image) {
    return (
      <span className="op-card-thumb" aria-hidden="true">
        <img src={image} alt="" loading="lazy" className={darkImage ? "dark:hidden" : undefined} />
        {darkImage && <img src={darkImage} alt="" loading="lazy" className="hidden dark:block" />}
      </span>
    );
  }
  if (mark) {
    return (
      <span className="op-card-mark" data-monochrome={monochrome || undefined} aria-hidden="true">
        <img src={mark} alt="" width={28} height={28} loading="lazy" />
      </span>
    );
  }
  if (icon && icon in icons) {
    return (
      <span className="op-card-mark" aria-hidden="true">
        {createElement(icons[icon as keyof typeof icons], { size: 22, strokeWidth: 1.75 })}
      </span>
    );
  }
  return null;
}

/** One linked card. Cards, task cards, feature tiles and What's next share it. */
export function Card(props: CardProps) {
  const { href, title, description, meta } = props;
  const Arrow = external(href) ? ArrowUpRight : ArrowRight;
  const body = (
    <>
      <CardMedia {...props} />
      <span className="op-card-text">
        <span className="op-card-title">
          {title}
          <Arrow className="op-card-arrow" size={16} aria-hidden="true" />
        </span>
        {description && <span className="op-card-description">{description}</span>}
        {meta && <span className="op-card-meta">{meta}</span>}
      </span>
    </>
  );
  return external(href) ? (
    <a className="op-card" href={href}>
      {body}
    </a>
  ) : (
    <Link className="op-card" href={href}>
      {body}
    </Link>
  );
}

/** A grid of related destinations. */
export function Cards({ children }: { children: ReactNode }) {
  return <div className="op-cards not-prose">{children}</div>;
}

/** Task-first entry points: large cards that start with what the reader wants to do. */
export function TaskCards({ children }: { children: ReactNode }) {
  return <div className="op-cards op-task-cards not-prose">{children}</div>;
}
export const TaskCard = Card;

/** Compact tiles for everything a section covers, grouped by job. */
export function FeatureTiles({ children }: { children: ReactNode }) {
  return <div className="op-cards op-feature-tiles not-prose">{children}</div>;
}
export const FeatureTile = Card;

/** The first path through a section: 3 to 5 numbered cards in reading order. */
export function Journey({ children }: { children: ReactNode }) {
  return (
    <ol className="op-journey not-prose">
      {Children.map(children, (child) => (child ? <li>{child}</li> : null))}
    </ol>
  );
}

/** Up to three cards at the end of a page: the next task, a related feature, and help. */
export function WhatsNext({ children }: { children: ReactNode }) {
  return (
    <nav className="op-whats-next not-prose" aria-labelledby="whats-next">
      <h2 id="whats-next">What&apos;s next</h2>
      <div className="op-cards">{children}</div>
    </nav>
  );
}

/** A short list of links shown in columns, such as popular tasks. */
export function LinkGrid({ children }: { children: ReactNode }) {
  return <div className="op-link-grid">{children}</div>;
}
