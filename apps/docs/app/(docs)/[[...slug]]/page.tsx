import { OpenAPIPage } from "@/components/api-page";
import type { OpenAPIPageProps } from "fumadocs-openapi/ui";
import {
  docsPath,
  docsSiteUrl,
  docsSocialEntries,
  docsSocialImageUrlForRoute,
} from "@openpost/social-images";
import { documentationIcon } from "@/lib/icons";
import { source } from "@/lib/source";
import { openapi } from "@/lib/openapi";
import { operationDocument } from "@/lib/api-document";
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from "fumadocs-ui/page";
import { TOC, TOCProvider } from "fumadocs-ui/layouts/docs/page/slots/toc";
import { ContentsPopover } from "@/components/contents-popover";
import {
  DocumentationMarkdownCopyButton as MarkdownCopyButton,
  DocumentationPre,
  DocumentationHeading,
} from "@/components/documentation-copy";
import { PageOptions } from "@/components/page-options";
import { PageFeedback } from "@/components/page-feedback";
import { HomeHero } from "@/components/home-hero";
import { docsComponents } from "@/components/mdx";
import { documentationHelp } from "@/lib/sections";
import defaultMdxComponents from "fumadocs-ui/mdx";
import { notFound } from "next/navigation";
import type { Metadata } from "next";

const featureMarks: Record<string, string> = {
  "guides/quickstart.mdx": docsPath("/assets/brand/features/compose.svg"),
  "guides/publishing.mdx": docsPath("/assets/brand/features/compose.svg"),
  "image-editor/index.mdx": docsPath("/assets/brand/features/image-editor.svg"),
  "video-editor/index.mdx": docsPath("/assets/brand/features/video-editor.svg"),
  "guides/analytics.mdx": docsPath("/assets/brand/features/analytics.svg"),
  "guides/media-library.mdx": docsPath("/assets/brand/features/media.svg"),
  "guides/inbox.mdx": docsPath("/assets/brand/features/inbox.svg"),
  "guides/accounts.mdx": docsPath("/assets/brand/features/accounts.svg"),
  "guides/workspaces.mdx": docsPath("/assets/brand/features/workspaces.svg"),
  "automate/index.mdx": docsPath("/assets/brand/features/automation.svg"),
  "workflows/index.mdx": docsPath("/assets/brand/features/workflows.svg"),
  "workflows/reposts.mdx": docsPath("/assets/brand/features/repost.svg"),
  "guides/scheduling.mdx": docsPath("/assets/brand/features/calendar.svg"),
  "guides/ideas.mdx": docsPath("/assets/brand/features/ideas.svg"),
  "guides/find-people.mdx": docsPath("/assets/brand/features/grow.svg"),
  "guides/visuals.mdx": docsPath("/assets/brand/features/memes.svg"),
  "video-editor/recorder.mdx": docsPath("/assets/brand/features/recorder.svg"),
};

function markdownFile(path: string) {
  return path.replace(/\.mdx?$/, ".md");
}

type Props = { params: Promise<{ slug?: string[] }> };
export default async function Page({ params }: Props) {
  const { slug } = await params;
  const page = source.getPage(slug);
  if (!page) notFound();
  const MDX = page.data.body;

  const isHome = page.url === "/";
  const help = documentationHelp(page.url);
  // Fumadocs adds the base path to its link. The copy button fetches the URL directly.
  const markdownPath = `/${markdownFile(page.path)}`;

  return (
    <DocsPage
      toc={page.data.toc}
      full={isHome || page.data.full}
      footer={{ enabled: !isHome }}
      tableOfContentPopover={{ enabled: !isHome }}
      slots={{ toc: { provider: TOCProvider, main: TOC, popover: ContentsPopover } }}
      tabIndex={-1}
    >
      {isHome ? (
        <HomeHero title={page.data.title} description={page.data.description} />
      ) : (
        <header className="docs-page-heading">
          <DocsTitle>
            {featureMarks[page.path] ? (
              <img
                src={featureMarks[page.path]}
                alt=""
                aria-hidden="true"
                width={36}
                height={36}
                className="docs-feature-mark"
              />
            ) : (
              <span className="docs-title-icon" aria-hidden="true">
                {documentationIcon(page.data.icon)}
              </span>
            )}
            <span>{page.data.title}</span>
          </DocsTitle>
          <DocsDescription>{page.data.description}</DocsDescription>
          {!page.data._openapi && (
            <div className="page-actions">
              <MarkdownCopyButton markdownUrl={docsPath(markdownPath)}>
                Copy page
              </MarkdownCopyButton>
              <PageOptions
                aria-label="Open page options"
                markdownUrl={markdownPath}
                githubUrl={`https://github.com/getopenpost/openpost/edit/main/apps/docs/content/docs/${page.path}`}
              >
                Ask AI
              </PageOptions>
            </div>
          )}
        </header>
      )}
      <DocsBody>
        <MDX
          components={{
            ...defaultMdxComponents,
            ...docsComponents,
            pre: DocumentationPre,
            h1: (props) => <DocumentationHeading {...props} as="h1" />,
            h2: (props) => <DocumentationHeading {...props} as="h2" />,
            h3: (props) => <DocumentationHeading {...props} as="h3" />,
            h4: (props) => <DocumentationHeading {...props} as="h4" />,
            h5: (props) => <DocumentationHeading {...props} as="h5" />,
            h6: (props) => <DocumentationHeading {...props} as="h6" />,
            OpenAPIPage: async (props: OpenAPIPageProps) => {
              const schema = await openapi.getSchema("openpost");
              return (
                <OpenAPIPage
                  {...props}
                  preloaded={{
                    docs: {
                      openpost: operationDocument(schema.bundled, props.operations ?? []),
                    },
                  }}
                />
              );
            },
          }}
        />
      </DocsBody>
      <PageFeedback
        key={page.url}
        title={page.data.title}
        pageUrl={page.url}
        sourcePath={page.data._openapi ? undefined : page.path}
        help={help}
      />
    </DocsPage>
  );
}
export function generateStaticParams() {
  return source.generateParams();
}
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const page = source.getPage((await params).slug);
  if (!page) notFound();
  const title = page.data.title;
  const description =
    docsSocialEntries.find((entry) => entry.route === page.url)?.description ??
    page.data.description;
  const canonical = page.url === "/" ? docsSiteUrl : `${docsSiteUrl}${page.url}`;
  const image = docsSocialImageUrlForRoute(page.url);
  return {
    title,
    description,
    alternates: {
      canonical,
      types: {
        "text/plain": [
          { url: `${docsSiteUrl}/llms.txt`, title: "OpenPost documentation index" },
          { url: `${docsSiteUrl}/llms-full.txt`, title: "OpenPost documentation" },
        ],
        ...(!page.data._openapi
          ? {
              "text/markdown": [
                { url: `${docsSiteUrl}/${markdownFile(page.path)}`, title: page.data.title },
                { url: `${docsSiteUrl}/sitemap.md`, title: "Documentation Markdown sitemap" },
              ],
            }
          : {}),
      },
    },
    openGraph: {
      title,
      description,
      url: canonical,
      siteName: "OpenPost Docs",
      type: "website",
      images: [{ url: image, width: 1200, height: 630, type: "image/png", alt: title }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [{ url: image, width: 1200, height: 630, alt: title }],
    },
  };
}
