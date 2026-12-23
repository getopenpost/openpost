import { source } from "@/lib/source";
import { createFromSource } from "fumadocs-core/search/server";
import { documentationSection } from "@/lib/sections";
import { searchText } from "@/lib/search-text";

export const dynamic = "force-static";
export const { staticGET: GET } = createFromSource(source, {
  buildIndex(page) {
    const { headings, contents } = page.data.structuredData;
    return {
      id: page.url,
      url: page.url,
      title: page.data.title,
      description: page.data.description,
      structuredData: {
        headings,
        contents: contents.map((item) => ({ ...item, content: searchText(item.content) })),
      },
      tag: documentationSection(page.url).id,
    };
  },
});
