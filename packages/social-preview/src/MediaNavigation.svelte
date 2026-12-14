<script lang="ts">
  import { previewLabels } from "./labels";
  import ChevronLeft from "@lucide/svelte/icons/chevron-left";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  const t = previewLabels();

  interface Props {
    index: number;
    count: number;
    vertical?: boolean;
    onselect: (index: number) => void;
  }

  let { index, count, vertical = false, onselect }: Props = $props();
  const buttonClass = $derived(vertical ? "media-nav" : "carousel-button");
</script>

{#if count > 1}
  {#if vertical || index > 0}
    <button
      type="button"
      class={[buttonClass, "previous"]}
      aria-label={t().previousMedia}
      disabled={index === 0}
      onclick={() => onselect(index - 1)}
    >
      <ChevronLeft />
    </button>
  {/if}
  {#if vertical || index < count - 1}
    <button
      type="button"
      class={[buttonClass, "next"]}
      aria-label={t().nextMedia}
      disabled={index === count - 1}
      onclick={() => onselect(index + 1)}
    >
      <ChevronRight />
    </button>
  {/if}
{/if}

<style>
  .media-nav,
  .carousel-button {
    --media-nav-offset: 0.4rem;
    position: absolute;
    z-index: 3;
    top: 50%;
    display: grid;
    width: 2.75rem;
    height: 2.75rem;
    translate: 0 -50%;
    place-items: center;
    border: 0;
    border-radius: 50%;
    background: rgb(0 0 0 / 40%);
    color: white;
    cursor: pointer;
  }

  .media-nav.previous,
  .carousel-button.previous {
    left: var(--media-nav-offset);
  }

  .media-nav.next,
  .carousel-button.next {
    right: var(--media-nav-offset);
  }

  .media-nav:disabled {
    opacity: 0;
    pointer-events: none;
  }

  .media-nav:focus-visible,
  .carousel-button:focus-visible {
    outline: 2px solid white;
    outline-offset: 2px;
  }

  .carousel-button {
    --media-nav-offset: 0.6rem;
    width: 2.5rem;
    height: 2.5rem;
    background: rgb(255 255 255 / 88%);
    color: #161616;
  }

  .carousel-button:focus-visible {
    outline-color: var(--openpost-preview-accent-instagram);
  }

  .carousel-button :global(svg) {
    width: 1.2rem;
    height: 1.2rem;
  }

  @media (pointer: coarse) {
    .carousel-button {
      width: 2.75rem;
      height: 2.75rem;
    }
  }
</style>
