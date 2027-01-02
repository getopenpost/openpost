const reviewedAt = "2027-01-02";
export const crossPostingSlug = "cross-post-automatically";

// One set of facts per network. Every page below reads from it, so two pages cannot disagree.
// `files`, `marks` (what an author can mark) and `keeps` (what a copy can keep) decide which copies
// wait. They describe what OpenPost Cloud does, where Instagram, Threads and Facebook connect
// through Zernio, so check them against the server before changing them.
const networks = {
  x: {
    name: "X",
    text: "280 characters, or 25,000 with Premium",
    links: "Each counts as 23 characters",
    media: "Up to 4 files",
    files: 4,
    threads: "Yes",
    keeps: [],
    marks: ["sensitive"],
    polls: true,
    from: "Copying from X works on OpenPost Cloud only. X charges for each post an app reads, and that comes out of your workspace’s monthly X budget. When it runs out, copying pauses until the next month.",
    sources: [
      {
        label: "X: how characters and links are counted",
        href: "https://docs.x.com/fundamentals/counting-characters",
      },
      {
        label: "X: longer posts with Premium",
        href: "https://help.x.com/en/using-x/x-premium-how-to",
      },
    ],
  },
  bluesky: {
    name: "Bluesky",
    text: "300 characters",
    links: "Count in full in a copy",
    media: "Up to 10 pictures, or 1 video",
    files: 10,
    threads: "Yes",
    keeps: [],
    marks: ["sensitive"],
    polls: false,
    sources: [
      {
        label: "Bluesky: posts with up to 10 pictures",
        href: "https://github.com/bluesky-social/atproto/discussions/5032",
      },
      {
        label: "Bridgy Fed: Bluesky’s 300 characters, and bridged accounts",
        href: "https://fed.brid.gy/docs",
      },
    ],
  },
  mastodon: {
    name: "Mastodon",
    text: "500 characters on most servers",
    links: "Each counts as 23 characters",
    media: "Up to 4 pictures, or 1 video",
    files: 4,
    threads: "Yes",
    keeps: ["warning", "sensitive"],
    marks: ["warning", "sensitive"],
    polls: true,
    from: "Only posts set to public are copied. Quiet public and followers-only posts stay on Mastodon.",
    sources: [
      {
        label: "Mastodon: length, links, files and who can see a post",
        href: "https://docs.joinmastodon.org/user/posting/",
      },
    ],
  },
  threads: {
    name: "Threads",
    text: "500 characters",
    links: "Count in full in a copy",
    media: "Up to 20 pictures and videos",
    files: 20,
    threads: "Yes",
    keeps: [],
    marks: [],
    polls: false,
    drafts: true,
    soon: "A new post is usually noticed within half an hour.",
    from: "On OpenPost Cloud, a copy from Threads never goes out by itself. The connection doesn’t say who a post is for, so you publish each draft.",
    sources: [
      {
        label: "Threads: text, video and carousel limits",
        href: "https://developers.facebook.com/docs/threads/overview",
      },
      {
        label: "Threads: one topic per post",
        href: "https://developers.facebook.com/docs/threads/posts",
      },
    ],
  },
  linkedin: {
    name: "LinkedIn",
    text: "3,000 characters",
    links: "Count in full in a copy",
    media: "Up to 20 pictures, or 1 video",
    files: 20,
    threads: "No",
    keeps: [],
    sources: [
      {
        label: "LinkedIn: 3,000 characters in a post",
        href: "https://www.linkedin.com/help/linkedin/answer/a528176",
      },
      {
        label: "LinkedIn: 2 to 20 pictures in a post",
        href: "https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/multiimage-post-api",
      },
    ],
  },
  instagram: {
    name: "Instagram",
    text: "2,200 characters, with a picture or video",
    links: "Count in full in a copy",
    media: "Up to 20 pictures and videos",
    files: 20,
    threads: "No",
    keeps: [],
    marks: [],
    polls: false,
    soon: "A new post or Reel is usually noticed within half an hour.",
    from: "Stories are not copied. Instagram doesn’t tell apps when a post is for close friends. If you share such posts, choose Ask me first.",
    sources: [
      {
        label: "Instagram: caption length",
        href: "https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media",
      },
    ],
  },
  facebook: {
    name: "Facebook",
    text: "63,206 characters",
    links: "Count in full in a copy",
    media: "Up to 10 photos, or 1 video, in a copy",
    files: 10,
    threads: "No",
    keeps: [],
    sources: [
      {
        label: "Facebook: posts on a Page",
        href: "https://developers.facebook.com/docs/pages-api/posts",
      },
    ],
  },
};

// What is special about each pair. A pair that would only repeat another one is not listed.
const pairs = [
  {
    from: "x",
    to: "bluesky",
    answer:
      "Most X posts fit on Bluesky as they are: 300 characters against 280. Long links, @mentions and Premium posts are what go wrong. You can copy by hand, or let OpenPost do it each time you post.",
    differ:
      "The two look alike, so it is tempting to paste. The limits below are where a pasted post breaks.",
    watch: [
      "X counts every link as 23 characters. A copy on Bluesky spends the link’s full length, so a full X post with a long link may not fit.",
      "An @handle from X belongs to nobody on Bluesky, or to someone else. Write the person’s name instead.",
      "A Premium post of 1,000 characters needs a thread of at least four.",
      "Bluesky takes pictures or a video in one post, not both.",
    ],
  },
  {
    from: "x",
    to: "threads",
    answer:
      "Anything you write within X’s 280 characters fits in the 500 on Threads. Check hashtags and @mentions before you paste, or let OpenPost copy each post for you.",
    differ: "Threads gives you almost twice the room, so length is rarely the problem.",
    watch: [
      "Threads allows one topic per post. Of several hashtags, only the first one works as a topic.",
      "People often have another handle on Threads than on X. Write the name unless you have checked.",
      "You don’t have to keep the X thread. Two short parts often read better as one post on Threads.",
      "A Premium post over 500 characters has to be split.",
    ],
  },
  {
    from: "x",
    to: "mastodon",
    answer:
      "Your X posts fit on Mastodon, and links count the same on both. What differs is around the post: Mastodon has content warnings, and every server has its own rules.",
    differ:
      "Mastodon is many servers, and each one can set its own length. 500 characters is the usual limit.",
    watch: [
      "On Mastodon, a full handle has two parts, such as @name@server. An X handle pasted there points to nobody, or to a stranger on your server.",
      "Add a description to each picture. OpenPost brings along the ones you wrote on X.",
      "Mastodon can hide a post behind a content warning. Media you marked as sensitive on X stays marked in the copy.",
      "Read your server’s rules before you automate. Each server has its own.",
    ],
  },
  {
    from: "x",
    to: "linkedin",
    answer:
      "LinkedIn has 3,000 characters and no threads, so an X thread becomes one long post there. That works for a lesson or a launch, and less well for a passing joke.",
    differ:
      "This is the pair where the same words fit worst. The length is fine, but the setting is another one.",
    watch: [
      "A thread has to read as one text. Take out “1/7” and “more below” before you paste.",
      "The people you mention on X are found by name on LinkedIn, not by handle.",
      "If only some posts suit LinkedIn, pick a hashtag for them. OpenPost can copy only posts with that hashtag, and leaves it out of the copy.",
      "Pictures and a video can’t go in the same LinkedIn post.",
    ],
    waits: ["A thread longer than 3,000 characters in total waits for you to shorten it."],
  },
  {
    from: "bluesky",
    to: "x",
    answer:
      "Bluesky allows 20 characters more than X, and up to 10 pictures against 4. Most posts fit both. For the rest, decide what to cut, or let OpenPost split the text and ask you about the pictures.",
    differ: "X is the tighter of the two, in words and in pictures.",
    watch: [
      "Write to 280 characters if you know the post goes to both.",
      "Keep the four pictures that matter first. X has no room for a fifth.",
      "A Bluesky handle such as @name.bsky.social points to another @name on X. Write the person’s name.",
      "Links get shorter on X, where each one counts as 23 characters.",
    ],
    waits: [
      "Text between 281 and 300 characters goes out as two posts, unless your X account has Premium.",
    ],
  },
  {
    from: "bluesky",
    to: "threads",
    answer:
      "Everything that fits in a Bluesky post fits on Threads, words and pictures alike. Long videos and hashtags are the two things to check.",
    differ: "Threads has more room in every row, so this is the easiest pair to copy.",
    watch: [
      "Threads allows one topic per post. Put the hashtag that matters first.",
      "Bluesky takes videos up to 10 minutes, and Threads up to 5.",
      "Mentions don’t carry over. A Bluesky handle means nothing on Threads.",
    ],
    waits: ["A video that is too long for Threads waits."],
  },
  {
    from: "bluesky",
    to: "mastodon",
    answer:
      "If you have no Mastodon account yet, the free Bridgy Fed can show your Bluesky posts there. If you have one and want your posts on it, copy them by hand or with a tool such as OpenPost.",
    differ:
      "Words almost always fit. Pictures may not: Bluesky takes 10 in a post, and Mastodon 4.",
    watch: [
      "Bridgy Fed makes a new account for you on the other side. It can’t post to an account you already have.",
      "With the bridge, replies from Mastodon can reach you on Bluesky. With copies, you answer on each network.",
      "Don’t use both for the same posts, or people who follow you twice see everything twice.",
      "Write full Mastodon handles, such as @name@server, when you mention someone by hand.",
    ],
  },
  {
    from: "mastodon",
    to: "bluesky",
    answer:
      "A Mastodon post can have 500 characters and Bluesky stops at 300, so the longer ones need a thread. The free Bridgy Fed cuts them off instead, and posts from a separate account.",
    differ:
      "Mastodon gives you more words, and ways to hide a post that Bluesky copies can’t keep.",
    watch: [
      "Bridgy Fed shortens posts over 300 characters and makes its own Bluesky account for you. It can’t use the one you have.",
      "A content warning is part of what you said. If you paste without it, say it in the first line.",
      "Polls don’t exist on Bluesky. Ask the question in words and link to the poll.",
      "A link counts as 23 characters on Mastodon and in full in a Bluesky copy.",
    ],
  },
  {
    from: "mastodon",
    to: "x",
    answer:
      "A Mastodon post of 500 characters makes two posts on X, and a content warning has no equal there. Short public posts copy well. The others deserve a look first.",
    differ: "Links count the same, and both take 4 pictures. Length and warnings are what differ.",
    watch: [
      "Put the point in the first 280 characters, since that is what people on X see first.",
      "A handle such as @name@server mentions another @name on X. Write the person’s name.",
      "Think about who you wrote for. A post for followers on Mastodon is public once it is on X.",
      "Hashtags help people find you on Mastodon. On X you can usually leave them out.",
    ],
  },
  {
    from: "threads",
    to: "x",
    answer:
      "Threads posts can have 500 characters and 20 pictures, and X stops at 280 and 4. Plan for a split, or keep posts that go to both short.",
    differ: "You lose room in every row, more than in any other pair here.",
    watch: [
      "A 500-character post becomes two on X. Break it where a sentence ends.",
      "Pick four pictures. A carousel that tells a story in ten frames won’t survive the trip.",
      "The topic on a Threads post has no equal on X. Say it in the text if people need it.",
    ],
  },
  {
    from: "threads",
    to: "bluesky",
    answer:
      "Short Threads posts go to Bluesky unchanged. Over 300 characters you need a thread, and over 10 pictures you have to choose.",
    differ: "Pictures mostly fit here. Words are what you run out of.",
    watch: [
      "Aim for 300 characters if you know a post goes to both.",
      "A carousel that mixes pictures and video has to be split, because Bluesky takes one or the other.",
      "Describe your pictures, so that people who can’t see them know what they show.",
    ],
  },
  {
    from: "instagram",
    to: "facebook",
    answer:
      "Try the free way first: Instagram can share your posts to a Facebook Page by itself, from Accounts Center. A tool is worth it when the same post should also reach other networks, or when you want to check each one.",
    differ: "Captions always fit. Carousels are where Facebook copies differ.",
    watch: [
      "To turn on Meta’s own sharing, open Settings in Instagram, then Accounts Center, then Sharing across profiles.",
      "Use Meta’s sharing or a tool, not both, or the Page gets every post twice.",
      "“Link in bio” makes no sense on a Page. Put the link in the post.",
      "People you tag on Instagram are not tagged on Facebook.",
    ],
    waits: ["A carousel with both photos and video waits for you."],
    sources: [
      {
        label: "Instagram: share your posts to Facebook",
        href: "https://help.instagram.com/797182937605779",
      },
    ],
  },
  {
    from: "instagram",
    to: "bluesky",
    answer:
      "The pictures usually fit and the caption often doesn’t: Instagram allows 2,200 characters and Bluesky 300. Write a new first line by hand, or let OpenPost turn the caption into a thread.",
    differ: "Instagram puts the picture first. On Bluesky, people read the words first.",
    watch: [
      "Move the point of the caption to the start. The rest can follow as replies to yourself.",
      "Leave out the block of hashtags at the end. It can fill a whole Bluesky post.",
      "Replace “link in bio” with the link.",
      "Describe the picture, so that people who can’t see it know what it shows.",
    ],
    waits: ["A carousel with both pictures and video waits for you."],
  },
];

const markNames = { warning: "a content warning", sensitive: "media marked as sensitive" };

const slugOf = (pair) => `cross-post-${pair.from}-to-${pair.to}`;
const placeOf = (key) => (key === "facebook" ? "a Facebook Page" : networks[key].name);

/** How soon a new post is noticed. A quiet account is looked at less often. */
function soon(from) {
  return (
    from.soon ??
    `OpenPost looks for new ${from.name} posts about every 3 minutes, and less often once the account has been quiet for a week. It waits a few minutes after the last part of a thread, so the thread is copied whole.`
  );
}

/** What a copy of this pair keeps back for the author, from the facts of both networks. */
function waiting(pair) {
  const from = networks[pair.from];
  const to = networks[pair.to];
  const items = [...(pair.waits ?? [])];
  if (from.files > to.files) {
    items.push(
      from.drafts
        ? `If a post has more than ${to.files} pictures or videos, choose which ones go out.`
        : `A post with more than ${to.files} pictures or videos waits for you to choose.`,
    );
  }
  const lost = from.marks.filter((mark) => !to.keeps.includes(mark));
  if (lost.length) {
    const what = lost.map((mark) => markNames[mark]).join(" or ");
    items.push(`A post with ${what} waits, because a copy on ${to.name} can’t keep that.`);
  }
  if (from.polls) items.push("A post with a poll waits. The choices don’t carry over.");
  return items;
}

/** How OpenPost copies this pair, and what it leaves to the author. */
function copying(pair) {
  const from = networks[pair.from];
  const to = networks[pair.to];
  const setup = `Connect both accounts to OpenPost, open Automations and choose Copy new posts. Pick ${from.name} under From and ${to.name} under To. You keep posting in the ${from.name} app, and`;
  const items = [
    soon(from),
    ...(from.from ? [from.from] : []),
    "Write #nocopy in a post to keep it where it is.",
  ];
  const links = [
    {
      label: "Set up copying, step by step",
      href: "https://openpo.st/docs/workflows/copy-new-posts",
    },
  ];
  const separate = "After a copy is out, editing or deleting the original doesn’t change it.";
  if (from.drafts) {
    return [
      {
        title: "Get a draft of each new post",
        text: `${setup} each new post becomes a draft for ${to.name}.`,
        items,
        links,
      },
      {
        title: "Check the draft, then publish it",
        text: "A notification opens the draft. Publish it as it is, or change it first.",
        items: [
          "The draft doesn’t say whether the original had a poll, quoted someone or was a reply. Compare the two before you publish.",
          ...waiting(pair),
          separate,
        ],
      },
    ];
  }
  return [
    {
      title: "Have each new post copied for you",
      text: `${setup} only posts from then on are copied.`,
      items,
      links,
    },
    {
      title: "Some posts wait for you",
      text: "OpenPost publishes a copy by itself when nothing would be lost. Otherwise it makes a draft and tells you why. You can also choose Ask me first and check every copy.",
      items: [
        ...waiting(pair),
        "Replies to other people, reposts and quotes are never copied.",
        separate,
      ],
    },
  ];
}

function pairGuide(pair) {
  const from = networks[pair.from];
  const to = networks[pair.to];
  const place = placeOf(pair.to);
  const automatically = from.drafts ? "" : " automatically";
  return {
    slug: slugOf(pair),
    pair: { from: pair.from, to: pair.to, fromName: from.name, toName: to.name },
    reviewedAt,
    pageTitle: `Cross-post from ${from.name} to ${to.name}${automatically} - OpenPost`,
    question: `How do I cross-post from ${from.name} to ${place}${automatically}?`,
    socialDescription: `What fits when you copy a post from ${from.name} to ${place}, what to check by hand, and how to have each new post ${from.drafts ? "drafted" : "copied"} for you.`,
    answer: pair.answer,
    sections: [
      {
        title: `What fits on ${from.name} and on ${to.name}`,
        text: pair.differ,
        table: {
          caption: "What one post can have",
          columns: ["In one post", from.name, to.name],
          rows: [
            ["Text", from.text, to.text],
            ["Links", from.links, to.links],
            ["Pictures and video", from.media, to.media],
            ["Posts in a thread", from.threads, to.threads],
          ],
        },
      },
      {
        title: "Check this when you copy by hand",
        text: "You need no tool for a post now and then. These are the things that get lost.",
        items: pair.watch,
      },
      ...copying(pair),
    ],
    sources: [
      ...from.sources,
      ...to.sources,
      ...(pair.sources ?? []),
      {
        label: "OpenPost: copy new posts",
        href: "https://openpo.st/docs/workflows/copy-new-posts",
      },
    ],
    next: { label: "See OpenPost pricing", href: "/pricing" },
  };
}

export const crossPostingPairs = pairs.map(pairGuide);

export const crossPostingGuide = {
  slug: crossPostingSlug,
  thumbnail: "thread-splitter",
  reviewedAt,
  pageTitle: "Cross-post to other networks automatically - OpenPost",
  question: "How do I automatically cross-post to my other networks?",
  socialDescription:
    "See what fits on X, Bluesky, Mastodon, Threads, LinkedIn and more, the free ways to cross-post, and how to have each new post copied for you.",
  answer:
    "Start with the free ways: two pairs of networks can already do it. For the others, a tool notices what you post in one app and publishes it on your other accounts. Either way, know what doesn’t fit before you turn it on.",
  sections: [
    {
      title: "Use the free way if your networks have one",
      text: "You may not need another tool.",
      items: [
        "Instagram to Facebook: Meta’s Accounts Center can share each new post to your Page.",
        "Bluesky and Mastodon: Bridgy Fed shows your posts on the other side for free. It makes a new account there and can’t use one you already have.",
      ],
    },
    {
      title: "Know what fits where",
      text: "A copy is only as good as the tightest network it goes to. If you post to several, write for the smallest limit and keep extra pictures for the networks that take them.",
      table: {
        caption: "What one post can have",
        columns: ["Network", "Text", "Pictures and video", "Posts in a thread"],
        rows: Object.values(networks).map((network) => [
          network.name,
          network.text,
          network.media,
          network.threads,
        ]),
      },
    },
    {
      title: "Pick your two networks",
      text: "Each page says what fits, what to check by hand, and which copies need a look.",
      links: crossPostingPairs.map((guide) => ({
        label: `${guide.pair.fromName} to ${guide.pair.toName}`,
        href: `/guides/${guide.slug}`,
      })),
    },
    {
      title: "Decide which posts should be copied",
      text: "Not every post belongs everywhere. A joke about one network is better left there.",
      items: [
        "In OpenPost you can copy only posts with a hashtag you choose, or skip one with #nocopy.",
        "You can wait 10 minutes or an hour before a copy goes out, which leaves time to fix a mistake.",
        "Your LinkedIn and TikTok accounts can receive copies in OpenPost, but it can’t copy from them.",
        "Copying from X works on OpenPost Cloud only.",
        "On OpenPost Cloud, copies from Threads and Facebook Pages are drafts that you publish.",
      ],
      links: [
        {
          label: "All settings for copying new posts",
          href: "https://openpo.st/docs/workflows/copy-new-posts",
        },
      ],
    },
    {
      title: "Write a separate version when it matters",
      text: "Copies suit everyday posts. For a launch, write a version for each network and schedule them together.",
    },
  ],
  sources: [
    {
      label: "Instagram: share your posts to Facebook",
      href: "https://help.instagram.com/797182937605779",
    },
    ...Object.values(networks).flatMap((network) => network.sources),
    {
      label: "OpenPost: copy new posts",
      href: "https://openpo.st/docs/workflows/copy-new-posts",
    },
  ],
  next: { label: "See OpenPost pricing", href: "/pricing" },
};
