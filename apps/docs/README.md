# OpenPost documentation

The public docs at `openpo.st/docs`: Next.js with Fumadocs, authored MDX in `content/docs/`, a static export in `out/`.

```sh
bun run dev          # prepare, then serve on port 4174
bun run build -- docs   # from the repository root
bun run check -- docs   # links, redirects, types and docs unit tests
```

Open the dev server through `localhost`, not `127.0.0.1`; Next dev blocks the scripts otherwise.

## Where pages go

Sections, in reader order: Guides, Video Editor, Image Editor, Automations (`workflows/`), AI assistants (`mcp/`), Developers (`automate/`), API reference, Self-hosting. Each folder's `meta.json` sets its order. The API reference is generated from `apps/web/openapi.json`; never edit those pages.

The sidebar, its icons and the dither textures are generated into `.generated/` when the server starts or the site builds. After changing a title, description, icon or `meta.json` with `bun run dev` running, run `bun scripts/generate-page-tree.ts` to update the sidebar.

Keep a page's URL. When a page moves or splits, add three static lines to `public/_redirects` (`/old`, `/old/` and `/old.md`, the last pointing at the new `.md` copy) and keep any linked heading on the new page. `scripts/check-doc-redirects.mjs` fails when a target page or heading is missing, or when a rule shadows a page that now exists.

A new page that is not written yet is a stub: front matter, then `<Callout type="todo">` with a link to wherever the content lives today.

## Page types

| Type            | Shape                                                                                                            | Length                    |
| --------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------- |
| Section landing | `full: true`; `SectionHero` with a demo or screenshot, `BeforeYouStart`, a 3 to 5 card `Journey`, `FeatureTiles` | 80 to 200 words           |
| Task guide      | One-sentence outcome (the description), `BeforeYouStart`, `Steps`, at most one `Callout`, `WhatsNext`            | 300 to 700 words          |
| Concept         | A diagram or screenshot first, then 3 to 5 short sections that link to tasks                                     | 300 to 600 words          |
| Reference       | Tables in human units first, exact values second                                                                 | As long as needed         |
| Troubleshooting | One heading per symptom, as the reader sees it; cause, fix, then where to go next                                | 60 to 150 words a symptom |

The page template renders the title, the description as the lead, the page actions, and the feedback footer (a helpful rating, a prefilled `docs.yml` issue, and an edit link). Write the description as one sentence that says what the reader gets.

## Voice

1. Write about what the reader sees and does, not how the system guarantees it.
2. Name the control, not the engine. Keep engine and model names for self-hosting pages.
3. Lead with the outcome, then the steps. Move edge cases into a closing `<details>`.
4. Use human units and plain names (8 GB, JPEG). Keep exact values for the reference.
5. Say each thing once, where the reader needs it, in the app's words (`apps/web/messages/en.json`): Posts, Calendar, Create, Studio, Automations, Accounts.

## Components

All components are available in every page without an import, and `scripts/generate-agent-surfaces.mjs` renders each one into the page's Markdown copy. Use plain string props only; Markdown inside a component needs blank lines around it.

### Steps

Numbered steps on a dithered rail. The title is one bold verb sentence; the body is optional.

```mdx
<Steps>
  <Step title="Open Calendar.">Your scheduled posts show by day.</Step>
  <Step title="Drag a post to a new day." />
</Steps>
```

### Callout

`type` is `note` (default), `tip`, `warning` or `todo`. `title` is optional. Keep warnings for data loss, security and cost.

```mdx
<Callout type="warning" title="Keep both secrets">
  Back up `OPENPOST_ENCRYPTION_KEY` with your data.
</Callout>
```

### Tabs

The same task on different platforms. Tabs that share a `group` remember the reader's choice across pages.

```mdx
<Tabs group="platform">
  <Tab title="Web">Open **Posts** in the sidebar.</Tab>
  <Tab title="Mobile">Tap **Posts**.</Tab>
</Tabs>
```

### Cards, TaskCards, FeatureTiles, Journey, WhatsNext

Every card takes `href`, `title`, and optionally `description`, `meta` (such as `5 min`), and one picture: `mark` (a feature mark from `/docs/assets/brand/features/` or a client logo, with `monochrome` for black logos), `icon` (a Lucide name), or `image` with `darkImage`.

```mdx
<TaskCards>
  <TaskCard
    href="/guides/quickstart"
    mark="/docs/assets/brand/features/compose.svg"
    title="Write and schedule a post"
    meta="5 min"
  />
</TaskCards>

<Journey>
  <Card href="/video-editor/start" title="Start a project" description="Pick a format." />
  <Card href="/video-editor/timeline" title="Cut on the timeline" description="Trim and arrange." />
</Journey>

<WhatsNext>
  <Card href="/guides/scheduling" title="Schedule posts" description="Fill your calendar." />
</WhatsNext>
```

- `Cards` is a plain grid; `TaskCards` is the home page's entry grid, led by its first card.
- `FeatureTiles` lists everything in a section, compactly.
- `Journey` numbers 3 to 5 cards in reading order.
- `WhatsNext` ends a page with up to three cards: the next task, a related feature, and help.
- `LinkGrid` wraps a Markdown list of links into columns.

### Screenshot

A light and dark pair with a caption and click-to-zoom. Dimensions are read from the file.

```mdx
<Screenshot
  src="/docs/assets/screenshots/calendar-detail-light.webp"
  darkSrc="/docs/assets/screenshots/calendar-detail-dark.webp"
  alt="A week of scheduled posts in Calendar."
  caption="Calendar shows every scheduled post."
/>
```

### Demo (or Video)

A muted demo from `assets/demos/`. It loads when scrolled into view, plays while visible, and stays on its `poster` when the reader prefers reduced motion. Readers can always pause it.

```mdx
<Demo
  src="/docs/assets/demos/video-editor.mp4"
  captions="/docs/assets/demos/video-editor.vtt"
  poster="/docs/assets/screenshots/video-editor-light.webp"
  alt="What happens in the demo."
  caption="What the reader should notice."
/>
```

### AgentPrompt

A task to paste into a coding agent, for pages where an agent can do the work (SDK or API integration, installing on a server). It wraps one fenced `text` block, which gets the usual copy button, and adds **Open in Cursor**. Point the prompt at the pages' `.md` copies so the agent reads current instructions, keep secrets out of its output, and tell it where to stop. Put it after `BeforeYouStart`, with one sentence saying who it is for.

````mdx
<AgentPrompt title="Hand this to an agent on your server">

```text
Read https://openpo.st/docs/self-hosting/index.md first and follow it exactly.
```

</AgentPrompt>
````

### SectionHero, BeforeYouStart, Kbd

```mdx
<SectionHero href="https://app.openpo.st/video-editor" action="Open Video Editor">
  <Demo ... />
</SectionHero>

<BeforeYouStart>

- Chrome or Edge on a computer

</BeforeYouStart>

Press <Kbd>⌘ K</Kbd> to search.
```

## Images and assets

Docs copy only the assets they reference. After adding a `/docs/assets/...` path, add it to the `docs` list in `scripts/asset-surfaces.ts`, then run `bun scripts/sync-assets.mjs --surface docs`. `bun scripts/asset-surfaces.mjs` fails on an undeclared or unused asset. Product screenshots and demos come from `bun run capture:product-screenshots` and `bun run capture:product-demos`; don't edit them by hand.

Keep an image only when it helps the reader find a control, understand a relationship or check a result. Images lazy-load; nothing below the header is preloaded.

After changing titles or descriptions, run `bun scripts/social-images/catalog.mjs` to refresh the docs catalog.
