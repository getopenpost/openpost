import { AnalyticsChoices } from "@/components/telemetry";
import { SectionNav } from "@/components/section-nav";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { source } from "@/lib/source";
import { BrandMark } from "@/components/brand-mark";
import { SidebarKeyboard } from "@/components/sidebar-keyboard";
import { documentationSections } from "@/lib/sections";

const sectionIndexes = new Set<string>(documentationSections.map(({ href }) => href));

export default function Layout({ children }: { children: React.ReactNode }) {
  const tree = source.getPageTree();
  // The home page is a hub above the sections; the sidebar lists sections only.
  // Each section's index is listed first as "Overview" so the sidebar does not
  // repeat the section name the header already shows.
  const docsTree = {
    ...tree,
    children: tree.children
      .filter((node) => !(node.type === "page" && node.url === "/"))
      .map((node) =>
        node.type === "folder" && node.root
          ? {
              ...node,
              children: node.children.map((child) =>
                child.type === "page" && sectionIndexes.has(child.url)
                  ? { ...child, name: "Overview" }
                  : child,
              ),
            }
          : node,
      ),
  };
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
