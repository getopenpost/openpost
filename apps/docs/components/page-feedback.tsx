"use client";

import { docsPath, docsSiteUrl } from "@openpost/social-images";
import { captureTelemetryEvent } from "@openpost/telemetry";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import { useState } from "react";

const repository = "https://github.com/getopenpost/openpost";

/** A prefilled docs issue for the page, using `.github/ISSUE_TEMPLATE/docs.yml`. */
function docsIssueUrl(title: string, pageUrl: string) {
  const params = new URLSearchParams({
    template: "docs.yml",
    title: `docs: ${title}`,
    page: `${docsSiteUrl}${pageUrl === "/" ? "" : pageUrl}`,
  });
  return `${repository}/issues/new?${params}`;
}

/**
 * The end of every page: a one-click rating, a prefilled problem report, the
 * page's source on GitHub, and the section's help page.
 */
export function PageFeedback({
  title,
  pageUrl,
  sourcePath,
  help,
}: {
  title: string;
  pageUrl: string;
  /** Authored MDX path. Omitted for generated pages, which have no editable source. */
  sourcePath?: string;
  help: { href: string; label: string };
}) {
  const [rating, setRating] = useState<"yes" | "no" | null>(null);
  const issueUrl = docsIssueUrl(title, pageUrl);

  function rate(value: "yes" | "no") {
    if (rating) return;
    setRating(value);
    captureTelemetryEvent("docs page rated", { helpful: value === "yes", page: pageUrl });
  }

  return (
    <footer className="docs-page-help">
      <div className="docs-feedback" role="group" aria-label="Page feedback">
        {rating === null ? (
          <>
            <span className="docs-feedback-question">Was this page helpful?</span>
            <button type="button" className="docs-feedback-button" onClick={() => rate("yes")}>
              <ThumbsUp size={15} aria-hidden="true" />
              Yes
            </button>
            <button type="button" className="docs-feedback-button" onClick={() => rate("no")}>
              <ThumbsDown size={15} aria-hidden="true" />
              No
            </button>
          </>
        ) : null}
        <p className="docs-feedback-thanks" role="status">
          {rating === "yes" && "Thanks. Glad it helped."}
          {rating === "no" && (
            <>
              Thanks for saying so.{" "}
              <a href={issueUrl} target="_blank" rel="noreferrer">
                Tell us what was missing
              </a>
              , and we will fix the page.
            </>
          )}
        </p>
      </div>
      <nav className="docs-page-links" aria-label="Page help">
        <a href={issueUrl} target="_blank" rel="noreferrer">
          Report a problem
        </a>
        {sourcePath ? (
          <a
            href={`${repository}/edit/main/apps/docs/content/docs/${sourcePath}`}
            target="_blank"
            rel="noreferrer"
          >
            Edit this page
          </a>
        ) : null}
        <a href={docsPath(help.href)}>{help.label}</a>
      </nav>
    </footer>
  );
}
