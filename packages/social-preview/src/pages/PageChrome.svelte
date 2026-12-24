<script module lang="ts">
  import AtSign from "@lucide/svelte/icons/at-sign";
  import Bell from "@lucide/svelte/icons/bell";
  import Bookmark from "@lucide/svelte/icons/bookmark";
  import Compass from "@lucide/svelte/icons/compass";
  import Hash from "@lucide/svelte/icons/hash";
  import Home from "@lucide/svelte/icons/house";
  import Menu from "@lucide/svelte/icons/menu";
  import MessageCircle from "@lucide/svelte/icons/message-circle";
  import MoreHorizontal from "@lucide/svelte/icons/ellipsis";
  import Newspaper from "@lucide/svelte/icons/newspaper";
  import PlaySquare from "@lucide/svelte/icons/play-square";
  import Plus from "@lucide/svelte/icons/plus";
  import Repeat2 from "@lucide/svelte/icons/repeat-2";
  import Search from "@lucide/svelte/icons/search";
  import Send from "@lucide/svelte/icons/send";
  import Share2 from "@lucide/svelte/icons/share-2";
  import Settings from "@lucide/svelte/icons/settings";
  import User from "@lucide/svelte/icons/user-round";
  import ThumbsUp from "@lucide/svelte/icons/thumbs-up";
  import Globe from "@lucide/svelte/icons/globe";
  import Users from "@lucide/svelte/icons/users";
  import Video from "@lucide/svelte/icons/video";
  import { platformNames } from "../model";
  import PlatformGlyph from "../PlatformGlyph.svelte";
  import PreviewAvatar from "../PreviewAvatar.svelte";
  import type { PreviewIdentity, PreviewModel, PreviewPlatformKey } from "../model";

  const navIcons = {
    home: Home,
    search: Search,
    bell: Bell,
    message: MessageCircle,
    bookmark: Bookmark,
    user: User,
    users: Users,
    settings: Settings,
    video: Video,
    play: PlaySquare,
    hash: Hash,
    at: AtSign,
    menu: Menu,
    plus: Plus,
    news: Newspaper,
    compass: Compass,
    history: Compass,
  };
  export {
    navIcon,
    navItem,
    ghostRows,
    nativeContextPost,
    followRow,
    profile,
    mobileNav,
    searchBox,
    brand,
    search,
    bottom,
  };
</script>

{#snippet navIcon(name: keyof typeof navIcons)}
  {@const Icon = navIcons[name]}
  <Icon />
{/snippet}

{#snippet navItem(name: keyof typeof navIcons, label: string, active = false)}
  <div class={["nav-item", active && "active"]}>
    <span aria-hidden="true">{@render navIcon(name)}</span>
    <strong>{label}</strong>
  </div>
{/snippet}

{#snippet ghostRows(count = 3)}
  <div class="ghost-rows" aria-hidden="true">
    {#each Array(count) as _, index (index)}
      <div class="ghost-row">
        <i></i>
        <span>
          <b></b>
          <b></b>
        </span>
      </div>
    {/each}
  </div>
{/snippet}

{#snippet nativeContextPost(name: string, text: string, tone: string, showRepost = false)}
  <article class="context-post native-context-post" aria-hidden="true">
    <header>
      <i style={`--avatar-tone: ${tone}`}>{name.slice(0, 1)}</i>
      <div><strong>{name}</strong><span>2h · <Globe /></span></div>
      <MoreHorizontal />
    </header>
    <p>{text}</p>
    <footer>
      <span><ThumbsUp /> Like</span>
      <span><MessageCircle /> Comment</span>
      {#if showRepost}
        <span><Repeat2 /> Repost</span><span><Send /> Send</span>
      {:else}
        <span><Share2 /> Share</span>
      {/if}
    </footer>
  </article>
{/snippet}

{#snippet profile(identity: PreviewIdentity, size: number)}
  <div class="profile">
    <PreviewAvatar {identity} {size} /><span
      ><strong>{identity.displayName}</strong><small><bdi dir="ltr">@{identity.handle.replace(/^@/u, "")}</bdi></small></span
    >
  </div>
{/snippet}

{#snippet followRow(name: string, account: string, tone: string)}
  <div class="follow-row" aria-hidden="true">
    <i style={`--avatar-tone: ${tone}`}>{name.slice(0, 1)}</i>
    <span><strong>{name}</strong><small><bdi dir="ltr">@{account}</bdi></small></span>
    <b>Follow</b>
  </div>
{/snippet}

{#snippet mobileNav(model: PreviewModel, layout: "standard" | "create" | "glyphs" = "standard")}
  {#if layout === "glyphs"}
    <nav class="mobile-native-nav instagram-bottom" aria-hidden="true">
      <Home /><Search /><Plus /><Video /><User />
    </nav>
  {:else}
    <nav
      aria-hidden="true"
      class="mobile-native-nav"
      aria-label={`${platformNames[model.platform]} mobile navigation`}
    >
      <span class="active"><Home /></span>
      <span><Search /></span>
      {#if layout === "create"}
        <span class="mobile-create"><Plus /></span>
      {:else}
        <span><MessageCircle /></span>
      {/if}
      <span><Bell /></span>
      <PreviewAvatar identity={model.identity} size={26} />
    </nav>
  {/if}
{/snippet}

{#snippet searchBox(label: string)}
  <div class="native-search" aria-hidden="true">
    <Search />
    <span>{label}</span>
  </div>
{/snippet}

{#snippet brand(platform: PreviewPlatformKey)}
  <div class="brand">
    <PlatformGlyph {platform} /><strong>{platformNames[platform]}</strong>
  </div>
{/snippet}

{#snippet search(label: string)}
  <div class="search" aria-hidden="true"><Search /><span>{label}</span></div>
{/snippet}

{#snippet bottom()}
  <div class="bottom" aria-hidden="true">
    <Home /><Search /><Plus /><Bell /><User />
  </div>
{/snippet}

<style>
  .mobile-native-nav {
    display: none;
  }

  .nav-item {
    display: flex;
    min-height: 3.1rem;
    align-items: center;
    gap: 1rem;
    border-radius: 999px;
    padding: 0 0.85rem;
    color: inherit;
    font-size: 1.05rem;
  }

  .nav-item.active strong {
    font-weight: 700;
  }

  .nav-item > span {
    display: grid;
    width: 1.75rem;
    place-items: center;
  }

  .nav-item :global(svg) {
    width: 1.5rem;
    height: 1.5rem;
    stroke-width: 1.8;
  }

  .native-search {
    display: flex;
    min-width: 0;
    min-height: 2.75rem;
    align-items: center;
    gap: 0.65rem;
    border-radius: 999px;
    background: var(--page-soft, #eff3f4);
    color: var(--page-muted);
    padding: 0 1rem;
    font-size: 0.85rem;
  }

  .native-search :global(svg) {
    width: 1rem;
    height: 1rem;
  }

  :global(.preview-page .context-post) {
    display: grid;
    grid-template-columns: 2.5rem minmax(0, 1fr);
    gap: 0.65rem;
    border-bottom: 1px solid var(--page-border);
    padding: 0.8rem 1rem;
  }

  :global(.preview-page .contact-row > i),
  :global(.preview-page .context-post > i),
  .native-context-post header > i,
  .follow-row > i {
    display: grid;
    width: 2.5rem;
    height: 2.5rem;
    flex: 0 0 auto;
    place-items: center;
    border-radius: 50%;
    background: var(--avatar-tone);
    color: #fff;
    font-size: 0.78rem;
    font-style: normal;
    font-weight: 700;
  }

  :global(.preview-page .context-post header) {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: 0.3rem;
  }

  :global(.preview-page .context-post header strong) {
    font-size: 0.8rem;
  }

  :global(.preview-page .context-post header span) {
    overflow: hidden;
    color: var(--page-muted);
    font-size: 0.72rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  :global(.preview-page .context-post header svg) {
    width: 1rem;
    height: 1rem;
    margin-left: auto;
    color: var(--page-muted);
  }

  :global(.preview-page .context-post p) {
    margin: 0.2rem 0 0;
    font-size: 0.82rem;
    line-height: 1.45;
  }

  :global(.preview-page .context-post footer) {
    display: flex;
    justify-content: space-between;
    max-width: 25rem;
    margin-top: 0.65rem;
    color: var(--page-muted);
  }

  :global(.preview-page .context-post footer span) {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    font-size: 0.67rem;
  }

  :global(.preview-page .context-post footer svg) {
    width: 1rem;
    height: 1rem;
  }

  .follow-row {
    display: flex;
    min-width: 0;
    align-items: center;
    gap: 0.6rem;
    padding: 0.65rem 1rem;
  }

  .follow-row > i {
    width: 2.25rem;
    height: 2.25rem;
  }

  .follow-row > span {
    display: grid;
    min-width: 0;
  }

  .follow-row strong,
  .follow-row small {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .follow-row strong {
    font-size: 0.75rem;
  }

  .follow-row small {
    color: var(--page-muted);
    font-size: 0.66rem;
  }

  .follow-row > b {
    margin-left: auto;
    border-radius: 999px;
    background: var(--page-fg);
    color: var(--page-bg);
    padding: 0.42rem 0.75rem;
    font-size: 0.68rem;
  }

  .ghost-rows {
    display: grid;
  }

  .ghost-row {
    display: grid;
    grid-template-columns: 2.25rem minmax(0, 1fr);
    gap: 0.65rem;
    padding: 0.8rem 1rem;
  }

  .ghost-row > i {
    width: 2.25rem;
    height: 2.25rem;
    border-radius: 50%;
    background: var(--page-border);
  }

  .ghost-row > span {
    display: grid;
    align-content: center;
    gap: 0.45rem;
  }

  .ghost-row b {
    display: block;
    width: 72%;
    height: 0.45rem;
    border-radius: 999px;
    background: var(--page-border);
  }

  .ghost-row b:last-child {
    width: 48%;
    opacity: 0.72;
  }

  .native-context-post {
    display: block;
  }

  .native-context-post header {
    gap: 0.65rem;
  }

  .native-context-post header > div {
    min-width: 0;
  }

  .native-context-post header strong {
    display: block;
  }

  .native-context-post header span {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    margin-top: 0.2rem;
  }

  .native-context-post header span :global(svg) {
    width: 0.75rem;
    height: 0.75rem;
    margin: 0;
  }

  .native-context-post p {
    margin-top: 0.75rem;
  }

  .native-context-post footer {
    max-width: none;
    border-top: 1px solid var(--page-border);
    padding-top: 0.65rem;
  }

  .native-context-post footer span {
    font-weight: 600;
  }

  @container social-page (max-width: 40rem) {
    .mobile-native-nav {
      margin-top: auto;
    }

    .mobile-native-nav {
      width: 100%;
      position: sticky;
      z-index: 40;
      right: 0;
      bottom: 0;
      left: 0;
      display: grid;
      min-height: 3.65rem;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      align-items: center;
      border-top: 1px solid var(--page-border);
      background: var(--page-surface);
      color: var(--page-fg);
      padding-bottom: env(safe-area-inset-bottom);
    }

    .mobile-native-nav > span,
    .mobile-native-nav > :global(.preview-avatar) {
      display: grid;
      justify-self: center;
      place-items: center;
    }

    .mobile-native-nav :global(svg) {
      width: 1.35rem;
      height: 1.35rem;
    }

    .mobile-native-nav > span.active :global(svg) {
      fill: currentColor;
    }

    .mobile-native-nav .mobile-create {
      width: 2.3rem;
      height: 1.75rem;
      border-radius: 0.5rem;
      background: var(--page-fg);
      color: var(--page-bg);
    }
  }

  .profile {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 32px;
  }

  .profile span {
    min-width: 0;
    display: grid;
  }

  .profile strong {
    overflow-wrap: anywhere;
  }

  .profile small {
    color: var(--native-muted);
  }

  .brand {
    display: flex;
    gap: 8px;
    align-items: center;
    font-size: 22px;
    white-space: nowrap;
  }

  :global(.native-page) .brand :global(svg) {
    width: 30px;
    height: 30px;
  }

  @container social-page (max-width: 40rem) {
    .brand {
      font-size: 19px;
    }

    :global(.native-page) .brand :global(svg) {
      width: 27px;
      height: 27px;
    }
  }

  .search {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
    flex: 1;
    max-width: 600px;
    border-radius: 24px;
    background: var(--native-soft);
    color: var(--native-muted);
    min-height: 42px;
    padding: 0 18px;
  }

  .search span {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  :global(.native-page) .search :global(svg) {
    width: 19px;
    height: 19px;
  }

  .bottom {
    display: none;
  }
</style>
