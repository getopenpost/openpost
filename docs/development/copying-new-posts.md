# Copying new posts

A rule watches one connected account and copies what its owner posts on the network to other accounts of the workspace. `services/crossposts` notices posts and decides. `platform.AuthoredPostReader` reads the networks. Every copy is an ordinary Publication, written through `publicationApplication` by the port in `handlers/crosspost_posts.go`. The package never writes a post itself.

## Noticing

- `crosspost_sources` has one row per watched account, however many rules share it. It exists while one of them is on. `next_check_at` is the only trigger: "Check now", and any later webhook, moves it to now. `not_before` holds what a network asked for, whether a list or a thread was read, and every later read of the account waits for it.
- The `crosspost_sweep` job runs once a minute, claims due rows and reads eight accounts at once, four on one server. An account has no job of its own, because the queue would then grow with the number of accounts. Nothing holds a connection while a network answers.
- An account is read about every 3 minutes, every 10 after a quiet week and every 30 after a quiet month, and never faster than its reader allows.
- X charges for posts, files and profiles. Each read reserves the most it can cost: 20 posts for a list, and 30 posts, 120 files and one profile for a thread. What came back then replaces the reservation in one transaction (`usage.ReserveProviderRequest` and `SettleProviderRequest`). X charges nothing for an error. A lost answer counts as one post, because X charges for a post once a day and the next answer settles the rest. When the month's budget has no room left for a thread, lists are not read either and the rule says the budget is used. The rest stays for publishing.
- A connection that was refused is not asked again until it changes. Its person gets the usual account notice once.

## What each network tells

`AuthoredPostSupport` says what a reader cannot know. The API shows it as `note` and `review_required`, and the page repeats the note beside the choice it is about.

- `AudienceUnknown`: the network never says who can see a post, so a post of unknown audience is copied. Posts it does call limited never are. A network that usually tells keeps the old answer: unknown is not public, and is skipped.
- `NeedsReview`: the reader cannot see things a copy would lose. A rule can then only run with `ask_first`. This is asked again for every copy and stored nowhere, so when a network stops telling enough, copies of running rules become drafts with the note as their reason, and the API shows those rules as `ask_first`.

| Origin                      | What starts a copy                                 | By itself or ask first | What is not seen                                                             |
| --------------------------- | -------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------- |
| Mastodon, Pixelfed, Bluesky | A check every few minutes                          | By itself              | Nothing                                                                      |
| X                           | A check within the monthly X budget                | By itself              | Nothing                                                                      |
| Threads                     | A check every few minutes                          | By itself, with a note | Whether the profile is public                                                |
| Instagram                   | A check every few minutes                          | By itself, with a note | Whether a post is for close friends                                          |
| Facebook Page               | A check every few minutes                          | By itself              | Reels that Facebook leaves out of the Page's posts                           |
| YouTube                     | The channel's public feed, about every 15 minutes  | By itself              | Anything but the title. The copy is the title and the link                   |
| Threads (Zernio)            | A sync request and a check, about every 15 minutes | Ask first              | Audience, polls, quotes, further parts of a thread, a deletion before a sync |
| Instagram (Zernio)          | The same                                           | By itself, with a note | Whether a post is for close friends, a deletion before a sync                |
| Facebook Page (Zernio)      | The same                                           | Ask first              | Audience, shared posts, a deletion before a sync                             |

LinkedIn, TikTok, Pinterest and every other Zernio network cannot be copied from. Their readers say why in `UnavailableReason`.

- Instagram stories and ads, and posts somebody else started, such as a collaboration, are left out. A video with licensed music has no address, so its copy becomes a draft.
- A Facebook post is public when its privacy is `EVERYONE` and it has no `targeting`. Reels have an edge of their own, `video_reels`, which is not read: it says nothing about targeting, and a Reel can appear in both lists under different IDs. One that the Page's posts do contain is copied like any video.
- YouTube's feed holds the newest 15 videos and needs no quota. `videos.list` costs one unit and proves the audience right before the copy. `#nocopy` has to be in the title.
- Zernio stores posts when it syncs, by its own clock within hours. Each check therefore asks for a sync and reads what the last one brought. A refused request changes nothing. After a rate limit no sync is asked for until `Retry-After` has passed, one hour when it is missing, and that pause lives in memory. Zernio has no address for one post, so the reader looks for it in the list again before copying. Its media addresses are signed, so a file is named by its post and place.

## Whose post it is

Copies must not be copied. A post whose identity belongs to OpenPost is dropped (`services/ownpostidentity`). While a publish on the same network identity is unresolved, a new post from that time is stored as `checking`, which nobody sees, and looked at again each minute. That doubt lasts as long as the post could still be copied, so it ends with a skipped post and never with a copy. Identities are compared, never words.

## Deciding

The `crosspost_copy` job takes posts whose author is finished: the reader's `ThreadQuiet` after the last part, and not before the rule's delay. It reads the whole thread again and decides only from that answer, so edits count and deleted posts are skipped. After the copy exists, changes to the original change nothing.

A thread that stopped growing before the rule's delay ended is complete and is copied, however long it took to write. The limit of 30 minutes is only for a thread that still grows when it is due.

Four workspaces are served at a time. The posts of one workspace go one after another, because each decision looks at what the workspace just sent.

| Outcome                 | When                                                                                                                                                                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Not recorded            | Replies, reposts, posts without the rule's hashtag, posts older than the rule                                                                                                                                                                      |
| Skipped                 | Not public, or unknown on a network that usually tells, `#nocopy` or the private phrase in any part, a quote, noticed after 24 hours                                                                                                               |
| Skipped for one account | The network needs media the post lacks, another rule or workspace copied it there, the rule names the same account twice, or the same words are there already or on their way: from OpenPost, or written by hand on an account that is watched too |
| Draft and notice        | A copy would lose something or our own check refuses it, the thread still grows when it is due and after 30 minutes, the rule asks first or has to, or it copied 50 posts in 24 hours                                                              |
| Draft and notice, later | Before the copy went out somebody edited it, the rule was saved again, the network stopped telling enough, or 24 hours passed                                                                                                                      |

Only the accounts concerned are skipped or held. A hold is decided per account and the others go out. Accounts that take the same number of posts share one Publication.

Files are named by their ID on the network, because addresses are signed and may differ only in their query. Pictures may have 50 MiB and videos 1 GiB, and one download may take eight minutes.

A hashtag counts when it is written on its own, not as the end of an address. The same words means the whole text of the first post, compared by a hash without regard to case and spacing.

Words are never changed. People are named without an `@`, because the same handle can be somebody else elsewhere. A saved Workspace mention keeps its own handle for each network. A long text is cut between paragraphs, sentences or words with the network's own counting.

## One copy, ever

The primary key of `crosspost_copies` is the original and the receiving account. The row is written in the transaction that creates the drafts, and it outlives the item, the rule and the Publication. Every step after that works from stored rows and carries an idempotency key, so a worker can stop anywhere and the next one continues.

An account can be connected several times, also in other workspaces. The row therefore names both accounts by their network identity (network, server where each gives out its own IDs, and account ID), and a unique index allows one automatic copy per original and receiving account. The second one is skipped without a word about the other workspace. A copy that waits for a person is not automatic and holds nobody else back.

## Handing over

A draft goes out by itself only as OpenPost wrote it and as the rule stands:

- `crosspost_copies.publication_revision` is the revision OpenPost wrote last. Publishing and moving accounts use exactly that one. Any other revision belongs to its editor, who publishes it.
- `crosspost_items.rule_revision` is the version of the rule the drafts were made with. The queue transaction first locks the rule and compares it, so a saved rule stops everything that has not been handed over. Deleting a rule leaves its drafts to a person too.
- Locks are taken in one order: the rule, then the publication.

## History

`crosspost_items` keeps the first 280 characters, a hash of the whole text, the link, the times and the reason for 90 days (`services/dataretention`). What became of a copy is read from its renditions, so the history cannot disagree with the post. A copy that the network did not confirm asks for a decision and never counts as failed. Media addresses may be signed: they are used for the download and never stored or logged.

## Access

A rule keeps a `WorkSnapshot` of the person who last saved it while it was on. Each check and each copy asks `AuthorizeStored` whether they may still manage the workspace. Without that the rule reads and copies nothing, and shows why. A connected app sees a rule, a noticed post or `copied_from` only when it was given every account in it.
