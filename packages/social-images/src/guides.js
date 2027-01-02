import { comparisonGuides } from "./comparisons.js";
import { crossPostingGuide, crossPostingPairs } from "./cross-posting.js";

// Shared by the route manifest and the rendered guides so titles and answers stay together.
export const marketingGuides = [
  {
    slug: "best-social-media-tools-for-solo-founders",
    thumbnail: "post-preview-generator",
    reviewedAt: "2026-10-22",
    pageTitle: "Best social media tools for solo founders - OpenPost",
    question: "What are the best social media tools for solo founders?",
    socialDescription:
      "Compare Buffer, OpenPost, Postiz, and FeedHive against your publishing workflow, account needs, plan limits, and self-hosting costs.",
    answer:
      "Pick Buffer to queue finished posts, or FeedHive for AI drafts and team approvals. Pick OpenPost if you make graphics, clips, and per-network posts yourself, or Postiz if you want to self-host.",
    sections: [
      {
        title: "Start with the part of posting that slows you down",
        text: "Posting two product updates a week isn’t the same job as answering messages all day.",
        items: [
          "Finished posts ready to queue: Buffer gives you a queue, calendar, and per-network preview.",
          "Posts made from product work: OpenPost combines writing, media editing, per-network versions, and automation.",
          "Self-hosting: compare OpenPost and Postiz, including provider setup and upkeep.",
          "AI drafts and approvals: compare FeedHive’s approvals, AI credits, and automation.",
        ],
      },
      {
        title: "FeedHive pairs AI drafting with approvals, priced in euros",
        text: "FeedHive bundles AI writing, image generation, approvals, and automation, priced in euros by accounts, scheduled posts, and AI credits.",
        items: [
          "Creator is €15/month billed yearly (€180/year): 4 social accounts, 30 scheduled posts, a 14-day scheduling window, and 2.5K AI credits/month before temporary promotions. Higher plans raise those limits.",
          "Lists AI performance prediction, approvals, workflow automations, webhooks, and a REST API. Check which plan includes each.",
          "Documents MCP access (Claude, ChatGPT) and a CLI. Confirm the plan and permissions needed first.",
          "Has a 7-day free trial to test whether the credit cap and 14-day window fit your week.",
        ],
      },
      {
        title: "Add up accounts, AI credits, and self-hosting upkeep",
        text: "Count your accounts and people against real plan limits. Self-hosting drops the subscription, while you still pay for a server, backups, media storage, provider access, and upkeep. Credit-metered tools like FeedHive also tie drafting volume to your plan.",
      },
    ],
    sources: [
      {
        label: "Buffer scheduling documentation",
        href: "https://support.buffer.com/en-us/articles/scheduling-posts-4Qdld7giAZ",
      },
      {
        label: "Postiz introduction",
        href: "https://docs.postiz.com/general/introduction",
      },
      {
        label: "FeedHive plans, prices, and limits",
        href: "https://www.feedhive.com/pricing",
      },
      {
        label: "FeedHive MCP server",
        href: "https://docs.feedhive.com/mcp",
      },
      { label: "FeedHive CLI", href: "https://docs.feedhive.com/cli" },
      {
        label: "FeedHive approval workflow",
        href: "https://docs.feedhive.com/workspace-management/approval-workflow-for-feedhive-teams",
      },
    ],
    next: { label: "See OpenPost’s features", href: "/#features" },
  },
  {
    slug: "turn-product-updates-into-social-media-posts",
    thumbnail: "thread-splitter",
    reviewedAt: "2026-09-05",
    pageTitle: "Turn product updates into social media posts - OpenPost",
    question: "How do I turn product updates into social media posts?",
    socialDescription:
      "Turn one verified product update into destination-specific social posts, with separate text, media, and calls to action.",
    answer:
      "Write one plain note on what shipped and who gets it, then reshape it for each network instead of copy-pasting. OpenPost keeps every network’s text and media under one draft, with AI optional and final edits yours.",
    sections: [
      {
        title: "Pull the real details before you open the composer",
        text: "List what changed, who has access, where to find it, and any limits, plus a screenshot or short recording. That gives you, or an AI draft, real specifics.",
      },
      {
        title: "Turn a release note into a post for each network",
        text: "Say Billing now exports invoices as CSV. Source note: “You can now export invoices as CSV from Billing. Choose a date range, download the file, and open it in your spreadsheet. Available to workspace admins.”",
        items: [
          "Short post: “Invoice CSV export is live. Workspace admins can pick a date range in Billing and download a spreadsheet file.”",
          "LinkedIn: “Need invoice data in a spreadsheet? Workspace admins can now export a CSV from Billing. Pick a date range, download the file, and open it. Screenshot below shows where to find it.”",
          "Video: record the export so the output stays readable.",
          "Verify access limits, factual accuracy, and working links on every version.",
        ],
      },
      {
        title: "Keep every network’s version on the same draft",
        text: "Pick your accounts in OpenPost and edit the words and media per network so everything stays under one draft. Buffer’s AI Assistant is another option for rewriting existing text.",
      },
    ],
    sources: [
      {
        label: "OpenPost product and workflow",
        href: "https://github.com/getopenpost/openpost/blob/main/PRODUCT.md",
      },
      { label: "Buffer AI Assistant", href: "https://buffer.com/ai-assistant" },
    ],
    next: { label: "See how OpenPost works", href: "/#features" },
  },
  {
    slug: "schedule-social-media-posts-on-multiple-platforms",
    thumbnail: "best-time-to-post-calculator",
    reviewedAt: "2026-09-05",
    pageTitle: "Schedule social media posts on multiple platforms - OpenPost",
    question: "How do I schedule social media posts on multiple platforms?",
    socialDescription:
      "Schedule one source idea across several platforms while checking account permissions, media rules, timezones, and partial failures.",
    answer:
      "Connect the exact accounts and formats you use, then adjust text, media, and timing per network before queuing. OpenPost keeps those versions on one calendar and shows delivery and retry status for each network.",
    sections: [
      {
        title: "Verify your account type and format before you build a calendar",
        text: "A logo on a pricing page doesn’t mean every account type or format publishes directly. On Instagram, direct publishing depends on both. Check every network you plan to use.",
      },
      {
        title: "Check every network’s copy, media, and timezone before queuing",
        text: "Pick your accounts in OpenPost, write the base draft, and check each network’s version and time slot before scheduling.",
        items: [
          "Confirm timezone and date, especially around daylight saving changes.",
          "Check that images and videos match each network’s rules.",
          "Send a small test post before scheduling a launch.",
          "After publish, inspect the live post alongside the recorded outcome.",
        ],
      },
      {
        title: "Know what happens when one network fails mid-publish",
        text: "One network can fail while others go live. Check what published before retrying so you don’t double-post. OpenPost shows publishing and retry state, though provider capabilities and readiness vary. Buffer’s scheduling guide documents its queue and custom-time workflow to compare.",
      },
    ],
    sources: [
      {
        label: "OpenPost provider readiness",
        href: "https://openpo.st/docs/self-hosting/maintenance",
      },
      {
        label: "Buffer scheduling documentation",
        href: "https://support.buffer.com/en-us/articles/scheduling-posts-4Qdld7giAZ",
      },
    ],
    next: { label: "Check supported networks", href: "/platforms" },
  },
  crossPostingGuide,
  {
    slug: "moving-from-tweet-hunter",
    thumbnail: "best-time-to-post-calculator",
    reviewedAt: "2027-01-02",
    pageTitle: "Moving from Tweet Hunter: what to save before it closes - OpenPost",
    question: "Tweet Hunter is closing. What should I save, and where do I go?",
    socialDescription:
      "Tweet Hunter closes on 31 January 2027. What to export, which scheduled posts to copy by hand, and what OpenPost does and does not replace.",
    answer:
      "Tweet Hunter closes on 31 January 2027. Export your drafts and published posts before then, and copy out every post scheduled for February or later, because those can’t be exported and won’t go out.",
    sections: [
      {
        title: "Save these before 31 January",
        text: "Tweet Hunter deletes accounts and data by the end of February 2027. Export before it closes, even if you haven’t picked a new tool yet.",
        items: [
          "Use Export as CSV on the Drafts page, the Published page, your saved tweets and your lists.",
          "Copy scheduled posts by hand. There is no export for them.",
          "Keep pictures and videos in a folder of their own if you don’t have the originals.",
        ],
      },
      {
        title: "Know what happens to your plan and your queue",
        text: "These are Tweet Hunter’s own answers from its help center.",
        items: [
          "Posts scheduled for 31 January or before go out as usual. Later ones are not published.",
          "Writing, scheduling, auto-retweet and analytics work until that day. Auto-DM already stopped on 31 December 2026.",
          "You get your money back for paid days after 31 January, on the card you used. You don’t have to ask.",
          "Support stays open until the end of February 2027.",
        ],
      },
      {
        title: "What OpenPost takes over",
        text: "If you mostly wrote, scheduled and reposted, OpenPost covers it, on X and on your other networks.",
        table: {
          caption: "From Tweet Hunter to OpenPost",
          columns: ["In Tweet Hunter", "In OpenPost"],
          rows: [
            ["Posts and threads on a schedule", "Yes, with weekly posting times and a calendar"],
            [
              "Auto-retweet",
              "Yes. Repost your own post after a delay, or once it has enough likes",
            ],
            [
              "Post to LinkedIn through Taplio",
              "Yes, directly, with a version of the text for each network",
            ],
            [
              "Analytics",
              "Yes. For X it is off until you turn it on, because reading from X uses your budget",
            ],
            ["Saved tweets", "Partly. Keep links and excerpts in Ideas, one at a time"],
          ],
        },
      },
      {
        title: "What OpenPost doesn’t replace",
        text: "If one of these is why you paid for Tweet Hunter, look for another tool.",
        items: [
          "There is no library of other people’s tweets to search.",
          "There are no automatic DMs on X.",
          "There are no lists of people to follow up with.",
          "It can’t import Tweet Hunter’s CSV files. You paste the drafts you still want.",
        ],
      },
      {
        title: "Make the move",
        text: "You don’t need everything from the old account. The posts that still have to go out are enough to start.",
        items: [
          "Connect X in OpenPost, and your other accounts if you have them.",
          "Set the times you usually post.",
          "Paste the posts planned for February and later, and schedule them. If you move a January post too, delete it in Tweet Hunter, or it goes out twice.",
          "Turn on a repost rule if you used auto-retweet.",
        ],
        links: [
          { label: "Connect an account", href: "https://openpo.st/docs/guides/accounts" },
          { label: "Schedule posts", href: "https://openpo.st/docs/guides/scheduling" },
          { label: "Repost automatically", href: "https://openpo.st/docs/workflows/reposts" },
        ],
      },
    ],
    sources: [
      {
        label: "Tweet Hunter: closing date, exports and refunds",
        href: "https://intercom.help/tweethunter/en/articles/19020141-tweethunter-is-closing-what-you-need-to-know",
      },
      {
        label: "Tweet Hunter: auto-retweet and posting to LinkedIn",
        href: "https://intercom.help/tweethunter/en/articles/10096945-tweet-hunter-advanced-options",
      },
      { label: "OpenPost: reposts", href: "https://openpo.st/docs/workflows/runs#reposts" },
      { label: "OpenPost: ideas", href: "https://openpo.st/docs/guides/ideas" },
    ],
    next: { label: "See OpenPost pricing", href: "/pricing" },
  },
  ...comparisonGuides,
  ...crossPostingPairs,
];
