const freeEditorCosts = {
  title: "Both editors are free in your browser, with no account or watermark",
  text: "OpenPost’s local Image Editor and Video Editor are free to use and export, with files staying on your device. Hosted storage, connected accounts, and scheduled publishing are separate paid plans; no subscription is required for local edits.",
};

const editorSources = [
  { label: "OpenPost free editor scope", href: "https://github.com/getopenpost/openpost#readme" },
  { label: "OpenPost free tools", href: "https://openpo.st/tools" },
];

export const creativeComparisons = [
  {
    slug: "openpost-vs-photoshop",
    comparison: {
      name: "Photoshop",
      logo: "/assets/logos/comparisons/photoshop.svg",
      category: "Images",
      toolHref: "/tools/social-media-image-editor",
      toolLabel: "Try the free Image Editor",
    },
    reviewedAt: "2026-10-04",
    question: "OpenPost vs Photoshop: social images or deep photo editing?",
    socialDescription:
      "Compare OpenPost's free browser editor for social media images with Photoshop's advanced photo editing, retouching, and compositing workflow.",
    answer:
      "Pick Photoshop for precise selections, retouching, and layered photo composites. Pick OpenPost’s free Image Editor for browser social graphics, carousels, and thumbnails with no subscription.",
    sections: [
      {
        title: "Photoshop wins for retouching, masks, and layered photo work",
        text: "Photoshop provides advanced selections, masks, adjustment layers, and generative editing. Keep it for detailed photo work or an established Photoshop handoff.",
      },
      freeEditorCosts,
      {
        title: "Photoshop desktop starts at US$22.99 a month on an annual plan",
        text: "Adobe lists Photoshop for individuals at US$22.99/month on an annual commitment billed monthly; region, taxes, bundles, and promotions can change it. Adobe also has a free mobile app with paid features; this compares desktop.",
        table: {
          caption: "Image editing costs",
          columns: ["Tool", "Cost", "Scope"],
          rows: [
            ["OpenPost local Image Editor", "$0", "Browser editing and export"],
            [
              "Photoshop desktop",
              "US$22.99/month, annual commitment",
              "Adobe individual subscription",
            ],
          ],
        },
      },
      {
        title: "OpenPost wins for social graphics without installing Adobe",
        text: "Use OpenPost in your browser for text, shapes, images, and reusable carousel layouts. It doesn’t promise Photoshop document interchange, print color workflows, or pro retouching parity.",
      },
    ],
    sources: [
      {
        label: "Photoshop features and individual pricing",
        href: "https://www.adobe.com/products/photoshop.html",
      },
      ...editorSources,
    ],
    next: { label: "Try the free Image Editor", href: "/tools/social-media-image-editor" },
  },
  {
    slug: "openpost-vs-davinci-resolve",
    comparison: {
      name: "DaVinci Resolve",
      logo: "/assets/logos/comparisons/davinci-resolve.png",
      category: "Video",
      toolHref: "/tools/social-media-video-editor",
      toolLabel: "Try the free Video Editor",
    },
    reviewedAt: "2026-10-04",
    pageTitle: "OpenPost vs DaVinci Resolve: browser clips or a full studio?",
    question: "OpenPost vs DaVinci Resolve: browser clips or a full post studio?",
    socialDescription:
      "Compare two free video editors: OpenPost for social clips finished in your browser, or DaVinci Resolve for color grading, effects, and pro audio.",
    answer:
      "Pick DaVinci Resolve for desktop color grading, Fusion effects, and Fairlight audio. Pick OpenPost to record a product clip, caption it, and export for social in your browser.",
    sections: [
      {
        title: "DaVinci Resolve wins for grading, effects, and post-production audio",
        text: "Resolve combines editing, color correction, Fusion effects, and Fairlight audio on desktop. The free edition supports many 8-bit formats up to 60 fps and Ultra HD; Studio adds more AI tools, effects, and formats.",
      },
      freeEditorCosts,
      {
        title: "Both start free, and Resolve Studio is a US$295 purchase",
        text: "Blackmagic offers DaVinci Resolve free and sells Studio for US$295 as a one-time purchase rather than a monthly subscription. Cloud collaboration and third-party assets can cost extra.",
        table: {
          caption: "Video editing costs",
          columns: ["Tool", "Cost", "Scope"],
          rows: [
            ["OpenPost local Video Editor", "$0", "Browser recording, editing and export"],
            ["DaVinci Resolve", "$0", "Free desktop edition"],
            ["DaVinci Resolve Studio", "US$295 purchase", "Paid desktop edition"],
          ],
        },
      },
      {
        title: "OpenPost wins for quick product recordings and captioned clips",
        text: "OpenPost puts recording, a multitrack timeline, captions, and social formats in your browser. Decoding and export depend on your device and browser codecs, so long projects or heavy camera formats still fit desktop. No Fusion, Fairlight, pro grading, or Resolve project interchange.",
      },
    ],
    sources: [
      {
        label: "DaVinci Resolve editions, formats and price",
        href: "https://www.blackmagicdesign.com/products/davinciresolve",
      },
      ...editorSources,
    ],
    next: { label: "Try the free Video Editor", href: "/tools/social-media-video-editor" },
  },
  {
    slug: "openpost-vs-premiere-pro",
    comparison: {
      name: "Premiere Pro",
      logo: "/assets/logos/comparisons/premiere-pro.svg",
      category: "Video",
      toolHref: "/tools/social-media-video-editor",
      toolLabel: "Try the free Video Editor",
    },
    reviewedAt: "2026-10-04",
    pageTitle: "OpenPost vs Premiere Pro: quick edits or pro production?",
    question: "OpenPost vs Premiere Pro: quick social edits or professional production?",
    socialDescription:
      "Compare OpenPost's free browser video editor for social clips with Adobe Premiere's desktop production tools, collaboration, and subscription.",
    answer:
      "Pick Adobe Premiere (often called Premiere Pro) for Adobe project handoffs, Frame.io, and desktop production tools. Pick OpenPost’s free Video Editor to record a walkthrough, trim it, add captions, and export in your browser.",
    sections: [
      {
        title: "Premiere Pro wins for Adobe pipelines and editable project handoffs",
        text: "Premiere offers text-based editing, advanced color and audio tools, effects, and Frame.io integration. Keep it for an Adobe pipeline or whenever another editor needs an editable Premiere project file.",
      },
      freeEditorCosts,
      {
        title: "Premiere desktop starts at US$22.99 a month for new subscribers",
        text: "Adobe lists Premiere at US$22.99/month for new individual subscribers in year one on an annual commitment billed monthly; renewal rates, regional prices, taxes, cancellation terms, month-to-month plans, and Creative Cloud bundles differ. Adobe also has a free mobile editor; this compares desktop.",
        table: {
          caption: "Video editing costs",
          columns: ["Tool", "Cost", "Scope"],
          rows: [
            ["OpenPost local Video Editor", "$0", "Browser recording, editing and export"],
            [
              "Adobe Premiere desktop",
              "US$22.99/month for new subscribers in year one, annual commitment",
              "Adobe individual subscription",
            ],
          ],
        },
      },
      {
        title: "OpenPost wins for browser walkthroughs without a subscription",
        text: "OpenPost suits recording a walkthrough, trimming it, adding text or captions, and exporting a social cut with no account. Codec and export support depend on your browser and device; pro format coverage and Adobe project compatibility aren’t promised.",
      },
    ],
    sources: [
      {
        label: "Adobe Premiere features and individual pricing",
        href: "https://www.adobe.com/products/premiere.html",
      },
      ...editorSources,
    ],
    next: { label: "Try the free Video Editor", href: "/tools/social-media-video-editor" },
  },
];
