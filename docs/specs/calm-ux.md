# Calm UX

OpenPost serves solo founders and creators who do not want to waste time. Small teams and agencies must still work. The product should feel calm, approachable, and delightful. This contract supersedes older visual guidance where they conflict.

## Principles

1. Each screen answers one question. Lead with the answer, not the mechanism.
2. One filled accent action per screen. Everything else is outline or ghost.
3. Say things once. A sentence that repeats the title, a label, or the state goes.
4. A notice appears only when the reader can act on it. Explanation belongs in a tooltip, a help link, or the empty state. Keep functional warnings, recovery controls, provider limits, and inspectable status. Calm is not hiding truth.
5. Nothing is unexplained. A disabled control says why. An empty state offers the next action.
6. Unmeasured is not zero. Show `-` for unmeasured values and state coverage once.

## Visual system

- Default theme: `dither-orange`, the Dithered style (`packages/ui/src/lib/themes/builtins/styles.ts`) in the Orange color (`colors.ts`). Built-in themes are any style in any color; a color replaces only accent tokens. Styles with a tinted canvas also take a tone (Warm, Gray, Slate). Saved organization and Workspace themes keep precedence.
- Type: Geist. `text-sm` (14px) for controls and body; `text-xs` is 13px and the minimum outside editors. Editors set `data-density="editor"` and keep 12px. Never use arbitrary sizes under 13px outside editors.
- Sentence case. No uppercase tracking labels.
- Separate regions with spacing and one soft border, never nested cards. Cards are for groups that act as one object.
- Dither is the OpenPost signature: focal and primary buttons, charts, progress, skeletons, empty states, and brand moments. In the app, ordinary buttons rest plain, with a hairline and a faint shadow, and show the texture only while hovered or pressed. A focal or primary ramp stays under its label. Quiet buttons stay plain; disabled ones only fade. Public pages keep the texture on ordinary buttons.
- Page titles are 24px and stand alone, without an icon. Section headings are 16px, row titles 14px medium, metadata 13px muted. Do not add steps between them. Numbers that line up use `tabular-nums`.
- Motion is short and purposeful: 160ms to 240ms ease-out, respecting reduced motion, no idle animation. It answers a press, shows where something went, or explains a change. Sidebar navigation, the command palette, triage and shortcuts stay instant.
- Going live is the one big moment. After Publish now the composer makes way for the departure view (`lib/departures/`): the post, and a line to each network that fills with dither in the network's color when that network has it. When the last one is live, a paper plane leaves the post (`launch-plane.ts`); any press or key ends it. Nothing says live before the network does. Do not add a second celebration.
- A post on its way out is one cached read (`departureQueryOptions`), shared by the composer, the post page, Posts and the shell's counter. The counter hides while the post's own view is on screen, leaves when all is live and stays when something failed. Several posts share one counter.
- Scheduling is quiet: the post lands on its day in a week strip among its neighbours.
- Touch targets stay 44px on coarse pointers. Keep visible focus in both schemes.

## Shared grammar

- `PageContainer`: title equals the navigation label. `description` only when it reports state. Default to none. Compose the top in at most two rows: `views` (a view switch) and `actions` share the title row, and `tools` (search, filters) share the `navigation` row with the tabs. `width` is `narrow` for forms and reading, `wide` for grids and boards, `full` for canvases.
- One tab idiom: underline `Tabs` for peer views, or `PageTabs` when each tab is a route. Both share the theme recipe and one full-width row, which `tools` may join at its end. Use a segmented view switch only for two or three representations of the same data, such as List and Calendar. Tabs never clip; phones scroll them or use a select.
- Pick a surface from the task, using the table in [Overlays](#overlays).
- Dialogs show the thing they are about. When a dialog makes, joins, sends or spreads something, `Dialog.Stage` draws it above the title and redraws it as the form changes: the line to a network, the route of a short link, the days a batch lands on. The drawing repeats what the form says, never adds a fact, and leaves on short screens. A dialog with one answer uses `HeadlineInput` instead of a labelled field. Skip both when there is nothing to show; a plain dialog is better than a decorative one.
- Destructive questions carry a `RemoveMark`: `trash` for deletions, `stop` for access and settings.
- `SettingSwitch` for a setting that is on or off, with the words first and the switch at the end of the row. `Checkbox` for picking items and for agreeing to something.
- Segmented controls use the `segments` class with the `segments` attachment from `@openpost/ui/motion`, which owns the moving thumb. Do not give the options their own selected background.
- Filters: one row, with search and a single filter popover. Do not stack navigation, filter, and sort rows.
- `InlineNotice`: an error that stands in for content that could not load, or that belongs to the form or dialog around it.
- `AppToast` and `showToast`: everything else. Confirmations, failed refreshes over content that is still visible, and billing state never push the page down. Errors and warnings stay until used, dismissed or out of date; the rest leave on their own. Skip the toast when the screen already shows the result, such as a saved switch, and announce it to screen readers instead. Keep it when it carries the way back, such as Undo after a post moves on the calendar. Never nest a page-level notice above working content.
- `serverConnection`: whether OpenPost can be reached. A failed request raises the question and the health endpoint confirms it. `ConnectivityNotice` says so in one line above the page while cached content stays, reads pause, and both clear by themselves. `ConnectionWaiting` replaces the page only when the app cannot start.
- Composer: account questions, limits and other notes sit below the editor, so the text being written never moves. Ask for a missing field once, in place, and do not repeat it as an error.
- `EmptyState`: centered on the page without a box: one short title, at most one line of help, and an action when one exists. `picture` replaces the icon with a small drawing of what will be there. `dashed` is only for a place that takes a drop.
- Lists: `ItemList` with `ItemRow`. Hairlines part the rows and nothing boxes them. Title first, status as a quiet badge, one line of muted `detail`, numbers and dates in `trailing`. `actions` appear on hover or keyboard focus and stay visible on touch; `menu` never hides. The links library is the reference. Hide zero counts.
- Tooltips are rare. A pointer moving across a page should almost never raise one. Use the shared `Tip` (`@openpost/ui/components/tooltip`) and never a native `title` for a user-facing hint. One provider in the root layout opens the first tooltip after a 700 ms pause and its neighbours at once.
  - Judge each one as a user would: a control someone clicks often, or whose icon they already know, never gets one. Having a shortcut is not a reason; shortcuts live in the shortcuts dialog.
  - Editor tools whose icon names a specialist idea (ripple trim, linked selection, mark in and out, corner pin, white point): its name, shortcut and one short sentence as `hint`.
  - Truncated names: the full text, only when cut off (`TruncatedText`, `TruncatedName`).
  - Glyphs that are the only place a fact appears: an account avatar with no name beside it, a relative time's full date, a warning or caveat icon.
  - Disabled controls: why, in a few words. Wrap a disabled button so the tooltip still opens. Show nothing while the control is enabled, and nothing that only says there is nothing to undo.
  - No tooltip on common icons (settings, preview, refresh, undo and redo, play and transport, zoom, fullscreen, mute, add, upload, download, copy, duplicate, delete, archive, reset, visibility, lock, alignment, shapes, panel collapse, close, more actions, search, edit, favorite, drag handles), on anything with a visible label (buttons, rows, cards, tiles, tabs, headings, inputs), on unread dots and other states a list already shows, on direct-manipulation handles, or as a second copy of visible text. Never hold information a task needs (touch users cannot hover; use `HintButton` in editor panels for that), and never put actions in a tooltip.

## Overlays

| Surface                | Use it for                                                                      | Limit                                          |
| ---------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------- |
| `Popover`              | One or two fields that belong to the control that opened them                   | Never a footer full of buttons                 |
| `Dialog`               | One question, or up to about three fields: confirm, rename, connect             | About 480px tall at 1440x900                   |
| `Dialog` `size="wide"` | A task with a preview or picker beside its controls                             | Two columns, 640px tall                        |
| `Panel`                | Creating or editing one thing from a list, or any form with four or more fields | Full height; the page behind it stays readable |
| `Sheet`                | A pane that is part of the screen: editor tools, filters, a list's own drill-in | Not for forms with a save button               |
| Page                   | Anything with its own navigation, or where people spend minutes                 |                                                |

A dialog never scrolls at 1440x900. Hide optional fields until someone asks for them, move the form to a `Panel`, or cut fields. `DialogContent` stops at 40rem. It stays centred while it loads and keeps its top edge still once someone is using it.

`Panel` is a card at the inline end on desktop and a drawer that can be dragged away on phones. `Panel.Header` takes `title`, `description` and `actions`; `Panel.Body` scrolls; `Panel.Footer` stays in view, above the on-screen keyboard. Give a form inside it `class="contents"`. `onBeforeClose` on `Panel.Root` runs for Escape, an outside press, a drag and `Panel.Close`; return false, or the promise from `confirmDiscard`, to protect unsaved edits. Setting `open` after a save does not ask. Mark a custom drag surface inside the panel with `data-panel-no-drag`. The link editor (`tracked-links/link-editor.svelte`) is the reference.

## Navigation

Desktop: logo, workspace switcher, notifications, New post. Then the daily four at full weight (Today, Posts, Inbox, Create), a small gap, and the quieter rest: Analytics, Links, Studio, Media, Automations. Counts are plain numbers. Below, Up next shows the scheduled count and the next few slots, then Drafts when enabled; both show whole rows only. Up next hides on Today, which shows the same posts. Footer: Accounts, Settings, profile.

On phones, Back closes the top dialog, panel, sheet or phone menu before it leaves the page (`apps/web/src/lib/back-to-close.svelte.ts`). The `Dialog`, `Panel` and `Sheet` roots and the menu sheet register themselves through `closeOnBack`, so build layers from them and never push history entries for one. Back and dragging a sheet away both close it as Escape does. Bottom sheets move with transitions, never keyframes, so a finger can catch them. A phone held sideways keeps the phone layout: `md`, `max-md` and `IsMobile` share that boundary (`PHONE_LAYOUT`), so do not write a 768px media query for it.

Phone: Today, Posts, New, Inbox, More, all labelled. More owns Analytics, Links, Create, Studio, Media, Automations, Accounts, Settings, Workspace, and Profile.

⌘K (Ctrl+K elsewhere) opens one command palette everywhere signed in, including the editors: pages, settings tabs, Create actions, posts and the open editor's commands. The sidebar shows it under New post; phones open it from More.

Find people lives under Inbox. Reposts lives under Automations. Posting schedule lives with the queue. Editors, Templates, Voice profiles, and Prompts live in Studio.

`/` stays the composer URL. App entry at `/` without parameters follows the device landing preference: Today by default, Posts for people who chose it, New post for writing-first users, who also get Drafts in the sidebar. Every composer entry goes through `ui.startNewPost()`.

Today (`routes/today`) answers one question: what does this day need from me? Its order is fixed: the sky with the greeting, the day line, Needs you, the last seven days, one idea. `GET /today` reads all of it from stored state in one request; it never calls a network. The rules that keep it useful:

- The sky is the page's only decoration. It follows the reader's own clock, uses the theme's chart colours, leaves the words on the plain canvas and redraws at most once a minute.
- The day line is in the workspace's time zone. Posts stay next to the line, free times take the room that is left, and phones read it from top to bottom. Moving a post shows its time, saves on drop and offers Undo.
- Needs you lists only what this person can settle, and settles it in the row: the row says what happened, leaves, and the number goes down. A failure OpenPost retries by itself is not listed.
- One idea is one. It comes from the workspace's own notes, posts and free times.
- A new workspace sees its first steps here and nowhere else.

## Surfaces

- **Onboarding**: one question about what you want to see when you open the app, each choice explained in one line, connect one account inline, write the first post. Keep the draft through connection. No plan card, no feedback box. An optional website address opens one page that reads the site in front of the person: each finding appears when the server has it, never on a timer. Stopping keeps what was found, everything can be changed or removed, and nothing is saved before **Looks right**.
- **Composer**: spacious canvas, live preview beside it on wide screens by default, one primary action. Disabled actions explain themselves.
- **Posts**: one header row, single-line rows, about ten per screen, no zero counters.
- Calendar shows sidebar drafts by default on desktop unless the user has hidden them. Dropping a draft sets a tentative time. Scheduling remains explicit. The draft menu offers the same action without dragging.
- **Plan my week** happens on the calendar itself, and it is the only way to plan several posts. `planWeek` proposes places from the posting schedule and past results; the same input gives the same plan. Proposed posts are dashed and lightly dithered, say why they are where they are, and move like any post. Moving one keeps the others still, and a moved post stays until the person moves it. One bar says how many posts on how many days, what is missing with a way to fix it, and schedules. A post that cannot go out keeps its day as a planned draft with its reason. Selected drafts and series lead here through `/calendar?plan=`. Undo and `⌘Z` take back any calendar move, and a whole schedule at once. On a phone the plan is a list of days.
- **Inbox**: title Inbox, Unread default, search plus one filter popover, All, Comments, Mentions, Messages, Reviews. One list beside the open conversation; narrow screens show one at a time. Reply or Done opens the next one, and Undo replaces confirmation. Per-account collection problems sit behind one Collection issues control in the header, never one banner per account. A feature the owner turned off is not an issue.
- **Create** opens one Scratchpad for working notes, attributed inspiration and existing drafts. Notes are a wall below one capture field: Enter saves a note behind the field, which stays ready for the next. One control picks Notes, Sources or Drafts. **Write post** is the only verb from a note to a post, and it opens the note beside the post with its accounts. Creating the draft copies the text and pictures, then opens the composer. The shell's quick note (`QUICK_NOTE_SHORTCUT`) saves from any page. Edits autosave with revision checks. Writing help can suggest a change before an account is connected. Applying a suggestion and teaching a voice from a correction are separate choices. **Plan my week** opens the calendar. Saved sources are never offered as posts. Editors can also place undated work in Calendar and return to it in Create. Save before generating. Keep source excerpts separate from publishable text. The shell owns one builder so generation survives navigation; from Create it opens as a page at `/ideate?build=new`. Scheduling remains explicit.
- **Studio** leads with its four tools as pictures of what they make, then one row of recent work from the server and this device, then the library shown by its content. Files dropped anywhere on the page choose their tool under the pointer. A workspace with no work gets starter templates in the same row. Editing a voice opens a panel beside the list.
- **Analytics**: three measure cards (views, engagement, followers) in their own chart colours select what one full-width dithered chart shows, in total or stacked by network. Pointing at a day names its value and the posts behind it. Below: audience by network, a profile of up to three networks on the numbers they all measured, and the hours of the week against each account's usual result, where an hour can start a post. Then the best posts of the whole range against that account's usual result, and one comparable row per account. A network keeps one colour everywhere. A missing number is a dash with its reason, said once. No comparison or usual result appears without enough stored measurements.
- **Settings**: a rail with search beside one readable column. Below the rail's width Settings opens on its list, and each panel links back to it. Search finds single settings through `settings-search.ts`; add an entry there with each new setting, and its `target` id is what the page lands on. Build panels from `SettingGroup`, `SettingRow` and `SettingSwitch`: name on the left, short control at the end of the row, hairlines and no boxes. Groups are You, the workspace, Organization and Instance, and only for people who can use them. Accounts is its own destination. Theme shows every assignable theme as one grid that applies on click; the app is the preview. Admins open Theme Studio (`/themes`), a standalone page with no sidebar, to build custom themes, set the organization default, and pick each workspace's theme. Search and filters appear only when a list is long enough to need them.
