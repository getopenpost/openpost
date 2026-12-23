const elementPattern = /<([A-Z]\w*)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*(?:\/>|>([\s\S]*?)<\/\1>)/gu;

function attribute(attributes: string, name: string) {
  const value = new RegExp(`\\s${name}="([^"]*)"`, "u").exec(attributes)?.[1];
  return value?.replaceAll("&quot;", '"').replaceAll("&amp;", "&");
}

/**
 * Fumadocs indexes a card or callout as an HTML tag, and the search dialog
 * prints its attributes. Keep the words a reader sees: title, description, text.
 */
export function searchText(content: string): string {
  return content
    .replace(elementPattern, (_, _name: string, attributes: string, children?: string) =>
      [attribute(attributes, "title"), attribute(attributes, "description"), children]
        .filter(Boolean)
        .map((part) => part!.trim())
        .join(": "),
    )
    .trim();
}
