import { AnalyticsChoices } from "@/components/telemetry";
import { SectionNav } from "@/components/section-nav";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { source } from "@/lib/source";
import { BrandMark } from "@/components/brand-mark";
import { SidebarKeyboard } from "@/components/sidebar-keyboard";

export default function Layout({ children }: { children: React.ReactNode }) {
  const tree = source.getPageTree();
  // The home page is a hub above the sections; the sidebar lists sections only.
  const docsTree = {
    ...tree,
    children: tree.children.filter((node) => !(node.type === "page" && node.url === "/")),
  };
  return (
    <>
      <SectionNav />
      <DocsLayout
        tree={docsTree}
        // Sections switch from the header on desktop and from the drawer on phones.
        tabs={{ transform: (option) => ({ ...option, description: undefined }) }}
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
