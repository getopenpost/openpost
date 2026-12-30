import { DocsShell } from "@/components/docs-shell";

// Keep this free of page data. Next writes a layout's props into every exported
// page several times, so the navigation loads as a client module instead.
export default function Layout({ children }: { children: React.ReactNode }) {
  return <DocsShell>{children}</DocsShell>;
}
