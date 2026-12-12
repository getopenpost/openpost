export const browserExtensions = [
  {
    slug: "youtube-localizer",
    name: "YouTube Localizer",
    title: "YouTube Localizer browser extension - OpenPost",
    description:
      "Translate video titles, descriptions and thumbnail text in YouTube Studio. Use the browser extension to generate thumbnails from reference images.",
    headline: "Make your videos work in more languages.",
    repository: "https://github.com/getopenpost/youtube-localizer",
    chromeStoreUrl: "https://chromewebstore.google.com/detail/gblknofeccibdadogbplgcokneofgcdo",
    screenshot: "/assets/marketing/extensions/youtube-localizer-745a10444f66.webp",
    screenshotAlt:
      "YouTube Localizer’s Generate button beside a real video thumbnail in YouTube Studio",
    screenshotWidth: 950,
    screenshotHeight: 510,
    screenshotCaption: "Generate a thumbnail directly from YouTube Studio.",
    screenshots: [
      {
        src: "/assets/marketing/extensions/youtube-localizer-settings-light-4375ddc0c5ef.png",
        alt: "YouTube Localizer settings with text and image provider controls",
        caption: "Connect your translation and thumbnail providers.",
        width: 1280,
        height: 1061,
      },
      {
        src: "/assets/marketing/extensions/youtube-localizer-settings-advanced-6fac8c6ee1ff.png",
        alt: "YouTube Localizer advanced settings",
        caption: "Set image quality and a per-batch request limit.",
        width: 1280,
        height: 1287,
      },
    ],
    tone: "lilac",
    benefits: [
      {
        title: "Fill in missing translations",
        text: "Localize several videos at once. The extension saves missing translations and leaves existing ones untouched.",
      },
      {
        title: "Make your next thumbnail",
        text: "Generate thumbnails with Fal using optional face, brand or style references. Download the results or use them as the starting point for translations.",
      },
      {
        title: "Reuse generated images",
        text: "The extension prepares each thumbnail background once and adds translated text locally for each language. Retries reuse saved results.",
      },
    ],
    setup: [
      "Open the extension’s Settings and enter your API keys for your text provider and Fal.",
      "Choose your target languages and whether to translate titles, descriptions or thumbnail text.",
      "Set YouTube Studio to English. On the Content page, select your videos and click Localize.",
      "Wait for confirmation, then retry any items the extension couldn’t save.",
    ],
    cost: "The extension is free. AI requests use your API keys and may incur provider charges.",
    privacy:
      "YouTube Localizer works with your signed-in YouTube Studio session. It has no OpenPost account, backend, analytics or advertising tracking.",
    privacyUpdated: "12 October 2026",
    privacySections: [
      {
        title: "Data and providers",
        text: "Selected video titles, descriptions, thumbnails, reference images, language coverage and channel/video identifiers are used to find missing translations and save your results. When you request generation, relevant text and images go directly to your chosen text provider or Fal. API keys authenticate those requests. Your Google password and YouTube session credentials are not sent to AI providers. Providers handle submitted data under their own policies.",
      },
      {
        title: "Your data and deletion",
        text: "Settings, job history, references and generated images stay in local extension storage. API keys are session-only unless you choose to remember them. You can forget saved keys in Settings; uninstalling removes extension storage. Uninstalling does not delete downloaded files, provider-held data or translations already saved to YouTube. Exported backups omit provider keys and account bindings.",
      },
      {
        title: "Data use",
        text: "Data is used only for requested localization and thumbnail generation. It is not sold or used for advertising or credit decisions. Linked websites have their own privacy policies. Use the contact link below for questions; do not include keys or private video data in public issues.",
      },
    ],
  },
  {
    slug: "feed-limiter",
    name: "Feed Limiter",
    title: "Feed Limiter browser extension - OpenPost",
    description:
      "Pause feeds and set time limits on X, YouTube, Instagram, TikTok, LinkedIn, Facebook, Reddit, Threads, Bluesky and Pinterest with one browser extension.",
    headline: "Less scrolling. Keep the useful parts.",
    repository: "https://github.com/getopenpost/feed-limiter",
    chromeStoreUrl: "https://chromewebstore.google.com/detail/ckiajdbokbecejpammackpihhojjdbke",
    screenshot: "/assets/marketing/extensions/x-timeline-blocker-08db3f799836.webp",
    screenshotAlt:
      "A five-minute timer replaces the X feed below the post composer in a sample preview",
    screenshotWidth: 1280,
    screenshotHeight: 800,
    screenshotCaption:
      "An earlier version of Feed Limiter in OpenPost’s X preview with sample data.",
    screenshots: [
      {
        src: "/assets/marketing/extensions/feed-limiter-885e055990fe.png",
        alt: "Feed Limiter settings for YouTube feeds and distractions",
        caption: "Example settings for YouTube recommendations, Shorts and comments.",
        width: 1280,
        height: 800,
      },
      {
        src: "/assets/marketing/extensions/feed-limiter-shared-limits-4caa485f92d5.png",
        alt: "Shared allowance and allowed-hours settings",
        caption: "Example schedule with 20 minutes a day between noon and 1 pm on weekdays.",
        width: 1280,
        height: 800,
      },
    ],
    tone: "blue",
    benefits: [
      {
        title: "Start with feeds paused",
        text: "By default, you get five minutes per hour on each site. The clock starts when you choose to browse. Pause your session to save unused time.",
      },
      {
        title: "Choose what to hide",
        text: "Limit any combination of YouTube Home, Shorts and Subscriptions. You can also hide suggested videos, comments and live chat.",
      },
      {
        title: "Keep posting",
        text: "Direct posts, search, messages and creation tools stay available where sites separate them from feeds. Limits apply only to desktop websites.",
      },
    ],
    setup: [
      "Open Settings and choose a time limit for each site. Limits can reset hourly, every two hours or daily.",
      "Optionally, set a shared limit across sites and choose allowed days and hours.",
      "Open a supported site and choose Browse feed to start a session.",
    ],
    cost: "Free. No extension account, subscription or API keys needed.",
    privacy:
      "Feed Limiter runs in your browser. It has no account, OpenPost backend, analytics or advertising tracking.",
    privacyUpdated: "12 October 2026",
    privacySections: [
      {
        title: "Data handled locally",
        text: "The extension reads supported page URLs and structure to identify and pause feeds. Settings, schedules, allowances and timers stay in your browser. It does not keep a browsing-history list or send page content, URLs or activity to OpenPost or another server.",
      },
      {
        title: "Your data and deletion",
        text: "Change preferences in Settings or uninstall the extension to remove its stored data. Browser and device backups are managed separately by your browser and operating system.",
      },
      {
        title: "Data use",
        text: "Data is used only to apply your feed limits. It is not sold or used for advertising or credit decisions. Linked websites have their own privacy policies. Use the contact link below for questions; do not include private browsing data in public issues.",
      },
    ],
  },
];
