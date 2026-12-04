"use client";

import { ArrowUpRight, Bot } from "lucide-react";
import { useRef, type ReactNode } from "react";

/**
 * A task handed to a coding agent instead of a tutorial: a title, then one
 * fenced `text` block the reader copies or opens in Cursor. Point the prompt
 * at the docs' Markdown copies so the agent reads current instructions.
 */
export function AgentPrompt({
  title = "Hand this to your coding agent",
  children,
}: {
  title?: string;
  children: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);

  function openInCursor() {
    const text = body.current?.querySelector("pre")?.textContent?.trim();
    if (!text) return;
    const url = `https://cursor.com/link/prompt?${new URLSearchParams({ text })}`;
    window.open(url, "_blank", "noopener,noreferrer");
  }

  return (
    <section className="op-agent-prompt not-prose" aria-label={title}>
      <header className="op-agent-prompt-header">
        <Bot className="op-agent-prompt-icon" size={18} aria-hidden="true" />
        <p className="op-agent-prompt-title">{title}</p>
        <button type="button" className="op-agent-prompt-open" onClick={openInCursor}>
          Open in Cursor
          <ArrowUpRight size={14} aria-hidden="true" />
        </button>
      </header>
      <div ref={body} className="op-agent-prompt-body prose">
        {children}
      </div>
    </section>
  );
}
