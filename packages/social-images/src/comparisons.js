import planCatalog from "@openpost/plan-catalog/catalog.json" with { type: "json" };
import { creativeComparisons } from "./creative-comparisons.js";

const BYTES_PER_GIGABYTE = 1_000_000_000;

const openPostPlans = {
  title: "OpenPost charges per workspace, with every tool on every plan",
  text: "USD before tax; limits apply per workspace. Hosted signups are currently on a waitlist while remaining platform approvals finish, so check admission and account support first.",
  table: {
    caption: "OpenPost Hosted plans",
    columns: ["Plan", "Billing", "Workspaces", "Limits per workspace"],
    rows: planCatalog.plans.map((plan) => [
      plan.name,
      `$${plan.monthly_price_usd}/month or $${plan.annual_price_usd}/year`,
      String(plan.limits.workspaces),
      `${plan.limits.social_accounts} social accounts, ${plan.limits.team_members} ${plan.limits.team_members === 1 ? "person" : "people"}, ${plan.limits.scheduled_posts_monthly} scheduled posts/month, ${plan.limits.media_bytes_stored / BYTES_PER_GIGABYTE} GB storage and ${plan.limits.media_bytes_uploaded_monthly / BYTES_PER_GIGABYTE} GB uploads/month`,
    ]),
  },
  items: [
    `Every Hosted plan includes every tool. The ${planCatalog.purchase_terms.trial_days}-day trial ${planCatalog.purchase_terms.card_required ? "requires a card" : "doesn’t require a card"}; $${planCatalog.purchase_terms.due_today_usd} due at checkout when admission is open.`,
    "A scheduled post counts once across its networks and thread segments. Monthly limits reset by calendar month in UTC; provider quotas still apply.",
    "Self-hosting has no software fee; budget separately for servers, backups, storage, provider APIs, and maintenance.",
  ],
};

const openPostSources = [
  { label: "OpenPost pricing and usage limits", href: "https://openpo.st/pricing" },
  {
    label: "OpenPost admission and product scope",
    href: "https://github.com/getopenpost/openpost#readme",
  },
  { label: "OpenPost channel requirements", href: "https://openpo.st/platforms" },
];

// Review competitor facts against these official sources before changing the date.
export const comparisonGuides = [
  {
    slug: "openpost-vs-buffer",
    comparison: {
      name: "Buffer",
      logo: "/assets/logos/comparisons/buffer.svg",
      category: "Publishing",
    },
    reviewedAt: "2026-10-04",
    question: "OpenPost vs Buffer: which fits your content workflow?",
    socialDescription:
      "Compare OpenPost and Buffer on cost, account limits, content creation, and collaboration, with sourced facts and reasons to choose either tool.",
    answer:
      "Pick Buffer for a free plan, a few accounts to queue, or immediate signup while OpenPost Hosted is on a waitlist. Pick OpenPost when making graphics, clips, and per-network posts takes more time than scheduling them.",
    sections: [
      {
        title: "Buffer wins for a free tier or unlimited seats on a few accounts",
        text: "Buffer suits finished posts on a few accounts. Free starts at $0 with no subscription, and Team gives larger groups unlimited users and approvals.",
        items: [
          "Free: 3 connected channels, 1 user, 10 queued posts/channel, and a lifetime cap of 8 distinct channel connections.",
          "Includes API, MCP access, and external automations, so agent access alone isn’t a reason to switch.",
        ],
      },
      {
        title: "Buffer bills by the channel, which adds up as you grow",
        text: "USD rates for the first 10 paid channels, including channels previously used on Free; volume discounts apply past 10. Annual prices are yearly per channel.",
        table: {
          caption: "Buffer plans",
          columns: ["Plan", "Billing", "Channels", "People and scheduling"],
          rows: [
            ["Free", "$0", "3", "1 user; 10 queued posts/channel"],
            [
              "Essentials",
              "$6/channel/month or $60/channel/year",
              "Pay per connected channel",
              "1 user; paid scheduling subject to fair use",
            ],
            [
              "Team",
              "$12/channel/month or $120/channel/year",
              "Pay per connected channel",
              "Unlimited users; approvals; paid scheduling subject to fair use",
            ],
          ],
        },
        items: [
          "Five channels monthly cost $30 on Essentials and $60 on Team. Check Buffer’s calculator for larger counts and current fair-use terms.",
        ],
      },
      openPostPlans,
      {
        title: "OpenPost wins when making the post takes longer than queuing it",
        text: "OpenPost puts the Image Editor, Video Editor, Recorder, media library, and per-network drafts in one workspace. Workflows can turn releases, feeds, or API responses into drafts for review.",
        items: [
          "Self-hosting is available if you want to run your own server and handle provider setup and upkeep.",
        ],
      },
    ],
    sources: [
      {
        label: "Buffer plan prices, limits, and features",
        href: "https://support.buffer.com/articles/buffer-pricing-and-features-6pJrOPuzIt",
      },
      { label: "Buffer pricing calculator and fair-use terms", href: "https://buffer.com/pricing" },
      ...openPostSources,
      { label: "OpenPost Workflows", href: "https://openpo.st/docs/workflows" },
    ],
    next: { label: "See OpenPost pricing", href: "/pricing" },
  },
  {
    slug: "openpost-vs-postiz",
    comparison: {
      name: "Postiz",
      logo: "/assets/logos/comparisons/postiz.svg",
      category: "Publishing",
    },
    reviewedAt: "2026-10-04",
    question: "OpenPost vs Postiz: which fits your content workflow?",
    socialDescription:
      "Compare OpenPost and Postiz on Hosted plans, channel and posting limits, media workflows, and the work involved in self-hosting either one.",
    answer:
      "Pick Postiz for extra networks like Reddit, unlimited monthly posts, or immediate hosted signup while OpenPost is on a waitlist. Pick OpenPost for built-in recording, timeline video editing, and a single-container self-host setup.",
    sections: [
      {
        title: "Postiz wins on extra networks and unlimited monthly posts",
        text: "Postiz lists networks beyond OpenPost, including Reddit, with per-network drafts, a calendar, AI media tools, and automation. Verify your exact account type and format on either tool.",
        items: [
          "Every Hosted plan includes API, CLI, MCP, and webhooks, so those are shared capabilities.",
          "Paid plans advertise unlimited monthly posts, subject to provider and service limits.",
        ],
      },
      {
        title: "Postiz scales by channel count and includes a 7-day trial",
        text: "Annual rates below are monthly equivalents paid yearly, as listed by Postiz. AI generation and clipping have separate allowances; check checkout totals and media caps.",
        table: {
          caption: "Postiz Hosted plans",
          columns: ["Plan", "Billing", "Channels", "People and scheduling"],
          rows: [
            [
              "Standard",
              "$29/month; $23/month equivalent on annual billing",
              "5",
              "Unlimited monthly posts",
            ],
            [
              "Team",
              "$39/month; $31/month equivalent on annual billing",
              "10",
              "Unlimited members and monthly posts",
            ],
            [
              "Pro",
              "$49/month; $39/month equivalent on annual billing",
              "30",
              "Unlimited members and monthly posts",
            ],
            [
              "Ultimate",
              "$99/month; $79/month equivalent on annual billing",
              "100",
              "Unlimited members and monthly posts",
            ],
          ],
        },
        items: [
          "Includes a 7-day trial. For 10 channels and a team, compare Postiz Team with the OpenPost plan covering your people and workspaces.",
        ],
      },
      openPostPlans,
      {
        title: "OpenPost wins on built-in recording and timeline editing",
        text: "OpenPost combines screen recording, a multitrack video timeline, reusable graphics, and per-network drafts from one idea. Workflows add triggers, conditions, AI steps, and review before scheduling. Postiz also offers media editing and automation, so compare the tasks you run.",
      },
      {
        title: "Self-hosting OpenPost runs one container instead of four services",
        text: "OpenPost’s default self-host is one container with PostgreSQL and local media storage. Postiz’s recommended Docker Compose stack runs the app, PostgreSQL, Redis, and Temporal.",
        items: [
          "Either way, you maintain backups, upgrades, storage, credentials, and provider apps.",
          "Postiz documents a Polotno license for its self-hosted design editor; budget for that and any AI provider costs.",
        ],
      },
    ],
    sources: [
      { label: "Postiz Hosted prices and plan allowances", href: "https://postiz.com/pricing" },
      {
        label: "Postiz product and channel documentation",
        href: "https://docs.postiz.com/general/introduction",
      },
      {
        label: "Postiz installation options",
        href: "https://docs.postiz.com/self-host/installation/overview",
      },
      {
        label: "Postiz self-hosted design editor requirements",
        href: "https://docs.postiz.com/self-host/configuration/polotno",
      },
      ...openPostSources,
      { label: "OpenPost self-hosting", href: planCatalog.self_hosted.documentation_url },
    ],
    next: { label: "See OpenPost pricing", href: "/pricing" },
  },
  {
    slug: "openpost-vs-metricool",
    comparison: {
      name: "Metricool",
      logo: "/assets/logos/comparisons/metricool.webp",
      category: "Publishing",
    },
    reviewedAt: "2026-10-04",
    question: "OpenPost vs Metricool: creation or reporting first?",
    socialDescription:
      "Compare OpenPost and Metricool on brand limits, reporting, publishing costs, and the work of preparing your content for each channel.",
    answer:
      "Pick Metricool when multi-brand reporting and competitor tracking run your week. Pick OpenPost when recording demos, editing media, and writing per-network posts takes most of your time.",
    sections: [
      {
        title: "Metricool wins when reports and competitor tracking are the job",
        text: "Metricool pairs scheduling with competitor analysis and downloadable PDF or PPT reports. Advanced adds client and team management, approvals, and custom report templates.",
      },
      {
        title: "Metricool prices by brand, with X as a paid add-on",
        text: "USD before tax for starting brand allowances; annual figures are monthly equivalents billed yearly. A brand groups profiles rather than billing one account. X requires an add-on, and paid scheduling is subject to fair use.",
        table: {
          caption: "Metricool starting plans",
          columns: ["Plan", "Monthly billing", "Annual equivalent", "Starting limits"],
          rows: [
            ["Free", "$0", "$0", "1 brand; 20 posts/month; no LinkedIn or X"],
            ["Starter", "$25/month", "$20/month", "5 brands; paid scheduling; PDF/PPT reports"],
            ["Advanced", "$67/month", "$53/month", "15 brands; teams and approvals"],
          ],
        },
      },
      openPostPlans,
      {
        title: "OpenPost wins when making posts beats reporting on them",
        text: "OpenPost combines recording, image and timeline video editing, and per-network drafts, with free local editors separate from Hosted publishing. Factor in brand counts, collaborators, X add-on fees, and OpenPost’s Hosted waitlist.",
      },
    ],
    sources: [
      {
        label: "Metricool prices, brand allowances and add-ons",
        href: "https://metricool.com/pricing/",
      },
      ...openPostSources,
    ],
    next: { label: "See OpenPost pricing", href: "/pricing" },
  },
  {
    slug: "openpost-vs-hootsuite",
    comparison: {
      name: "Hootsuite",
      logo: "/assets/logos/comparisons/hootsuite.svg",
      category: "Publishing",
    },
    reviewedAt: "2026-10-04",
    question: "OpenPost vs Hootsuite: founder workflow or social team?",
    socialDescription:
      "Compare OpenPost and Hootsuite on content creation, team approvals, inbox routing, reporting, and per-user billing to see which fits your work.",
    answer:
      "Pick Hootsuite when a social team needs approvals, message routing, and department reporting. Pick OpenPost when a founder or small team makes their own demos, graphics, and posts without per-seat pricing.",
    sections: [
      {
        title: "Hootsuite wins for social teams running approvals and message routing",
        text: "Hootsuite Advanced covers approvals, message assignment and routing, and team performance reporting. Standard includes 10 social accounts with unlimited scheduling under its terms; Professional adds unlimited accounts and more automation.",
      },
      {
        title: "Hootsuite bills per seat, starting at $99 a month",
        text: "Hootsuite’s FAQ lists USD starting rates of $99/user/month for Standard, $199 for Professional, and up to $399 for Advanced, plus custom Enterprise pricing. Monthly and annual billing differ, so starting rates aren’t a promise of month-to-month pricing; confirm seats and term at checkout.",
      },
      openPostPlans,
      {
        title: "OpenPost wins when making content matters more than routing tickets",
        text: "OpenPost handles demo recording, video and image editing, per-network drafts, review Workflows, and optional self-hosting. Check what inbox and analytics your accounts expose rather than assuming enterprise care parity, and note OpenPost Hosted is currently on a waitlist.",
      },
    ],
    sources: [
      { label: "Hootsuite plans and billing terms", href: "https://www.hootsuite.com/plans" },
      ...openPostSources,
    ],
    next: { label: "See OpenPost pricing", href: "/pricing" },
  },
  ...creativeComparisons,
];
