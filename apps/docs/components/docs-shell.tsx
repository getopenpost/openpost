"use client";

import { DocsLayout } from "fumadocs-ui/layouts/docs";
import type { ReactNode } from "react";
import { pageTree } from "@/.generated/page-tree";
import { BrandMark } from "@/components/brand-mark";
import { SectionNav } from "@/components/section-nav";
import { SidebarKeyboard } from "@/components/sidebar-keyboard";
import { AnalyticsChoices } from "@/components/telemetry";
import { navigationTree } from "@/lib/page-tree";

// Built once per module, so every page shares the same nodes.
const docsTree = navigationTree(pageTree);

export function DocsShell({ children }: { children: ReactNode }) {
  return (
    <>
      <SectionNav />
      <DocsLayout
        tree={docsTree}
        // Sections switch from the header strip on every screen size.
        tabs={false}
        nav={{
          title: (
            <span className="docs-brand">
              <BrandMark size={24} />
              OpenPost<span className="docs-brand-label">Docs</span>
            </span>
          ),
        }}
        sidebar={{
          collapsible: false,
          defaultOpenLevel: 0,
          footer: <AnalyticsChoices key="analytics-choices" />,
        }}
      >
        <SidebarKeyboard />
        {children}
      </DocsLayout>
    </>
  );
}
