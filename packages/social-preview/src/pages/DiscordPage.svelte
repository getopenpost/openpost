<script lang="ts">
  import "../brand-accents.css";
  import AtSign from "@lucide/svelte/icons/at-sign";
  import Bell from "@lucide/svelte/icons/bell";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import Hash from "@lucide/svelte/icons/hash";
  import Mic from "@lucide/svelte/icons/mic";
  import Plus from "@lucide/svelte/icons/plus";
  import Search from "@lucide/svelte/icons/search";
  import Settings from "@lucide/svelte/icons/settings";
  import Users from "@lucide/svelte/icons/users";
  import PlatformGlyph from "../PlatformGlyph.svelte";
  import PreviewAvatar from "../PreviewAvatar.svelte";
  import SocialPreview from "../SocialPreview.svelte";
  import VerifiedBadge from "../VerifiedBadge.svelte";
  import { navItem, followRow } from "./PageChrome.svelte";
  import "./page-shell.css";
  import type { PageShellProps } from "./types";

  let { model, scheme }: PageShellProps = $props();
  const handle = $derived(model.identity.handle.replace(/^@/u, ""));
</script>

<div class="discord-page">
  <aside class="server-rail">
    <div class="discord-home">
      <PlatformGlyph platform="discord" label="Discord" />
    </div>
    {#each ["OP", "DS", "UI", "+"] as server (server)}<span>{server}</span>{/each}
  </aside>
  <aside class="channel-rail">
    <header><strong>OpenPost</strong><ChevronDown /></header>
    <span>TEXT CHANNELS</span>
    {@render navItem("hash", "general", true)}
    {@render navItem("hash", "content")}
    {@render navItem("hash", "social")}
    <span>VOICE CHANNELS</span>
    {@render navItem("message", "Lounge")}
    <div class="discord-user">
      <PreviewAvatar identity={model.identity} size={34} />
      <span
        ><span class="identity-name"
          ><strong>{handle}</strong>{#if model.identity.verified}<VerifiedBadge
              platform={model.platform}
            />{/if}</span
        ><small>Online</small></span
      >
      <Mic />
      <Settings />
    </div>
  </aside>
  <section class="discord-chat">
    <header>
      <Hash /><strong>general</strong><span>OpenPost community chat</span>
      <div><Bell /><Users /><Search /></div>
    </header>
    <div class="chat-history">
      <div class="channel-welcome">
        <Hash />
        <h2>Welcome to #general!</h2>
        <p>This is the start of the #general channel.</p>
      </div>
      <SocialPreview {model} {scheme} />
    </div>
    <div class="message-box">
      <Plus /><span>Message #general</span><span>GIF</span><AtSign />
    </div>
  </section>
  <aside class="member-rail">
    <span>MEMBERS</span>
    {@render followRow("OpenPost", "Creator", "var(--openpost-preview-accent-discord)")}
    {@render followRow("Maya", "Online", "#7c3aed")}
    {@render followRow("Ari", "Online", "#db2777")}
    {@render followRow("OpenPost Image Editor Bot", "BOT", "#0f766e")}
  </aside>
</div>

<style>
  .discord-page {
    width: 100%;
    min-height: 100dvh;
  }

  .discord-page {
    display: grid;
    grid-template-columns: 4.5rem 15rem minmax(0, 1fr) 15rem;
    background: var(--page-surface);
  }

  .server-rail {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.55rem;
    background: light-dark(#e3e5e8, #1e1f22);
    padding-top: 0.75rem;
  }

  .server-rail > div,
  .server-rail > span {
    display: grid;
    width: 3rem;
    height: 3rem;
    place-items: center;
    border-radius: 50%;
    background: var(--page-surface);
    color: #dbdee1;
    font-size: 0.72rem;
    font-weight: 700;
  }

  .server-rail .discord-home {
    background: var(--openpost-preview-accent-discord);
    color: #fff;
  }

  .discord-home :global(svg) {
    width: 1.6rem;
    height: 1.6rem;
  }

  .channel-rail {
    position: relative;
    background: var(--page-soft);
    color: #949ba4;
    padding: 0.75rem 0.5rem;
  }

  .channel-rail > header {
    display: flex;
    min-height: 2.75rem;
    align-items: center;
    justify-content: space-between;
    margin: -0.75rem -0.5rem 0.8rem;
    border-bottom: 1px solid var(--page-border);
    padding: 0 1rem;
    color: var(--page-fg);
    box-shadow: 0 1px 2px rgb(0 0 0 / 20%);
  }

  .channel-rail > header :global(svg) {
    width: 1rem;
    height: 1rem;
  }

  .channel-rail > span,
  .member-rail > span {
    display: block;
    padding: 0.65rem 0.5rem 0.25rem;
    font-size: 0.62rem;
    font-weight: 700;
  }

  .channel-rail :global(.nav-item) {
    min-height: 2rem;
    gap: 0.45rem;
    border-radius: 0.25rem;
    padding-inline: 0.5rem;
    font-size: 0.83rem;
  }

  .channel-rail :global(.nav-item.active) {
    background: #404249;
    color: #fff;
  }

  .channel-rail :global(.nav-item > span) {
    width: 1.1rem;
  }

  .channel-rail :global(.nav-item svg) {
    width: 1rem;
    height: 1rem;
  }

  .discord-user {
    position: absolute;
    right: 0;
    bottom: 0;
    left: 0;
    display: flex;
    align-items: center;
    gap: 0.45rem;
    background: #232428;
    padding: 0.45rem 0.5rem;
  }

  .discord-user > span {
    display: grid;
    min-width: 0;
  }

  .discord-user strong {
    font-size: 0.72rem;
  }

  .discord-user small {
    font-size: 0.62rem;
  }

  .discord-user > :global(svg) {
    width: 0.95rem;
    height: 0.95rem;
  }

  .discord-chat {
    position: relative;
    display: grid;
    grid-template-rows: 3rem minmax(0, 1fr) auto;
    min-width: 0;
  }

  .discord-chat > header {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    border-bottom: 1px solid light-dark(#e3e5e8, #3f4147);
    padding: 0 1rem;
    box-shadow: 0 1px 2px rgb(0 0 0 / 18%);
  }

  .discord-chat > header :global(svg) {
    width: 1.25rem;
    height: 1.25rem;
    color: var(--page-muted);
  }

  .discord-chat > header strong {
    font-size: 1rem;
    font-weight: 600;
  }

  .discord-chat > header span {
    border-left: 1px solid #4e5058;
    color: var(--page-muted);
    padding-left: 0.75rem;
    font-size: 0.875rem;
  }

  .discord-chat > header > div {
    display: flex;
    gap: 0.9rem;
    margin-left: auto;
    color: var(--page-muted);
  }

  .discord-chat > header > div :global(svg) {
    width: 1rem;
    height: 1rem;
  }

  .chat-history {
    display: grid;
    align-content: end;
    overflow: hidden;
    padding-bottom: 1rem;
  }

  .channel-welcome {
    padding: 2rem 1rem 1.5rem;
  }

  .channel-welcome > :global(svg) {
    width: 3rem;
    height: 3rem;
    border-radius: 50%;
    background: #41434a;
    padding: 0.7rem;
  }

  .channel-welcome h2 {
    margin: 0.65rem 0 0;
    font-size: 1.6rem;
  }

  .channel-welcome p {
    margin: 0.25rem 0 0;
    color: var(--page-muted);
    font-size: 0.78rem;
  }

  .chat-history :global(.social-preview) {
    place-items: stretch;
  }

  .chat-history :global(.discord-preview) {
    width: 100%;
    max-width: none;
  }

  .message-box {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto auto;
    align-items: center;
    gap: 0.7rem;
    min-height: 2.8rem;
    margin: 0 1rem 1.5rem;
    border-radius: 0.5rem;
    background: light-dark(#ebebed, #383a40);
    color: var(--page-muted);
    padding: 0 0.8rem;
    font-size: 0.875rem;
  }

  .message-box :global(svg) {
    width: 1.1rem;
    height: 1.1rem;
  }

  .member-rail {
    background: var(--page-soft);
  }

  .member-rail :global(.follow-row) {
    padding: 0.35rem 0.75rem;
  }

  .member-rail :global(.follow-row > i) {
    width: 2rem;
    height: 2rem;
  }

  .member-rail :global(.follow-row > b) {
    display: none;
  }

  @container social-page (max-width: 68rem) {
    .discord-page {
      grid-template-columns: 4.5rem 13rem minmax(0, 1fr);
    }

    .member-rail {
      display: none;
    }
  }

  @container social-page (max-width: 52rem) {
    .discord-page {
      grid-template-columns: 4.25rem minmax(0, 1fr);
    }

    .channel-rail {
      display: none;
    }
  }

  @container social-page (max-width: 40rem) {
    .discord-page {
      display: block;
    }

    .server-rail {
      display: none;
    }

    .discord-chat {
      min-height: 100dvh;
    }
  }

  :global(.preview-page[data-preview-shell="discord"]) {
    --page-bg: light-dark(#fff, #313338);
    --page-surface: var(--page-bg);
    --page-fg: light-dark(#313338, #f2f3f5);
    --page-muted: light-dark(#5c5e66, #b5bac1);
    --page-border: light-dark(#e3e5e8, #26272d);
    --page-soft: light-dark(#f2f3f5, #2b2d31);
    font-family: "gg sans", "Noto Sans", "Helvetica Neue", Helvetica, Arial, sans-serif;
  }
</style>
