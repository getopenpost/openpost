import { Tab as FumadocsTab, Tabs as FumadocsTabs } from "fumadocs-ui/components/tabs";
import { Children, isValidElement, type ReactNode } from "react";

type TabProps = { title: string; children?: ReactNode };

/**
 * Alternatives for the same task, such as Web and Mobile or Hosted and
 * Self-hosted. Tabs that share a `group` remember the reader's choice.
 */
export function Tabs({ group, children }: { group?: string; children: ReactNode }) {
  const items = Children.toArray(children)
    .filter((child) => isValidElement<TabProps>(child))
    .map((child) => (child as { props: TabProps }).props.title);
  return (
    <FumadocsTabs className="op-tabs" items={items} groupId={group} persist={group !== undefined}>
      {children}
    </FumadocsTabs>
  );
}

export function Tab({ title, children }: TabProps) {
  return <FumadocsTab value={title}>{children}</FumadocsTab>;
}
