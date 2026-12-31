import type * as PageTree from "fumadocs-core/page-tree";
import type { ReactNode } from "react";
import { documentationIcon } from "@/lib/icons";

/**
 * The navigation as plain data. `scripts/generate-page-tree.ts` writes it, so
 * icons are names and API badges are facts until `navigationTree` renders them.
 */
export type PageTreeData = {
  $id: string;
  name: string;
  children: PageTreeNodeData[];
};
export type PageTreeNodeData = PageData | FolderData | SeparatorData;
export type OperationData = { method?: string; webhook?: true; deprecated?: true };
export type PageData = {
  type: "page";
  name: string;
  url: string;
  external?: boolean;
  description?: string;
  icon?: string;
  openapi?: OperationData;
};
export type FolderData = {
  type: "folder";
  $id?: string;
  name: string;
  root?: boolean | string;
  defaultOpen?: boolean;
  collapsible?: boolean;
  description?: string;
  icon?: string;
  index?: PageData;
  children: PageTreeNodeData[];
};
type SeparatorData = { type: "separator"; name?: string; icon?: string };

const methodColors: Record<string, string> = {
  PUT: "text-yellow-600 dark:text-yellow-400",
  PATCH: "text-orange-600 dark:text-orange-400",
  POST: "text-blue-600 dark:text-blue-400",
  DELETE: "text-red-600 dark:text-red-400",
};

function MethodLabel({ method }: { method: string }) {
  const name = method.toUpperCase();
  const color = methodColors[name] ?? "text-green-600 dark:text-green-400";
  return (
    <span className={`font-mono font-medium ${color} ms-auto text-xs text-nowrap`}>{name}</span>
  );
}

/**
 * The same markup as `openapiPlugin()` from `fumadocs-openapi/server`, which is
 * server-only and does not export its label. `page-tree.test.ts` compares them.
 */
function pageName(name: string, operation: OperationData | undefined): ReactNode {
  if (!operation) return name;
  const label = operation.deprecated ? (
    <span className="fd-page-tree-item-name line-through">{name}</span>
  ) : (
    name
  );
  if (operation.webhook)
    return (
      <>
        {label}{" "}
        <span className="ms-auto border border-current px-1 rounded-lg text-xs text-nowrap font-mono">
          Webhook
        </span>
      </>
    );
  if (operation.method)
    return (
      <>
        {label} <MethodLabel method={operation.method} />
      </>
    );
  return label;
}

function page({ openapi, icon, name, ...node }: PageData): PageTree.Item {
  return { ...node, name: pageName(name, openapi), icon: documentationIcon(icon) };
}

function treeNode(node: PageTreeNodeData): PageTree.Node {
  if (node.type === "page") return page(node);
  if (node.type === "separator") return { ...node, icon: documentationIcon(node.icon) };
  return {
    ...node,
    icon: documentationIcon(node.icon),
    index: node.index && page(node.index),
    children: node.children.map(treeNode),
  };
}

/** Turn the generated data into the tree Fumadocs renders. */
export function navigationTree(data: PageTreeData): PageTree.Root {
  return { ...data, children: data.children.map(treeNode) };
}
