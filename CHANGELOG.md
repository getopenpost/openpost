# Changelog

All notable changes to this project are documented in this file.

## [Unreleased]

## [9.54.0] - 2027-01-02

### Fixed

- Exporting a design with a copied page no longer calls the copy "Page 1" too.
- In the Image Editor, clicking a layer shows its frame and handles again, and they follow a size or position typed in the panel.
- On a phone, Forward pressed right after Back goes to the next page. Before, the app could step back again.

### Changed

- OpenPost no longer emails the owner when Discord refuses diagnostic alerts. The Owner console still shows it.
- The Discord webhook for diagnostic alerts is optional. Without one, reports appear only under Issues in the Owner console.

## [9.53.0] - 2027-01-02

### Fixed

- An AI client that repeats a reply to a post or comment with the same idempotency key never sends it twice.
- Answers on Mastodon and Pixelfed go to the people who can read the comment. Before, an answer to an unlisted or private comment was public. On Mastodon the answer now mentions the person, so they are told about it.
- Unlisted and private comments on Mastodon posts made outside OpenPost can now be answered in the inbox.
- A private message on Mastodon always reaches the person you are writing to, also when your text mentions someone with a similar name.
- A follow-up under your own post keeps the post's audience on Mastodon and Pixelfed, and goes to the post's channel when a Discord bot sent it.
- In the inbox, a comment you mark as **Not spam** leaves the **Suspected spam** list every time, and **Undo** brings it back. The conversation you are reading stays open when that list empties. Changing a label or liking a comment no longer says **Sending** under your reply.
- The iPhone app starts when you build it from source with Xcode 27.
- If OpenPost was interrupted while it sent a post, a live post could be recorded as not sent. This no longer happens.
- A reply sent from OpenPost no longer takes the place of its post. The link to the post opened the latest reply instead, and a refused reply could make a live post look rejected.
- On phones with larger text, the buttons under a panel or dialog keep their whole label. A button that does not fit beside another moves to its own row.
- Turning a workflow on again starts from that moment. Releases, feed items, posts and failures from the time it was off no longer start a run each.
- When many new items start a workflow at once, **Build draft** steps take turns. Before, every run after the third failed. Workflows also leave room for you to build a post yourself meanwhile.
- A workflow's **Reply to post** step now waits for the network. If the reply does not go out, the run fails, shows why and can tell you. Before, it counted as done as soon as the reply was queued.
- Where an account can't reply, such as on TikTok, the step is skipped with the reason. OpenPost says so when you turn on a workflow whose accounts can't reply at all.
- Cancelling a run takes back its reply if it has not gone out yet.
- If the network's answer to a reply was lost, the run asks you to check the post before you send it again.
- A workflow's reply from a Discord bot is now a real reply to your post. Before, it was a separate message.
- A short database outage no longer fails a running workflow. The step runs again.
- The API, command line and AI clients are told at once when an account can't reply. The error code is `reply_unavailable`.
- A YouTube channel keeps its current name when its photo cannot be copied. Before, one broken photo stopped the whole profile from refreshing until the name disappeared too.

### Added

- When a workflow that runs by itself fails, OpenPost tells the person who turned it on, in the app and by email, at most once a day for each workflow. You can change this under **Workflow failed** in **Settings → Notifications**.

## [9.52.0] - 2027-01-02

### Fixed

- Changing an organization's sign-in provider no longer stops review links, queue reminders and workflows. New tokens need a sign-in with the current provider.
- In Arabic, arrows and spacing inside left-to-right areas such as the video timeline and the image canvas no longer appear mirrored.
- Filling in a field with the browser or a password manager no longer causes errors in the background.
- OpenPost checks Paddle again when a payment arrives before its subscription. If Paddle refuses the API key, the worker tells the operator how to recover and stops retrying that event.
- Back shows the right page again in a tab the browser closed and brought back.
- Cancelled work, skipped page transitions, pages opened without a connection and browsers without service workers are no longer reported as errors.
- The chat list says when your last message was not sent or could not be confirmed, on the web and on the phone.
- Messages, replies and follows a network did not confirm now say that they may have gone through and that OpenPost did not send them again.
- When a cloud video cannot be created, the message says why. Trying again after a lost connection no longer makes a second copy.
- While OpenPost cannot reach its database, the app says so once and continues by itself when the database is back. One outage sends one error report instead of one for every page.
- OpenPost waits up to a minute for PostgreSQL to start. If startup still fails, the log explains what to check and repeated restarts send at most one diagnostic report per cause each day.
- The video editor and the free video tools release their memory when a conversion is cancelled or a file turns out to be damaged.
- The Owner console warns when Discord alerts stop. OpenPost replaces deleted messages and emails the owner once per outage when mail is configured.
- Ideate keeps usable versions when one account's draft still fails after a repair. If a file or the AI service stops the build, you can see why, adjust your sources and try again without retyping the idea.
- When someone loses access, an open editor skips their request and stays connected for everyone else.
- The app no longer offers image descriptions or a new sign-in email on servers that are not set up for them.
- When a Mastodon or Pixelfed server does not accept a pasted code, or does not answer, the page keeps the code and says what to do.
- Zernio setup says whether the key, the plan or Zernio itself is the problem.
- A server error is one log entry with its request ID and cause. Successful health checks and requests for files no longer fill the log.
- The Inbox, Today and notifications show the names and pictures of people and Pages that comment on LinkedIn. Names arrive a moment after you open a comment and are kept for less than a day, as LinkedIn requires.
- All comments on a busy LinkedIn post arrive, not only the first page.
- Someone whose network does not share their name is called "LinkedIn member" or "Someone on YouTube" instead of "User".
- "Collection issues" in the Inbox lists only problems you can solve and says what a missing permission is for, such as "Reconnect Mastodon to see mentions".
- Instagram carousels that contain a video can be published. Instagram refused them with error 100.
- A job that keeps stopping its worker ends after a few starts, so other work can go on. Recurring jobs run again at their next time.
- A message or comment that stops the worker waits its turn again, so the ones after it still arrive.
- Looking up a site's icon or checking a link domain is recorded before it starts, so a site that fails is not tried again on every pass.
- LinkedIn daily analytics now keep signed comment counts without losing the rest of the report.
- Repeating `reply_to_variant` over MCP with the same idempotency key and no time returns the first reply instead of an error.
- An interrupted MCP upload can be sent again with the same ticket until the ticket expires.
- Photos and videos upload from the phone to servers that keep files themselves instead of in S3.
- Text fields and loading placeholders are visible on white cards in every theme on the phone.
- Moving a scheduled post on the phone no longer shows an error after the move was saved.
- A post AI drew for each network opens on that picture on the phone instead of an empty page.
- On Android, back closes an open sheet on the phone instead of the page under it.
- Fast typing on the phone no longer loses letters while a post is being written.
- A link that starts the phone app in the composer opens it instead of an error page.
- Button labels on Android no longer lose their last word at some sizes.
- Pages in the phone app no longer jump down each time they refresh in the background.
- The last row of a list in the phone app is no longer hidden behind the tab bar.
- Analytics in the phone app no longer has a large gap above its filters.
- You can change the time of a post on the iPhone again, not only its day.
- Times on the phone follow your 24-hour setting.
- Scheduling from the phone uses the exact time shown on the screen.
- A refused sign-in or action in the phone app says why instead of showing an error number.
- Text in the phone app is no longer cut off after you change the text size in iOS settings.
- The chat list on the phone keeps showing replies you wrote but did not send.
- The phone app's tab bar and keyboard follow the light or dark look you choose in Appearance.
- The phone app no longer flashes a black or half-drawn screen when it opens.
- Removing a connection works even when the network does not answer.
- A missing media file is reported as missing instead of as a server error, and a new profile photo that cannot be loaded no longer stops a profile refresh.
- Scheduling past a plan's limit says so instead of reporting an outage.
- Connecting one account more than your plan has now says so and offers a larger plan. It said you had no access. The API answers 402 with the code `social_account_limit`.
- When OpenPost itself fails to save a connection, it says so and reports it, instead of answering that the connection is not allowed.
- During a database outage, OpenPost no longer says that your post or account does not exist.
- The Discord bot shows as online again after it reconnects, and the Telegram webhook is registered later when Telegram cannot be reached at startup.
- The SDK no longer calls a full plan or another service's refusal a network error that is worth retrying. A plan limit is `forbidden`, a refusal is `operation_failed`, and only an outage of the other service says to try again later.
- The server log now says when the AI provider, mail service, file storage, Paddle or Zernio refuses the server's own account, or its X API credits are used up, what stops working and what to check.
- A prompt declined by the AI service's moderation now asks for a different wording instead of blaming the AI key.
- Posts that share a picture that can no longer be loaded all show without it.
- Upgrades from v7 can now finish when a saved JSON value contains consecutive null characters. Restart OpenPost to resume an interrupted upgrade.
- Scheduled posts keep going out when a Telegram group becomes a supergroup.
- When a post may already be live but the network never confirmed it, the notification now asks you to check it. It no longer says the post failed.
- Instagram posts that went live behind a rate-limit answer are no longer marked as failed, so sending them again cannot create a duplicate. OpenPost now checks Instagram before deciding. (#523)
- The same rule now covers every network. A post is marked as failed only when the network clearly refused it. If the answer was lost or unclear, OpenPost looks for the post, and asks you to check when the network offers no lookup.
- A live post stays published when only its thumbnail, captions, translations, playlist or reply limit was refused. The post now says which part is missing.
- Threads finds a post whose answer was lost instead of publishing it again.
- A thread stops when a network does not say which post the next one should reply to.
- First comments, replies and direct messages that a network did not confirm say so instead of "failed". OpenPost never sends them again on its own.
- A first comment is no longer lost without a trace when OpenPost restarts right after publishing.
- Posts that may already be live now link to the network instead of your account settings.
- Routine jobs no longer fill the log. Set `OPENPOST_DEBUG_LOGGING=true` to see them. Waiting for TikTok no longer looks like a failed job.
- Worker processes may now use up to 24 database connections each.
- The notice to reconnect an account always matches the accounts that need it, also when a refresh finishes late.
- An X outage no longer uses up a workspace's monthly X budget. X charges nothing for a failed read, so OpenPost no longer counts one.
- YouTube thumbnails can be uploaded when YouTube redirects the request, and older connections can refresh their profile picture.

### Security

- Resetting your password now also ends your API tokens, CLI devices, AI clients and connected apps, along with any sign-in or approval still under way. The page says what ended and which linked sign-in services still work. Scheduled posts still go out.
- Changing your password in Settings keeps API tokens and connected apps unless you choose **Also end API tokens and connected apps**. Approvals nobody picked up yet always end.
- Creating an API token asks for your password, a passkey or your linked sign-in service.
- An app you connect to a workspace now reads and changes only what belongs to the accounts you gave it, in every tool, API call and webhook. Posts that go only to other accounts are left out of its lists, totals and search, and removing an account also stops webhooks that were waiting to be sent.
- Taking a permission away from an installed app also takes it from the access the app already has.
- Media imported from a link counts toward your storage before the download starts, and only a few downloads run at the same time. Creating an image no longer keeps uploads waiting.
- Video tools on the server open only real media files, within fixed limits for memory, time and size.
- Videos larger than 8K get no preview picture. GIFs for Bluesky are sent at up to 1280 × 1280, with up to 3,000 frames and 10 minutes.
- Web pages, feeds, site icons and Mastodon posts from other servers are checked before they are read, so an unusual page can no longer use up the memory or time of the server.
- Request limits now count each visitor separately on every route, including stock media search. One visitor can no longer use up the searches of everyone else, and OpenPost stops before it reaches the limit of your stock photo key.
- Self-hosted instances behind a reverse proxy should list it in `OPENPOST_TRUSTED_PROXY_CIDRS`, because without it all visitors share the proxy's address.
- Stock media search now assumes the smallest limit each site publishes: 50 requests an hour for Unsplash, 200 an hour and 20,000 a month for Pexels. If a site allows your key more, enter the number under **Features** in the instance settings, or set `OPENPOST_UNSPLASH_REQUESTS_PER_HOUR`, `OPENPOST_PEXELS_REQUESTS_PER_HOUR` or `OPENPOST_PEXELS_REQUESTS_PER_MONTH`.
- The command line gets its token only if you may still use the workspace at that moment. A refused approval has to be requested again.
- A failed cloud video edit no longer blocks saves in other projects. If OpenPost can't apply your changes, you can save a copy while the tab is open.
- Client connection links now share one allowance of the Zernio key they use, and one link gets at most half of it. Nobody with a link can use up the requests your own publishing needs.
- Custom effects and transitions in the Video Editor are checked more strictly, so one in a shared project cannot freeze your computer. A refused one stays in the project and the gallery, with the reason.
- Approving a device shows its code, so you can compare it with the one on the device, or lets you type it in. The page then links to **Settings → Developer → CLI devices and API tokens**, where you can remove the device.
- An invitation shows the workspace, who invited you and your role. You join only when you choose **Join workspace**.
- Opening a link to a draft on the phone no longer starts an AI rewrite.
- OpenPost checks that you still have access before it accepts an upload or a request from an editor. After upgrading, ask for new tickets for waiting MCP uploads and reconnect open editors.
- A signed-in person can look up, approve or deny at most 30 command line codes in 15 minutes, so nobody can guess the code of someone else's sign-in.
- Diagnostic reports that cannot prove which installation sent them no longer open or change verified issues. They wait until three separate networks report the same failure, then appear once under **Unverified** in the owner console.
- Browser errors that people send through their own OpenPost now appear under **Browser errors** in the owner console. They need only one report, never send an alert, and cannot take the place of reports from the server itself.
- Self-hosted instances keep sending reports as before and need no changes. The receiver stores only a hash of the sending network, and deletes it after about a day.
- A Discord bot connects only to the server you picked in Discord, and only when you may manage that server.
- Choosing an account after signing in to a network now deletes the temporary sign-in as soon as the account is saved. Sign-ins nobody finished are deleted within about an hour. Earlier versions kept both, encrypted, in the database.
- OpenPost now deletes other credentials when their access ends: X messaging access of disconnected accounts, signing secrets of revoked webhooks and publishing service keys that were rejected.
- Upgrading clears what earlier versions left behind. Backups made before the upgrade still contain it, encrypted.
- Instance backups no longer include unfinished sign-ins, one-time codes or other short-lived credentials.
- OpenPost now reads every line of a repeated `X-Forwarded-For` header, so a proxy that adds its own line still gets each visitor counted by their real address.
- Signing out or revoking a token stops pending Inbox requests from receiving new messages.
- Invitations appear inside OpenPost only for accounts with a verified email address. Everyone else joins from the link in their invitation email.
- Pictures are opened in separate, short-lived processes with their own limits, so a damaged or huge picture can no longer stop the server or hold up other people.
- Several large photos at once can no longer use more memory than the server has. A small server refuses a picture it cannot open, such as a very large AVIF, and says to make it smaller or save it as a JPEG.
- Instance backups leave out MCP uploads that were not finished. After restoring one, ask for a new upload ticket.
- Before an AI client gets its token, OpenPost checks again that you may use the workspace. If that changed, connect again.
- Media addresses no longer accept a sign-in or API token as `?token=`, because addresses end up in logs and browser histories. Send the token in the `Authorization` header. Signed links that OpenPost creates keep working.
- OAuth token exchange and revocation now limit each network separately. Connected assistants and applications need no changes.
- A self-hosted server now accepts browser requests from other addresses only when you list them in `OPENPOST_EXTRA_CORS_ORIGINS`. Before, it also accepted a few addresses on `localhost`.
- Browsers are told never to store answers that can carry a new sign-in token or API key.
- The website, the guides and the UI library refuse to be shown inside other sites.
- An organization's sign-in provider now creates accounts only for email domains that organization has verified. If yours creates accounts on first sign-in, check **Verified domains** in the organization's single sign-on settings. People who are already linked keep signing in.
- The issuer of an organization's sign-in provider can no longer change while people are linked to it. Add the new issuer as another provider instead. The client ID and secret can still change.
- Upgrading marks an address as unverified when an organization's provider created the account outside its verified domains. Those people can still sign in with their provider. Signing in with a password may ask them once for a code sent by email, also where registration is closed.
- Confirming an email code no longer replaces the second factor. Accounts with an authenticator app or a passkey are asked for it before they are signed in.
- A domain your organization verified stays verified when you move it to another of your sign-in providers.
- Requests to other servers share one set of limits for time, size, redirects and where files may be uploaded. If a webhook or server address redirects, enter its final address.
- Error messages and delivery records no longer contain the private address of a webhook or an upload.
- Only a signed-in person can transfer an organization or change a member's role. An installed app cannot.
- Pages of the app no longer load browser plug-ins.
- OpenPost sends people only to ordinary web addresses when they connect an account, pay or approve an app.
- An address of any other kind that comes from a social network, another server or an import is no longer stored or returned by the API, including ones saved by earlier versions and files attached to direct messages.
- The web and mobile apps open only ordinary web addresses. Any other address is shown as text.
- A file uploaded straight to S3-compatible storage is now moved out of reach of its upload link before OpenPost checks it, so the file you review is the file that gets published. When OpenPost sends a file to a network itself, it also stops if the stored file no longer matches what was checked. Networks that download media from a link do not get this second check.
- Connecting a Mastodon or Pixelfed account keeps existing accounts on the same server linked to their original network. Posts to a newly connected server no longer have to wait for a worker restart.
- Signing out on a phone paired with a code ends that phone's access instead of only forgetting it.
- Signing out or switching accounts clears unsent text, drafts and cached cloud files from the browser. If cleanup is interrupted, OpenPost retries it before sign-in and keeps your video library and recoverable recordings for your account.
- Single sign-on refuses an identity provider when an endpoint it needs is missing from the discovery document or is not HTTPS, and the server log names that endpoint. A logout address that is not HTTPS is ignored, and signing out of OpenPost still works. HTTP still works for providers set by the operator of the server.
- Connecting a Telegram chat needs an administrator of that chat. Forwarded or edited messages and posts from a linked channel no longer count as `/connect`.
- API tokens can no longer change your personal account, connected apps, other tokens or the instance. Those need you to be signed in. Tokens still work with workspaces and, unless they are limited to one workspace, with organizations.
- Continuing a saved checkout checks again that you may manage the organization's billing.
- Connecting an account now saves only the identity the network confirmed for that sign-in. For Bluesky, the server must be the one named in the account's identity record. An account that moved to another server keeps its posts when you connect it again.
- Bluesky passwords and tokens stay with the account's own server. OpenPost no longer follows redirects from it, and it reads chats only from Bluesky's servers when Bluesky hosts the account.
- Reconnecting a Mastodon, Pixelfed, PeerTube, Lemmy or PieFed account finds the one you already have, however you type the server's address.
- Connecting dev/null now checks that the SSH key is on the GitHub account you entered.
- Workflows have size limits: 288 KiB for a field or the output of a step, 576 KiB for everything a step reads and 4 MiB for a run. A step that would go over stops before it does anything and says why. When the answer to a finished action is too large, the run keeps a short record of it.
- The webhook for X messages no longer signs anything that could pass for a message from X.

### Changed

- Installed apps no longer lose access after 90 days, unless the workspace requires single sign-on.
- Browser error reports to OpenPost name the code that failed, what called it and the kind of page. They still never include messages or addresses.
- Workflows and queued actions keep running after you sign out or a token expires. They stop when the person or app that asked for them loses access.
- The history of an image or video loads in pages. Cloud videos keep recent saves and fewer old ones, and always the checkpoints and edits needed for recovery.
- AI on OpenPost Cloud now has a monthly allowance for the whole organization: $10 on Solo, $20 on Team, $35 on Agency and $3 during a trial. Owners and admins see what was spent on what in **Plan and usage** and get a notice at 80% and 100%. At 80%, automatic image descriptions pause. At 100%, AI stops until the next month, while writing and publishing go on.
- X replies are read for up to 12 posts at once, newest posts first, spread over the day. Filter the Inbox by X to see when replies were last read and when that happens next.
- Viewers can connect an AI client to a single workspace. It can do only what a viewer may do.
- The phone app has four tabs, Today, Posts, Inbox and Analytics, and a Write button that is always in reach. Your workspace picture opens the menu with everything else.
- On iPhone the tab bar is the system's Liquid Glass. On Android it floats above your content.
- The phone opens on Today: how many people saw you, this week's posts, the next one with Edit and Move, and what needs you.
- Analytics on the phone leads with one number and its chart against the period before, in tabs for 7, 30, 90 days and a year.
- Posts on the phone opens on a week you can swipe, with the free times from your posting schedule. Tap one to plan a post for it. Failed posts come first in the queue with their reason.
- Writing on the phone fills the screen, with one tab per network for its own text, characters left and what it still needs.
- Publishing from the phone shows each network as it goes live, and what to do about one that did not.
- The phone Inbox puts who waits for you first, with a field to answer them right there. Chats are bubbles by day, and a message that was not sent says why and offers to try again.
- Ideas on the phone opens ready to write, and each idea becomes a post in one tap. Write with AI shows its four posts as they will look, and Media is a grid you can scroll quickly.
- The menu, links, video projects, appearance and sign-in on the phone share the same calm pages. Each link shows its clicks and copies in one tap.
- Posts on the phone are easier to scan: drafts start with a smaller writing box and list the latest edit first, and Queue groups posts by day and shows the full reason a post failed.
- The phone app opens straight into your workspace instead of waiting for the server, also when you are offline.
- Writing on the phone keeps the accounts and the publish time next to your text, and says there what each network still needs.
- Changes you have not saved on the phone are back when you open the post again, even after the app was closed. Drafts shows which posts have them.
- Ideas on the phone turns a note into a post draft in one step.
- The phone app shows which account you are signed in with, asks before it signs you out, and links to Help.
- Inbox on the phone groups messages by sender and day, keeps filters in one place, and lets you undo an archive.
- Analytics on the phone shows visibility, engagement and followers first. Tap a number to see its chart and which account it came from.
- Links, Media, Ideas, Video projects, Appearance and sign-in on the phone use the same spacing, rows and short labels.
- When a social network, Zernio, the AI service or the mail service cannot help, OpenPost says which one, what it could not do and what to do next. The API answers `424` with a stable code instead of `500`, `502` or `503`, and `501` for features the server does not have.
- When the AI service refuses the server's key, credit or model, writers read that AI help is not working right now instead of advice about keys and models they cannot change.
- `openpost auth logout --revoke` ends the command line's token before removing it from the computer. It replaces `openpost auth token list` and `openpost auth token revoke`, because a token can no longer list or end other tokens. Manage those in **Settings → You → Developer access**.
- After upgrading, OpenPost looks up failed Instagram posts from the last 28 days once and marks those that are live as published. Older ones need a check on Instagram.

### Added

- Copy new posts: choose an account you post on yourself, and OpenPost publishes each new post on your other accounts too. It waits until a thread is finished, keeps pictures and their descriptions, and splits long text where a network needs it.
- Posts that would lose something in a copy, such as a poll, wait for you as a draft, and a notification opens it. `#nocopy` keeps any post where it is. Posts the network marks as limited are never copied.
- You can copy from X, Bluesky, Mastodon, Pixelfed, Threads, Instagram, Facebook Pages and YouTube. A YouTube video is copied as its title and link. Threads, Instagram and Facebook Pages also work through Zernio. Where a network does not say who can see a post, the page tells you, and where too much is missing you check each copy first.
- A copy goes out by itself only as OpenPost wrote it. When you edit it, stop it, change the rule or a day passes first, it stays a draft for you. An account gets each post once, also when it is connected twice or in two workspaces.
- The API lists noticed posts with what became of each, and posts name the original they were copied from. The account export includes your rules and noticed posts.
- The phone app uses your workspace's own theme: its colors, font, corners and texture, in light and dark.
- Hold an inbox item on the phone to mark it as read or unread, flag it for follow-up, or archive it. Flagged items have their own tab.
- Open a file in Media on the phone to see it large and start a post with it.
- Plan a post for a day from the phone's calendar.
- Reconnect an account from a post that failed because its sign-in ended.

### Removed

- Identity providers no longer offer a sign-in handoff to phone apps (`/auth/oidc/handoff`, the `native` option and `OPENPOST_OIDC_NATIVE_CALLBACK_URL`). No OpenPost app used it, and a prepared link could pass someone's one-time sign-in code to another app on their phone. A saved value for the setting is ignored.

## [9.51.1] - 2027-01-01

### Changed

- Checkout says how many days are free next to what you pay today, and how to reach Rodrigo if your card causes trouble.

### Fixed

- When a bank declines the card check for a free trial, checkout now says why it can happen, suggests other ways to pay and lets you message Rodrigo in one click.
- The checkout header fits on the narrowest phones.
- Closing or reloading a tab no longer records a server error for the request it left behind, such as a Video Editor waiting for work from a connected agent. Real failures and server timeouts are still reported.
- Reloading an editor tab connected to an agent no longer fails the old page's disconnect request.
- The Image Editor works in a workspace without a plan or edit access. Formats, custom sizes, templates and opened images start a design on your device instead of failing.
- Recordings in a workspace without a plan or edit access are downloaded to your device instead of failing to save.
- LinkedIn posts, comments, analytics and imports no longer stop working when LinkedIn skips a monthly API version. OpenPost now falls back to the latest earlier version LinkedIn accepts. If you set `LINKEDIN_API_VERSION`, only that version is used.
- Moving between sign-in and sign-up keeps your plan, where you were going and the email you typed.
- Cancelling sign-up with Google returns you to sign-up with your plan. Before, you landed on sign-in with a message that sign-in had failed.
- Signing in with Google without an OpenPost account now takes you to sign-up.

## [9.51.0] - 2026-12-31

### Added

- Dutch is now an interface language. Choose Nederlands from the language menu or in profile preferences to use the app in Dutch, with dates and numbers formatted for the Netherlands. The offline page also shows Dutch.
- Configured provider apps now show their `app_fingerprint`, `provider_environment`, and (for federated networks) `instance_fingerprint` in **Settings → Instance → Configuration → Provider apps** and `GET /api/v1/admin/provider-apps`, with copy buttons for recording provider approval reviews.

## [9.50.1] - 2026-12-31

### Fixed

- **Character counts match what gets published:** Links on X and Mastodon now count the way the publisher counts them. File names such as `file.txt` and `Node.js` no longer count as links on X, and links with brackets, apostrophes or a port count as one link. Threads counts symbols such as ★ the same in every browser.
- **Saved Mastodon mentions:** A name saved for one instance is used there, even when a name for all of Mastodon was saved first.
- **Dialogs on a phone:** Closing a dialog or menu while you write a new post, by hand or with Back, keeps the post open on the same account. It used to load the post again once the draft had been saved, and could leave the editor when both happened at once. A page you open while a dialog closes stays open, and a copied tab no longer steps out of OpenPost.
- Deleting a destination that has already published or is currently publishing is now refused, and removing a thread part referenced by a published joined destination is refused without blocking removal of parts added later.
- Unsupported native poll options or invalid durations no longer leave partial poll settings or appended questions on a saved draft.
- New mentions cannot start or end with a space, while posts that already have such a mention still save and publish as before. Mentions reject control characters in provider keys, trimmed empty legacy mention ranges stay valid for delivery, and tracked links follow left-to-right URL detection on UTF-8 rune boundaries so embedded URLs inside another address are not rewritten.
- Workflow filter and sort steps support bracketed field paths such as `["a.b"]` and `[0]`, keep reading a field really named `[0]`, and condition equality normalizes `int`, `float64`, and `json.Number` values symmetrically while rejecting non-finite numbers.
- **Video projects:** Saving no longer sends settings that only came back in another order, and a recording cropped to its very edge keeps a visible picture.
- **Quick trim:** Short ranges that touch are joined instead of dropped, and removing a range no longer adds footage you did not select.
- **Back to a new post:** Leaving a post you just started and pressing Back, or reloading the page under an open dialog on a phone, opens that post again, also when you jump back past another new post. It used to show an empty editor at the post's address, as if the text were gone.
- **Thread splitter:** Every part fits the limit you set, including its part number. Links and Mastodon mentions inside a long word stay whole, and the space after a word that had to be cut is kept.
- **Video editor:** Trimming the start of a slowed-down or lower-frame-rate clip down to a single frame now keeps a valid source frame instead of collapsing the clip to an empty source range.
- **Workflow labels:** Fields with dots or spaces in their names are labelled correctly.

## [9.50.0] - 2026-12-31

### Added

- **Add a pause in the Video Editor:** make the pause after a sentence as long as you want without freezing the video. Agents name the length people hear, and the quiet that is already there counts. The recording shows its own quiet moments with the room sound, music plays on, graphics stay up, and everything after moves later on every track. Agents can add many pauses in one edit by word number.
- **Check cuts** listens again to the recording as it is cut now and names the places where a word beside a cut is no longer heard as it was, such as a clipped start or a piece left behind. Connected agents get the expected and the heard words with `speech.checkCuts`.
- **Voice for the whole video:** agents can turn on Enhance voice for every clip that speaks in one step, without touching the music.
- **Graphics that follow what you say:** agents can put any moment of an animation on the word it belongs to. The editor fits the parts in between and lets a picture wait while you are still talking. In a short pause before the next graphic it stays, so your face does not flash by between the two.
- Agents can change the colours, angle and opacity of a gradient without making it again, and list the fonts they can use, your brand fonts included.
- Connected agents get a list of problems with each image edit, with a fix they can send back, and can ask for a small picture in the same reply. New checks find words behind a picture and small pictures cut off by the edge.
- Video thumbnails are checked and shown the way people meet them: 320 and 168 pixels wide, with the video length in the corner. The checks cover words that are too small or too many, and anything under the video length or the corner buttons.
- An agent can make text fill its box, line up layers by their letters, and set an exact gap between layers.
- A finished export for an agent includes a link that saves the file for one hour.
- **Update a cut list without starting over:** when an agent sends a new list of cuts, unchanged clips keep their effects and sound settings, and graphics move with the moment they belong to.
- Assistants can swap a recording for a version cleaned, graded or repaired in another program, such as ffmpeg, without losing a cut or a word (`media.useVersion`). A sound file replaces only the sound.
- Assistants can import subtitles and cut lists straight from files in the connected folder.
- Speech cleanup in the Video Editor lists sounds without words, such as hesitations and breaths, so you or an agent can remove them.

### Changed

- Assistants now start with the Video Editor itself for transcribing, cutting, pauses, voice, checking and exporting, with the commands written out in order. Diagrams, animations and other graphics still come from any tool you like, as files, and programs such as ffmpeg stay welcome. The public guide has a section on editing a recording of someone speaking.
- **Better transcripts for agents:** when an agent names one of 25 European languages and your browser has WebGPU, the Video Editor transcribes with Parakeet instead of Whisper Base. It is several times faster and gets more words right. The first use downloads 1.2 GB. A model you chose in the editor settings stays.
- **Repeated takes:** the Video Editor finds sentences you said again even when you changed a few words, started in the middle, tried four times or waited a minute in between. It keeps the last complete take. Remove repeats cuts only takes whose every word is said again. The others wait in Review.
- An agent sees the takes that need a choice side by side, with word numbers and the reason, and cuts repeats, fillers and pauses in one step.
- Replies about long recordings are short and come in pages.
- Connected agents that build an edit with `timeline.assemble` now keep the sound of the clips. It is only off when the edit brings music or the agent turns it off.
- **Enhance voice** makes a talking recording sound much closer to a mastered one: room noise goes down without cutting pauses to silence, sentences are evenly loud, mouth clicks between words are repaired, and the voice reaches -14 LUFS by itself. Gaps of up to 10 seconds between clips play the room of the recording. Clips enhanced earlier keep their sound until you turn it on again.
- **Check mix** also measures room noise in the pauses, suggests Enhance voice when a voice is noisy or cannot reach the target, and always says what to do next or that nothing is needed.
- **Faster exports of videos with many cuts:** recordings from OBS and other screen recorders now keep almost all of their original pictures. In our test, a 5 minute edit with 112 cuts took 55 seconds instead of 3 minutes 37.
- Agents can place a title or template at the moment a word is spoken, wherever your cuts moved it.
- When an agent copies a page or makes other sizes of a design, it gets the new layers by name, so it can go on editing at once.
- The Image Editor reference for agents is much shorter and follows the editor you have open.
- Agents can undo several of their image edits, one after another.
- The first page of the Image Editor reference for agents is much shorter and starts with the steps for common jobs.
- **Faster work on long videos:** a two hour edit with thousands of cuts now opens in about 4 seconds instead of 36, and cutting, placing clips and checking the video no longer freeze the editor.
- Agents can look at the timeline and see running jobs while a slow job such as transcription is still busy.
- Agents get short answers on long edits instead of lists with thousands of clips.
- When no editor is open, agents get the link to open the right project.
- **Shorten pauses** measures the quiet in the sound itself, so it also finds short pauses and those the transcript hides inside a word. A pause inside a sentence gets short, one after a sentence a little longer, and a new topic keeps a real rest. Nothing gets longer than you recorded it, and no two words are ever glued together.
- Cutting words moves each cut to the quiet spot between the words that stay, and never through a breath in a pause. Cutting the start or the end also takes the silence beside it, down to a short lead.
- Connected agents can set the pause length for each place and see any pause that stayed longer than asked. `speech.checkCuts` gives a ready fix for a damaged cut and lists words that were probably only misheard apart from them.
- Adding a pause measures the quiet that is already there in the same way, so asking for one second twice adds nothing the second time.
- Connected agents get short answers on long edits: many removed words or added pauses come back as a count with a few examples, and `speech.checkCuts` answers in pages without listening again.
- **Faster sound checks and exports:** Check mix on a 6 minute edit takes 5 seconds instead of 25, and about one second after a small change. Exporting the sound of a long edit with Enhance voice is up to four times faster.
- Speech cleanup tells an assistant how many sounds without words are left, often false starts, and how to list them.
- **Faster transcription:** on our test computer, ten minutes of speech take 7 seconds instead of 23, and a 69 minute lecture takes about a minute and a half. Fewer words come out wrong.
- A long transcription saves its progress. If you close the tab, it continues where it stopped.
- **Check cuts** listens only around each cut and remembers the cuts you did not change. More than 100 cuts take about 5 seconds instead of 30 or more.

### Fixed

- **Check video** measures more by itself: it finds silences in a transcribed recording, compares pieces of one recording without asking for another analysis, and looks for black frames in every clip, large local files included.
- A word before a pause no longer lasts until the next sentence when the transcript puts a full stop after it, so shortening pauses finds that pause too.
- Check video reports a split second of a cut recording in which nothing is said, which shows as a flash.
- **Cutting an animated clip:** a zoom, move or fade carries on across a cut. Before, the part after the cut played the animation again from its start, so removing a word restarted the zoom. A cut title also no longer repeats its entrance and exit.
- Enhance voice gives all pieces of a cut recording the same volume, so the level no longer jumps between clips, and brings very quiet recordings closer to the target.
- Exporting a video right after transcribing it uses about 2.7 GB less memory, because the speech model is released first.
- Long exports with many cuts use a steady amount of memory instead of filling up the tab.
- Rounded shapes in templates made by agents keep their outline at the corners, and text no longer gets cut off when its box is too low.
- **Smart resize** keeps things that belong together side by side instead of pulling them apart in another format.
- Checks on video thumbnails no longer complain about a headline people can already read in a list, or suggest letters too wide for their box.
- Pages with a gradient background no longer export with a faint line along the top and left edges.
- A border that an agent adds to text goes around the letters instead of covering them.
- **Repairs for damaged cuts:** agents get the last cut first, so all repairs from `speech.checkCuts` can be sent in one call. Before, each one moved the next.
- **First check after reopening:** the loudness of each recording is now kept in the browser, so reopening a project with an hour of footage no longer reads all of its sound again.
- **Export a long video again after a small change:** the Video Editor now keeps the finished parts of the whole video, up to its storage limit, and renders only what changed. Before, it kept the first 24 MB and rendered the rest again.
- **Memory while checking the mix:** a speech model that only waits is unloaded first, which frees about 2.7 GB.
- **Export after adding or removing a clip:** the pieces after the edit are reused. Before, each one could take the picture number its neighbour already had, and was then rendered again by itself.
- **Agents checking a long export:** `export_preflight` names each reason once with a count, instead of once per cut. On 677 clips the reply went from 223 KB to 2 KB. It no longer suggests moving hundreds of cuts to keyframes.
- **Check mix** no longer reports the pauses in normal speech as sudden loudness jumps. It names a jump when the sound gets at least 8 LU louder or quieter and stays there.
- **Picked photos stay picked:** When you choose a photo for a template, an autosave that finishes at that moment no longer clears your choice.
- The Video Editor finds the pauses in a recording again when the microphone was muted for part of it.
- A transcript leaves out the marks a speech model writes for a sound it cannot spell. One of them could be thousands of characters long.
- A cut could leave a single frame of the removed part behind.
- Speech cleanup no longer lists the end of a word as a sound without words, so removing those sounds does not cut words short.
- Removing a word no longer takes a very short word beside it, such as "a" or "so".
- Remove fillers follows the spoken language. It no longer treats Portuguese "um" and "em", or German "er" and "um", as filler sounds.
- Shorten pauses also finds silence at the start of a video and in clips that earlier cuts left without words.
- **Word times stay exact in long recordings.** Every word was timed about 0.1% too early, half a second after ten minutes and several seconds in a long lecture, so cutting a pause could take the word after it. Holes in a recording's sound moved words as well. Words also last as long as they are spoken now, so their ends are no longer listed as unknown sounds. Transcribe a long recording again to get the exact times.
- **Transcribing an edited recording again takes one pass.** A recording cut into many pieces was read piece by piece.
- **Every word sits on its own sound.** About one word in five was timed partly or fully into the silence beside it. Cutting that silence then took the word out of the transcript and the captions while you could still hear it.
- **Check video** no longer reports a cut in the quiet beside a word as a cut through the word.

## [9.49.0] - 2026-12-29

### Fixed

- Pressing Ctrl+C or sending SIGTERM now cancels CLI commands, including long editor export downloads, and cleans up partial staging files.
- Saving the CLI configuration writes through a temporary file and atomic rename instead of truncating the existing file in place.
- `openpost auth logout` and `openpost instance remove` clear both keyring and file credentials even if one store fails, and `openpost auth status` uses the same token lookup order as authenticated commands.
- CLI commands bound HTTP error reads, keep `--json` stdout strictly parseable, handle piped stdin reliably, paginate editor lists cleanly, and preserve exit codes across concurrent uploads.
- The Docker container healthcheck follows `OPENPOST_PORT` and bypasses configured HTTP proxies so custom-port and proxied self-hosted instances report healthy status accurately.
- Full-text search tokenizes CJK, Arabic, and other non-Latin scripts consistently regardless of the PostgreSQL server locale.
- Mobile avatars with emoji or non-Latin names show the full first character instead of a broken glyph.
- Mobile inbox badge polling pauses while the app is in the background instead of running on an active timer.
- Mobile forms keep inputs visible above the keyboard, prevent duplicate submissions and concurrent offline video upload races, respect reduced-motion changes during celebrations, and fit narrow RTL screens cleanly.
- The TypeScript SDK and n8n node honor cancellation signals, polling deadlines, retry delays, and non-idempotent retry safety while validating attachments and malformed responses.
- Shared text counting fixes Unicode parity, mention offsets, email counting, and quadratic URL processing; query caches keep finite and infinite pages separate; video project normalization preserves concurrent edits; keyboard shortcuts handle IME and AltGraph input; and telemetry handles blocked storage cleanly.
- Shared panels, dialogs, popovers, sliders, and menus cleanly recover from interrupted drags, stale discard confirmations, and nested dismissal while restoring focus reliably.
- The calendar component no longer crashes on duplicate weekday keys, charts handle invalid geometry and extreme ranges cleanly, and long button/badge labels wrap without overflowing narrow RTL screens.
- Leaving Notification preferences, Queue reminders, Schedule settings, or owner reply/email forms with pending edits now saves or prompts instead of silently dropping changes, and concurrent workspace or branding saves no longer overwrite newer edits or write to the wrong workspace.
- Switching workspaces from the command palette now waits for the unsaved-changes confirmation and rechecks access before navigating away.
- Rapidly switching threads, filters, dates, accounts, or plans across Inbox, Analytics, Publications, Media, Today, Calendar, Composer, and Checkout no longer flashes stale responses, triggers duplicate submissions, or uncovers an outdated Paddle price event; large Analytics datasets no longer overflow the call stack.
- Cancelling or losing focus during Recorder hide-box/stream actions, Video Editor timeline drags, Image Editor strokes/pinch/panel resizes, Workflow canvas drags, or Media reorders no longer leaves interactions stuck or leaks camera/screen/microphone streams; Image Editor and Screenshot Templates flush pending autosaves when hidden.
- Blocked browser storage no longer crashes workspace loading, inbox sends, workflow views, or editor recovery; avatars with emoji or non-Latin names no longer split characters; narrow 320px RTL and 200% enlarged-text layouts no longer overflow or clip primary actions.

### Changed

- The mobile app uses shared grouped rows, animated segmented controls, haptic press feedback, and confirmation drawers instead of system alerts across Posts, Inbox, Media, Analytics, Scratchpad, More, shared content, and onboarding.
- Release Android APKs enable R8 shrinking, resource shrinking, English resource filtering, and mobile ARM ABIs, while deferring non-critical startup work for faster launch and smaller downloads.
- Older account, approval, review, onboarding, search, profile, and settings screens now match the rest of the web app with hairline sections, shared dialogs and sheets, keyboard focus states, and reduced-motion support.
- Menus, selects, and popovers open from their trigger control, and phone-width dialogs adapt cleanly into sheets.
- Startup loads only the default theme fonts, defers occasional dialogs and editors until opened, and cuts idle work across themes, icons, and dithered surfaces.
- Settings search now indexes App name, App logo, AI spend, and Hosted provider health.

## [9.48.1] - 2026-12-29

### Fixed

- Generating posts from a video with direct OpenAI models now samples keyframes from the clip instead of failing with a request error.
- Direct media uploads retry temporary server errors when finishing an upload, clean up failed single-file uploads, and no longer leave stuck unfinalized files in the Media library.
- TikTok comment sync waits until TikTok assigns a video ID instead of failing repeatedly on publish receipts, and uses the video link once it is available.
- Opening `/video-editor/new` or Quick trim in a workspace without an active plan now falls back to a local folder on this device instead of failing to create a Cloud project.

## [9.48.0] - 2026-12-28

### Added

- A connected agent now gets one page that explains how to make a video with you: cut it, add motion graphics made with any tool, ask you to approve, and export. Clients that list prompts show it as **Make a video together**. [#658](https://github.com/getopenpost/openpost/issues/658)
- Leave notes on your video: press **N**, write what should change and circle the part you mean. Your agent reads them, answers each one, and asks you to approve the cut, the storyboard and the final video. Notes stay with their moment when the edit around them changes. [#658](https://github.com/getopenpost/openpost/issues/658)
- When a file in your connected folder is saved again, by you or by your agent, its clips show the new version and keep their place, trims, effects and animation. This makes graphics from HyperFrames, Remotion and similar tools easy to change after they are on the timeline. [#658](https://github.com/getopenpost/openpost/issues/658)
- A mask can apply to the next layer only, so a masked graphic no longer cuts into the video below it. Agents can set masks and blend modes too. [#658](https://github.com/getopenpost/openpost/issues/658)

### Changed

- Agents make a video in far fewer steps: one call can import, place and transcribe, words are cut and graphics placed by word number, and a request for your approval returns your answer. Replies are much shorter, which makes each video cheaper. [#658](https://github.com/getopenpost/openpost/issues/658)
- One undo takes back everything an agent changed in one request. [#658](https://github.com/getopenpost/openpost/issues/658)
- An agent can undo several of its own video edits in a row. It still never undoes yours. [#658](https://github.com/getopenpost/openpost/issues/658)
- **Replace media** swaps a picture for a video, or the other way round, and keeps the clip's place and look. [#658](https://github.com/getopenpost/openpost/issues/658)
- Videos with a transparent graphic on top export about twice as fast. In a test with 5 seconds of 1080p, a transparent WebM went from 11.8 to 6.4 seconds and a ProRes MOV from 14.3 to 6.6. [#658](https://github.com/getopenpost/openpost/issues/658)
- Folder imports skip `node_modules`. [#658](https://github.com/getopenpost/openpost/issues/658)

### Fixed

- A transparent MOV could lose its transparency in the preview after the project was opened again. [#658](https://github.com/getopenpost/openpost/issues/658)
- A new name, note or canvas size set while a Cloud Video Project was saving could be lost. [#658](https://github.com/getopenpost/openpost/issues/658)
- Relinking a video right after opening its project could keep showing the old file in the preview. [#658](https://github.com/getopenpost/openpost/issues/658)
- Agents that cut words from separate parts of a clip no longer lose the speech between them, and the reported length counts the pauses that go too. [#658](https://github.com/getopenpost/openpost/issues/658)
- Words before a pause now end when the voice does. Transcripts used to stretch them to the next sentence, which hid the pause from cleanup and kept the caption on screen. [#658](https://github.com/getopenpost/openpost/issues/658)
- Cutting words after a pause no longer leaves the first moment of the cut word in the video. Words now start when the voice does, so captions and graphics placed on them do too. Transcribe a recording again to get this for one you already have. [#658](https://github.com/getopenpost/openpost/issues/658)
- Cutting words next to an earlier cut no longer leaves a short sound between them. [#658](https://github.com/getopenpost/openpost/issues/658)
- Shortening pauses no longer leaves short silent clips where a pause meets an earlier cut. [#658](https://github.com/getopenpost/openpost/issues/658)
- Replacing a clip's media with a file of the same length keeps every frame. WebM files could come out one frame short, which flashed the layer below. [#658](https://github.com/getopenpost/openpost/issues/658)
- **Save current frame**, **Copy frame**, **Check mix** and the button that makes an export instant work again. They stopped with an error in the released app. [#658](https://github.com/getopenpost/openpost/issues/658)

## [9.47.0] - 2026-12-28

### Changed

- After you verify a new Cloud account and acknowledge the privacy policy, the founder’s private Discord notification includes your name, username, email, signup time and a link to your customer record. Only the owner can open the record.

## [9.46.0] - 2026-12-28

### Fixed

- When OpenPost rejects a workspace or draft save because the browser and server disagree on the site address, the error now points to the public URL and reverse proxy settings. [#657](https://github.com/getopenpost/openpost/issues/657)
- When you switch connections on Facebook, Threads, Instagram or LinkedIn, Analytics counts a post published through OpenPost once, even if it also appears in the new connection’s history.
- Adding a post link during a backfill keeps your place in the account history.
- Server admins connecting Instagram directly now see a reminder to accept the tester invitation if their Meta app is in development.

### Added

- Analytics can include reposts from direct LinkedIn and Threads connections when the network returns your repost with its own ID. Personal LinkedIn profiles need approved post read access.
- New eligible accounts bring up to 90 days of posts into Analytics. Choose **Include posts made elsewhere** to change the window or stop tracking.
- Select a LinkedIn personal profile to see daily totals across posts when LinkedIn grants access. Eligible Instagram accounts connected through Facebook Login can track active Stories.
- Direct X accounts can track original posts and quotes with a workspace budget. Paid reads stay off until you approve them.

### Changed

- Analytics groups inactive accounts under **Past connections**. You can still select them to see earlier results.
- OpenPost checks recent posts during backfills and collects Bluesky and TikTok metrics in batches.

## [9.45.0] - 2026-12-28

### Added

- Track reactions on new Telegram channel posts, including posts you send outside OpenPost. Turn on **New posts from now on** for a connected channel. Telegram bots cannot read earlier posts. [#659](https://github.com/getopenpost/openpost/issues/659)
- See Slack channel members, reactions and replies on bot posts, PieFed account totals and Snapchat Public Profile subscriber counts when available. Slack message metrics require `reactions:read`. [#659](https://github.com/getopenpost/openpost/issues/659)

### Fixed

- Analytics can keep measuring posts while history discovery waits for its daily limit. The first reading of an older post sets its baseline, and later gains that day now count. [#659](https://github.com/getopenpost/openpost/issues/659)
- Mastodon and Pixelfed imports now accept only public original posts. History collection can continue past a full page of filtered posts. [#659](https://github.com/getopenpost/openpost/issues/659)
- Older Pins can refresh again. Analytics keeps lifetime reactions and comments separate from recent saves, checks which account owns each post and uses the selected YouTube channel’s reporting dates. [#659](https://github.com/getopenpost/openpost/issues/659)

## [9.44.1] - 2026-12-27

### Fixed

- Automatic backfill in Analytics now collects metrics for LinkedIn Page posts that previously appeared without numbers. [#634](https://github.com/getopenpost/openpost/issues/634)

## [9.44.0] - 2026-12-27

### Added

- **Automatically backfill posts you published outside OpenPost.** In Analytics, choose **Include posts made elsewhere** and select the last 30, 90 or 365 days, or **All available and new posts**. OpenPost finds posts from the connected account, skips duplicates and keeps checking for new ones. No links or reposting needed. [#634](https://github.com/getopenpost/openpost/issues/634)
- Older posts keep their original dates. You can see the metrics the network shares now and follow changes from the first reading. To track just one post, paste its link. You can also set up backfill or add a link through MCP.

## [9.43.1] - 2026-12-27

### Fixed

- Telegram no longer retries channel updates that arrive before you connect the channel or after you disconnect it.
- When Zernio limits sign-in attempts, OpenPost tells you to wait before trying again.
- If a v7 import fails after saving your data to PostgreSQL, the startup message explains how to resume safely.
- Resolved self-hosted errors stay quiet on older releases, even when another installation reports them. The owner console still counts repeats and flags regressions.
- On Cloud, the profile menu no longer repeats the chat or customer inbox shortcut already in the sidebar.

## [9.43.0] - 2026-12-27

### Fixed

- A workflow now waits for Build draft with AI to finish retrying. A temporary review rejection no longer stops the workflow while the draft is still being built.
- Clearing or disconnecting the last source account no longer switches a repost rule to all compatible accounts. Pausing a rule keeps its existing account choices.

### Changed

- Cloud owners can open customers, conversations, issues, and billing directly from the OpenPost section in Settings. Customer photos and filter icons help identify accounts and narrow the list.
- GitHub issues sync in the background. OpenPost assigns priorities automatically and keeps any priority you set yourself.
- The owner’s profile shortcut opens the customer inbox. The feedback shortcut stays aligned with its menu label.
- Dropdowns use the same keyboard controls and styling throughout OpenPost. You can search long lists such as time zones.
- Automatic repost rules show which accounts repost and when. The schedule starts when the original goes live. You can set a cutoff, add engagement conditions, or change the schedule for one post.

## [9.42.0] - 2026-12-27

### Added

- The Hosted owner can reply to founder chat, track signups, publishing and messages over 14 days, follow up on trials, review grouped issues and manage Paddle coupons in Settings. Customers keep the same conversation in OpenPost.
- The Hosted owner can review and send a personal email to one or more customers. Each person receives a separate message and can unsubscribe from check-ins.
- Rodrigo can now check in with you after you sign up for Cloud. Select **New message from Rodrigo** to read and reply in OpenPost. [Watch the demo](https://openpo.st/changelog-clips/founder-first-message.mp4)

### Changed

- Founder chat opens in a side panel on desktop and a drawer on phones. The message box stays in reach while you scroll through replies or add a screenshot.
- Self-hosted admins can manage local users without Cloud plan or Paddle controls.

### Fixed

- Repeated diagnostics from a restarting installation now update one Discord message. It explains what failed and what to check, with a count and the latest failure time.
- When you can’t save a video to OpenPost Cloud, the editor explains whether you need a plan or edit access. You can keep the name and format and save on this device instead. [Watch the demo](https://openpo.st/changelog-clips/video-project-access.mp4)

## [9.41.0] - 2026-12-27

### Added

- On OpenPost Cloud, choose **Message Rodrigo** during signup or anytime from your workspace to ask the founder a question, report a bug or share an idea. Your conversation stays with your account across workspaces. Replies appear right in OpenPost. A dot on the button shows when there’s a new reply. [Watch the demo](https://openpo.st/changelog-clips/message-founder.mp4)

## [9.40.0] - 2026-12-27

### Added

- Delete up to 100 drafts at once in Posts. Search to narrow the list, then choose **Select drafts** and **Select all**. If a draft changed or couldn’t be deleted, it stays selected and you’ll see why. The API, CLI and MCP also support batch deletion. [Watch the demo](https://openpo.st/changelog-clips/batch-delete-drafts.mp4)
- Sync comments on posts published outside OpenPost into Inbox for supported accounts, controlled per account under **Inbox activity** in Account Details and the post-connect feature setup dialog.
- Receive instant Zernio v2 comment webhooks (`comment.received`, `comment.updated`, `comment.deleted`) alongside budgeted background polling for instance-managed Zernio accounts.
- Select one YouTube channel in Analytics to see current subscribers and explore daily views, watch time, subscribers gained and lost, likes, comments and shares. (#644) [Watch the demo](https://openpo.st/changelog-clips/youtube-channel-daily-analytics.mp4)

## [9.39.0] - 2026-12-26

### Added

- Right after you connect an account, OpenPost asks what to sync: direct messages, comments and mentions, analytics, and Grow where the network has it. Skip it to keep the defaults, or change it later in the account's details. [Watch the demo](https://openpo.st/changelog-clips/choose-what-to-sync.mp4)

### Changed

- An empty Inbox now says what will arrive there: comments on posts you publish with OpenPost, and mentions and reviews from the last 30 days. Older comments aren't imported.

## [9.38.1] - 2026-12-26

### Fixed

- The screenshot in Send feedback now looks like your screen at any browser zoom, with the right line breaks and spacing, and without extra scrollbars. It is also ready faster.
- Shared chart images keep their dates on one line at any browser zoom, and use your theme's font.

## [9.38.0] - 2026-12-26

### Changed

- Text boxes, selects and grouped fields now share one set of sizes, so fields side by side match each other and the buttons next to them.
- Buttons only grow for fingers. In a narrow window with a mouse they keep the height of the fields beside them.
- Dialogs, cards, popovers and menus use slightly larger text that is easier to read.
- Video and image editor panels show labels, values and units at one size, with controls lined up down the whole panel. Number fields are only as wide as they need to be and sliders are longer. The Image Editor's text, shape, image, effect and background settings use the same rows. The reset arrow sits beside a label once its value has changed.
- Slack and WhatsApp use one-color marks like the other networks.
- Calendar days are larger, with full-size touch targets on phones.
- Every style a theme picks for buttons, fields, checkboxes, switches, badges, cards, lists, dialogs, menus and page numbers now shows. Many of them had no effect before.
- Page textures, line width, dashed lines and shadows from a theme now show across the app.
- The Flat and Soft themes use filled fields, and badges in most themes are a plain tint without a border.
- **Themes are made on ui.openpo.st**: It replaces the theme editor in the app. **Settings → Name, logo and themes** keeps your organization's themes, its default, and the theme of each workspace, and opens any theme on ui.openpo.st to change it.

### Fixed

- Inbox search and filters get their own row when the window is too narrow for them beside the tabs.
- Buttons whose text can wrap, such as Choose image in Settings and the suggested ideas after a brainstorm, are as tall as their text.
- Dragging a gradient stop in the Image Editor no longer stops partway.
- Small fields no longer show oversized text on desktop, and small text in the editor panels is easier to read.
- Messages that stay on screen always have a close button, and Undo is no longer oversized on touch screens.
- Screen readers say which account moved when you reorder a Social Set.
- Text areas open at the height meant for them.
- Disabled tabs look disabled, and rows of tabs scroll when they do not fit.
- The activity heatmap leaves enough room for its day names and shows its marker only while you point at a day.
- Submenus open in full view again in every menu, such as Color and Arrange when you right click a clip. They were cut off at the edge of the menu that opened them.
- Submenus keep opening after a menu closes while the pointer is still moving back from one.

### Improved

- Pick colors from one large field with a hue strip below it, everywhere a color can be chosen. Exact hex, HSL and RGB values are still there to type.

### Added

- **Make a theme with everything in view**: [ui.openpo.st](https://ui.openpo.st) shows OpenPost's components, dialogs and real pages, such as Analytics and the composer, in the theme you are making. No account needed.
- **Import a theme**: Add a theme from a link or a file, see the app in it first, and save it as a new theme or in place of one you have. Fonts come along.

## [9.37.1] - 2026-12-26

### Fixed

- Codex can connect to OpenPost when it selects a local callback port during MCP sign-in.

## [9.37.0] - 2026-12-26

### Added

- Instance admins can see estimated AI spending by feature, user, model or UTC day in Settings → Instance. Select a user to see what they used. Calls without a price are counted separately.

### Changed

- OpenPost Cloud uses OpenAI’s global API for writing, editor assistance, decisions and images. The updated privacy policy explains what each tool sends and how long OpenAI can keep it.
- Self-hosted servers can use one OpenAI project key for all remote AI tools. Existing provider settings still work when direct OpenAI is off.
- Speech cleanup uses Silero VAD 6.3 to find short pauses more accurately on your device. The speech detector download drops from 2.33 MB to 1.25 MB.
- The Video Editor now uses Parakeet Ultra for the fast transcription option. The first time you pick it after updating, your browser downloads the new model.
- Refreshing OpenPost is up to three times faster. Your browser keeps the page and your last accounts and Social Sets, shows them at once, and OpenPost corrects them if something changed. Signing out removes what your browser kept.
- After an update, OpenPost replaces a page your browser kept with the new version, unless you are already using it.

### Fixed

- OpenPost no longer downloads some of its style files twice each time it opens.
- OpenPost opens on the **Start page** you chose, also in a tab that showed the composer before. A new post you started yourself still stays when you refresh.
- **New post** opens the composer in a new tab, on a sent post and on error pages, whatever your start page is.
- Words typed while OpenPost opens stay in order. On a busy computer the cursor could jump to the front of the post for a moment.

## [9.36.0] - 2026-12-26

### Added

- **Check mix** in the Video Editor mixer measures how loud your video is, finds music that covers speech and sudden jumps, and fixes them in one step you can undo.
- Find the beats and the quiet and loud parts of a song, then move your cuts onto the beat.
- Connected AI assistants can look through a whole folder of clips at once, suggest the best moments, listen to up to a minute of sound, and spot silence or black frames before you export.
- **Check video**, next to Export in the Video Editor, looks for gaps, text that overlaps or disappears too fast, words cut in half, missing files, black frames and more. Click a problem to go to it, or press **Fix** when there is a safe fix.
- **Go to a time from an older export** in the time field finds where a moment from an earlier export is now, so feedback such as "cut 26:30" still works after more edits.
- Connected AI apps can place up to 400 clips at exact times in one step (`timeline.place`), run the same checks (`timeline.check`), translate times from an older export (`export.mapTime`) and read long timelines in short lines (`timeline_inspect` with `compact`).
- When an assistant builds an edit from a recording it studied with `media_parts`, the reply now warns about clips that contain a stretch where almost nothing moves, with its seconds. This catches moments when the person stopped or left the room in the middle of a long take. It also lists parts in between that the edit leaves out, so an exercise or a step is not forgotten.
- Control open Video and Image Editors from the terminal with `openpost editor` over the shared `/mcp` contract: list and select sessions (`list`, `use`, `status`), browse live commands (`commands`), run single or batch commands (`run` with `--arg value`, `--json`, and `--dry-run`), use short forms (`import`, `build`, `sync`, `speed`, `captions`, `check`, `frame`, `export`, `undo`, `redo`), and manage git-tracked custom GLSL transitions and effects (`define`, `definitions`).
- Make your own transitions and effects in the video editor. Move a shape, logo or video mask across a cut, or write shader code in the open gl-transitions form. Your settings appear in the inspector, and what you make can be saved to your library, shared as a file and used in other projects.
- Assistants connected through MCP can define, test and apply transitions and effects, and build animated blocks with text, shapes and images in one call.
- Template fields can hold images, so each copy of a template can show its own picture.
- Edit by talking in the Video Editor and the Image Editor. Each change shows up as it happens, with a small before and after picture, and every request has its own Undo.
- Describe what you want to make on either editor's start page. A new project opens in a fitting size and the Assistant makes the first version.
- Say "this" or "here": the Assistant knows what you selected and where the playhead is. Add pictures and files to a request, or type / for ideas that fit the selection.
- Assistants can make a whole carousel in the open Image Editor with one call, fill a design or template from a list of rows, and make copies for other networks.
- Assistants can use nearly everything in the Image Editor: text styles, effects, color grading, background removal, brushes, brand kit, templates and versions. They see all pages in one preview and export them together.
- The export dialog lists what is worth a look before you post, such as text that is too small or hard to read, with a Fix button where one is safe.
- In the Image Editor, a small toolbar beside the selected text, picture or shape holds the changes people make most: font, size and color, replace, remove background, crop and fill.
- Double-click a picture in the Image Editor to replace it, or drop an image file on it to swap it in place.
- **Style all pages like this one** gives every page of a design the same background, fonts, text sizes and colors. Agents can do it with the `page.style` action.
- Layers show and snap to equal gaps between their neighbors while you drag.
- Screen recordings can zoom in on every click with one button. OpenPost finds clicks and typing in the picture, so it also works on recordings from other apps. The zooms stay editable.
- **Speed up quiet parts** plays the parts of a screen recording where nothing moves and nobody talks at four times the speed, with a small sign on the picture.
- **Follow the speaker** works with separate audio files and with two people on the left and right of one recording. Choose a wide shot for the moments when several people talk or nobody does.
- Line up recordings of the same moment by their sound in the Video Editor. Select clips on the timeline, or files in the Media panel, and choose **Sync by sound**. Files that repeat or match nothing are left alone and reported.
- Shift the sound of an audio clip by milliseconds in the inspector.
- Sort media by when it was recorded.
- Connected assistants can compare recordings, line up clips and see when each file was recorded.
- Match the colors of clips or cameras: on the Color page, in the Cameras panel or from the clip menu, pick the clip that looks right and the others get its brightness, white balance, contrast and color strength. The result is ordinary color settings you can keep changing.
- HDR phone video now keeps natural colors in thumbnails, the paused preview and the exported video, and Media info shows when a clip is HDR.
- Split screens in the Video Editor fill every cell, with no black bars. Choose Fill or Fit for each clip and drag its picture to frame the subject. New layouts: three in a row, one big with two small, four corner positions for a small picture, a vertical clip beside a wide one, and two or three vertical clips.
- **Fill the sides** puts a blurred copy, a plain colour or a second clip beside a vertical clip in a wide video.
- Select clips in the Media panel and choose **Add as split screen**. They start together, last as long as the shortest one, and one clip keeps its sound.
- Select photos and choose **Add as slideshow**. Order them by list, date taken or name, add slow movement and transitions, pair vertical photos, and end with the music.
- Assistants connected through MCP can do both in one step with `layout.apply` and `photos.slideshow`.
- Video Editor: keep a logo in a corner for the whole video. Right-click the image and choose **Keep in a corner**. Agents can do the same for many images with one `item.pinToCorner` call.
- Video Editor: select every shot of one camera with one click on the Color page, and change the camera of a selected shot in the inspector.
- Video Editor: duplicate the main sequence, for example to make a vertical version. A logo keeps its size and corner when you fill the new frame.
- The Video Editor prepares your export while you pause editing, so pressing Export often finishes in about a second. After a small change, only the parts you changed are rendered again. To turn this off, open Editor settings > General and switch off **Prepare exports while I edit**.
- `clip.speed` changes many clips in one call and one undo step, and returns where each clip now starts.
- `clip.speedRamp` lets connected AI apps set or clear a speed curve on one or many clips.
- **Steady:** Smooth handheld camera shake in the Video Editor, or lock the shot still, with a live Strength slider and automatic crop.
- **Follow object:** Track a moving subject in a video clip so titles, stickers, shapes, or zoom move with it.
- **Hide an area:** Blur, pixelate, or cover faces, plates, or screen details in the Video Editor and after recording.
- Video Editor: **Keep in a corner** works for a video over another clip, such as a camera over a screen recording.
- Video Editor: pick a circle, star, heart or diamond when you create a transition.
- Video Editor: when a trim or delete leaves black on the main video track, a notice offers **Close gap**.
- Video Editor: after lining up two or more videos by sound, a notice offers **Cut between cameras**.
- Video Editor: lower music under speech from the music clip too. It lists the clips that lower it.
- Video Editor: import a whole folder, with its subfolders, from the Media panel.
- Video Editor: select several files in Media and place them on the timeline one after another with one click.
- Export a 1080p video project at 4K. Text and shapes are drawn at the new size, and zooms into a 4K recording keep its detail.
- Replace the media in a video clip and keep its place, look, titles and transitions. Duplicate a finished project, replace the recording, and the next video already has your style.
- Choose the easing of a text animation: linear, ease in, ease out, ease in/out or overshoot.
- Video Editor: cut between two to nine recordings of the same moment. Choose **Cut between cameras**, then press 1 to 9 while playing, or let **Auto cut** follow the speaker, a steady interval or the beat. One sound plays under every cut, and agents can set all the cuts at once.

### Changed

- The Assistant asks before it removes more than half of a video or deletes pages.
- When the Assistant is not available, its button opens a panel that says why and what you can do, including using your own AI app.
- The Assistant's conversation stays when you reload the page.
- Adding many clips or photos to the Video Editor at once is faster, because several are read at the same time.
- Finding scenes in a video is about 4 to 20 times faster and finds the same cuts.
- Clip thumbnails and AI listening results stay saved, so reopening a project shows them at once.
- Connected AI apps get previews and export results sooner.
- Video exports use the hardware encoder of your computer or phone when it is faster. The editor first checks that it works, and goes back to the normal encoder by itself if it is slow or fails, so the export still finishes.
- **Upload** in the Image Editor opens your files directly, and the Add panel closes once something lands on the page.
- Export opens on the destination and scale you used last. Copies in other sizes start from the smart layout instead of shrinking the design to fit.
- Undo is in the Image Editor header on phones. Add page and Duplicate page stay visible under the design; other page actions are in one menu.
- The Image Editor uses plainer names: **Turn into an image**, **Merge with layer below**, **Merge selected layers** and **Merge all layers**.
- The Image Editor start page shows a picture of every design, also of ones you never exported. With no saved designs, templates follow the formats directly.
- The Image Editor keeps up with the pointer on large photos and busy designs. The canvas draws only the pixels your screen shows, moving a layer reuses its picture instead of drawing it again, and large photos open from smaller copies prepared in the background. The color picker, selections, erasing and exports still read the design at full size.
- Color, blur and shadow sliders follow the pointer more closely on large photos, and a layer starts moving as soon as you press it.
- Opening a design or switching pages shows its last preview until the page itself is ready.
- Page thumbnails and exports reuse their renderers, and image encoding and background-removal preparation run off the main thread.
- AI tools can now find every Video Editor command by describing it in everyday words, such as "slow motion" or "louder", even before the editor is open. Each command explains what it does and what it needs.
- AI assistants connected through MCP now start with a short list of everyday tools instead of all 116, about 10,000 tokens instead of 72,000. They find every other tool, and every Video Editor command, with a search.
- Pick what an assistant sees under **Settings > You > Developer access**: everyday tools, some groups such as Video or Inbox, or everything. The address and the bridge command update as you choose. The same choice works with `?tools=video,publishing` or `?tools=all` on the address and `--tools` on `openpost-mcp`.
- Tool search understands everyday words, can list the tool groups, and keeps its answers short.
- Some editor tools that belong together are now one tool, such as undo and redo. The old names keep working.
- Auto balance looks at several moments of a clip instead of one frame, ignores burnt-out areas, and works on many clips at once.
- Editing a long video stays smooth. Changing a clip's settings while the Speech panel is open no longer stutters, and dragging clips, scrolling the timeline, Undo and Redo respond sooner.
- Videos export faster when they use split screens, blurred backgrounds, sharpen, vignette, karaoke captions or color lookup files.
- The Video Editor downloads about 1 MB less before you can start editing.
- Exports take less memory and a little less time, most of all with photos, vertical videos from 4K phone recordings and color changes. A computer with little memory can use more of its processor for 4K recordings.
- Exporting a long recording right after adding it is much faster. The small preview copy the editor makes in the background now waits until the export is done.
- More video exports copy your original pictures instead of making them again, which is faster and keeps their quality. This now works for cuts in the middle of a clip, for clips with a higher bitrate or frame rate, and under captions or titles that move.
- **Details** in the export dialog, and `export_preflight` for agents, say which clip or setting makes an export slower, and offer a one-click fix such as **Use Standard** when there is one.
- Video Editor: the Cameras view shows which sound plays and says which camera the others are matched to. Color matching no longer oversaturates skin.
- Video Editor: captions start a new line after a long pause, so an answer does not appear under the question.
- Video Editor: the transcript puts a question and its answer in separate paragraphs, so a whole answer is easy to select.
- Video Editor: on phones, Speech has its own button in the bottom bar and more room for the transcript. Double-tap a word, then tap another, to select everything between them.
- Video Editor: new text is ready to type over as soon as you add it. Press Escape to go back to the timeline.
- Video Editor: new text has a thin dark outline, so it reads on light and dark pictures. Text already in your projects stays the same.
- Video Editor: **Zoom on clicks** is the one button for automatic zooms. **Find activity** is gone.
- Video Editor: a title with text motion says when a motion preset plays on top of it.
- Video Editor: text shows in the preview while you type it.
- Video Editor: export starts on **In/Out** when In or Out is set.
- Video Editor: the bar on the left has a word under each icon.
- Video Editor: paused cameras in the **Cameras** view show the color they have in your video.
- The command menu finds Video Editor actions by what they do: type "zoom", "speed", "blur" or "hide" to zoom on clicks, speed up quiet parts or hide an area on the selected clip. Entries that only worked for agents are gone.
- Picking a text animation or its easing plays it once.
- Transitions go between any two touching clips, including clips you never trimmed. A clip with no footage left past the cut holds its first or last picture.
- Clicking a transition with nothing selected adds it at the cut nearest the playhead.
- **Zoom on clicks** stays on what was clicked when the click opens something elsewhere, joins changes that happen together, and moves the playhead to the first zoom so you see it. The inspector section is now called **Zoom**, and each zoom has its own delete button.
- Video Editor exports finish much faster when whole frames or parts of the picture stay still, such as screen tutorials, slideshows, title cards, freeze frames, paused recordings, podcasts with a still background and 30 fps clips in a 60 fps project.
- AI assistants can now make a video clip longer again, and move the clips after it, when trimming.
- AI assistants can now upscale or smooth several video clips at once.
- AI assistants can now find Image Editor commands with a search, the same way as Video Editor commands.

### Fixed

- Adding several files with sound the browser cannot read now asks about each one. Before, only the last question counted and the other files were skipped.
- Aligning or distributing a group now moves what is inside it.
- Using the Magic eraser in a cropped picture no longer brings back what the eraser removed before.
- Resizing a design keeps a painted overlay or gradient over the whole page.
- Assistants can write a price such as $5 on a video. It was read as the result of another step.
- Blurred photos wider or taller than 4,096 pixels no longer lose part of the picture in the Image Editor and its exports.
- Exports that mix HDR and normal clips no longer show the HDR parts with wrong colors.
- The Video Editor preview shows cropped clips that fill their frame the same way the exported video does.
- Video Editor: **Check mix** no longer closes the editor with an error.
- Video Editor: a talk filmed with several cameras is transcribed once, from the sound that plays, instead of once per camera shot.
- Video Editor: the text of **This clip** stays after words or pauses are cut from it.
- Video Editor: a text style is added at the playhead when the selected text is not on screen there, instead of silently changing it.
- Video Editor: the next name opens on its first line, so typing it no longer replaces the subtitle.
- Video Editor: clip pictures on the Color page show for every shot, and the preview controls fit at narrower widths.
- The Video Editor preview no longer stays black when a clip is placed right after it was imported.
- Changing the speed of a video clip now moves the clips after it, so no black gap appears, and captions, titles, markers and transitions stay with the picture. Background music plays on without a cut.
- You can slow down a clip that has another clip after it. Turn on **Keep other clips in place** in the Speed section to leave the rest where it is.
- Video Editor: Delete and Backspace remove the selected hidden area instead of its clip.
- Video Editor and Image Editor: on phones, notices no longer cover the bar at the bottom.
- Video Editor: closing one gap no longer deletes a title or picture over it.
- Video Editor: a logo in a corner stays in that corner when you change the format.
- Video Editor: making a camera group no longer leaves empty tracks behind.
- Notices no longer stay on screen when the pointer rests on them.
- Video Editor: the full screen button no longer falls off the preview bar on a laptop screen.
- Video Editor: wide and square clips and photos can have a blurred background in a vertical video.
- Video Editor: **Vertical 1080 × 1920** stays selected in the Export window, and every preset says what it is for.
- A change the Assistant could not make says "Did not work" instead of looking done.
- When you ask the Assistant to undo something, the request it took back shows as undone.
- Hiding part of a video works again. Drawing an area over a clip did nothing and gave no message.
- On phones, the favorite and menu buttons no longer cover half of each effect and transition preview.
- Delete and Backspace remove the selected zoom instead of the whole recording, and Delete also removes a selected transition or marker.
- Esc clears the timeline selection.

## [9.35.1] - 2026-12-25

### Fixed

- Every account of a post is now sent, checked and retried at its own time. A TikTok post waiting to be confirmed no longer holds back Instagram, YouTube or any other network. The time shown for the next check is when it really happens.
- A TikTok post sent to your inbox is checked again after one minute instead of 15. The checks get less frequent the longer it waits.
- Retrying one failed account works while the other accounts of the post are still publishing or scheduled.
- You get one notice when a post has finished everywhere, instead of one while some accounts are still going out or OpenPost is about to try again.
- A post no longer stays on "Publishing" forever when OpenPost restarts or loses its database while it sends. It is sent again if nothing went out, and marked for you to check if it may already be live.
- After the last automatic try, the error no longer says that OpenPost will try again.
- Accounts with their own later time are still checked for connection problems before they publish, even when the rest of the post already went out.
- A single failing account, workspace or file no longer stops analytics, Inbox, reminders, workflows, imports or storage cleanup for the ones after it.
- An account without permission for analytics is asked again once a day, or as soon as you reconnect it, instead of at every sweep.
- Refreshing OpenPost no longer shows a blue outline around an empty page. The page keeps its lines and your text stays in the same place from the first moment.
- The composer opens complete, with your default Social Set and its preview, instead of showing every account first and changing a moment later.
- It also opens faster, because the app asks for everything it needs at once.

### Changed

- Long AI builds, generated images, video checks, imports, analytics and file cleanup run apart from each other. They no longer delay emails, workflows or replies to reviews.
- API, SDK, CLI and MCP: a post has one delivery job for each account. `job_id` is the first one, and each delivery job names its `rendition_id` and `platform`. Follow the whole post by its status, with `GET /publications/{id}` or `posts.wait`.

## [9.35.0] - 2026-12-25

### Changed

- The activity list opens faster on servers with many background jobs.
- The checks before deleting a workspace or organization no longer load every record it owns, so the dialog opens much faster.
- Analytics opens faster and downloads far less for workspaces with many posts. The posts behind each day load just after the chart.
- In the API, the daily trends of `GET /analytics` now add up each account instead of listing every post for every day, and `posts` lists the posts published in the range. The new `GET /analytics/top-posts` names the posts that gained most on each day, or in each run of days.
- Upgrading records which workspace each background job belongs to. This takes a few seconds on large databases, and publishing waits until it finishes. Hosted and split `web`/`worker` setups must run v9.34.1 before this version.

## [9.34.1] - 2026-12-25

### Changed

- Today, Analytics, search and the inbox load faster, most of all in workspaces with thousands of posts.
- Every page request does less work on the server and in the database, so a small self-hosted machine serves more people.
- Checking for new comments no longer rewrites the status of posts it cannot read, which removes most of the database writes an idle server made.
- Upgrading adds database indexes. This can take a few seconds on large databases, and saving waits until it finishes.
- A post now goes out to its accounts at the same time instead of one after another, so a long video upload to one network no longer delays the others.
- Posts scheduled for the same minute publish side by side instead of waiting for each other.
- LinkedIn and Bluesky videos upload while they are read from storage instead of being loaded into memory first.

## [9.34.0] - 2026-12-25

### Fixed

- A first comment no longer blocks a Reel, Short or other video format with "Add a video". The comment is now part of its post's settings everywhere, instead of being stored and checked as a post of its own.
- Problems found before publishing name the account they belong to, and choosing one opens that account. When two accounts share a network, only the one with the problem is listed.
- A first comment that the network refuses is shown under its post, and a comment is never sent twice.
- Posts without any text no longer get "Post" as their title.
- Editing a post keeps each account's version the same version, so comment automations, workflows, comments, results and history stay connected to it. Automations that had already lost their post are connected again.
- Changing, adding or removing one account of a scheduled post keeps the post scheduled and publishes the latest version.
- Accounts that already published are left alone when you edit the rest of the post, and are never published twice.
- Accounts that follow the shared post now always get its latest text, pictures and links, including when a post has several parts.
- Saving a post with many accounts or parts is faster.
- The post picker for comment automations and workflows now finds every post of the chosen account, not only the newest 50 of the workspace. Each post shows its own text, date and format, and a chosen post that was deleted is named as missing.
- Hiding the tab while publishing a post no longer triggers a competing draft autosave.
- Pressing Ctrl+X or Cmd+X in the Image Editor with no text selected no longer causes an error.
- The media picker now keeps loading older files as you scroll past the first 100 items.
- Saving or restoring an Image Editor design keeps each exported image linked to the page it came from.
- Saving a brand kit keeps existing fonts and their license acknowledgements intact.
- Media attached to a failed post stays protected from cleanup and deletion while an automatic retry is still pending.
- Files in Trash can no longer be attached to a post unless they are automatically cleaned-up temporary files that saving restores.
- Media usage counts, Used by details, and delete eligibility now include covers, thumbnails, and captions referenced in post settings.
- Files shown in an open review stay protected from deletion and cleanup until the review ends, and "Used by" lists the review.
- The check before publishing and the publish itself now work from the same text, titles and settings, so a post that passes no longer fails for a reason the check could have named.
- Selected mentions go out as plain handles on accounts connected through Zernio, instead of failing after the check passed.
- Files in Trash, unfinished uploads and missing covers stop a post before anything is published, with what to do about them.
- A thread split into separate posts on YouTube, Slack, Snapchat or Google Business is refused before its first post goes out.
- The Video Editor now says the format is not supported when you add a file with no usable picture or sound, a damaged image, or a Lottie file that is not valid.

### Changed

- Writing in the composer stays responsive with fewer background checks and lighter previews.
- Autosaving a draft updates the sidebar in place instead of reloading every draft page.
- Publishing and scheduling ask each network about a post once instead of up to three times, all accounts at the same time.
- API: a refused publish or schedule request now lists what stops the post for each account in `issues`.
- Opening the composer downloads less JavaScript up front by deferring preview cards until needed.
- Uploading several files to the Media Library now refreshes the library once per batch instead of once per file.
- Moving a post in the Calendar now updates that post in place without refetching the full calendar or accounts.
- Media tiles and compact post rows now load right-sized thumbnails lazily instead of oversized previews or originals.
- Opening Posts now loads the list and all status tab counts in one request instead of five.
- Opening Inbox and Analytics now skips loading post and account-set filter lists until you open those menus, and single-item updates on Inbox and Today reconcile in place instead of refetching whole lists.
- On the Hosted service, we no longer record how anyone uses the pricing page. If you accept analytics cookies, only the pages from sign-up to checkout are recorded.
- Large media libraries load, filter, sort and delete many files faster.
- Posts and Today open faster in workspaces with many posts.

## [9.33.0] - 2026-12-25

### Changed

- "Select all" sits next to the account search instead of on a row of its own.
- On the Hosted service, accepting analytics cookies now also lets us record how you use the pricing, sign-up and checkout pages, so we can see where people get stuck. What you type, your name, email address and pictures are hidden before anything leaves your browser, and the payment form is never recorded. If you accepted earlier, nothing is recorded unless you accept again. Self-hosted servers record nothing.
- Under a post's preview, only the settings someone chose are listed, one line each. Settings left at their default, IDs and raw data no longer appear, and a thread lists its shared settings once.

## [9.32.0] - 2026-12-24

### Changed

- Account emails say how long a code or link lasts, such as "It expires in 10 minutes", in place of a time in another time zone.
- Questions and support now go to rodrigo@openpo.st.
- **A new workspace opens on Today,** where its first steps are, after setup and after the first checkout.
- Your first published post now says so on the post itself.

### Fixed

- Finishing setup after confirming your email no longer ends on an empty composer.
- Posts written from your website, the API, or an assistant count as "Write a post" in the first steps.
- Reading a website works on more sites: pages that load in parts, Chinese, Japanese and Thai text, names that come after a slogan, and colors taken from the logo. Error colors and customer quotes are left out.
- Entering a profile, such as an X or Linktree page, now asks for your own website.

### Added

- **Setup reads more of your website.** OpenPost now picks up to four more pages, such as your About page, blog posts, or what you use, so the voice and first posts sound like you and not like your front page. Each suggested post says which page it came from.

## [9.31.1] - 2026-12-24

### Fixed

- Account names such as @name read correctly in post previews when OpenPost is in Arabic.
- The calendar's month and controls no longer cover the List, Grid and Calendar switch on laptop screens. They move to their own row when they do not fit.
- Version history in the Image Editor shows pictures in their real proportions, marks the version you are looking at, and no longer adds an entry each time you open it.
- The Image Editor's assistant and AI panels no longer leave an empty strip above them, and Zoom in shows its full shortcut.

## [9.31.0] - 2026-12-24

### Changed

- Create is now called Ideas, and it only holds what isn't a post yet: your notes and saved sources. Drafts are listed in one place, Posts. Search in Ideas still finds a note you turned into a post and opens that post.
- To get four posts from one idea, choose **Write with AI** in the composer. It replaces **Explore angles**.
- The [Privacy Policy](https://openpo.st/privacy) now says that feedback includes your name, email address and workspace name, and names Zernio and fal. OpenPost Hosted asks everyone to accept the new version once.
- Repost settings for a post now sit in Post settings instead of a second window on top of it.
- Saved mentions and Track links open beside the post, so the text stays in view. Closing a mention you have not saved asks first.
- Zernio settings take less room on a computer.
- Telegram's connection command has a Copy button.
- Editing a poll or link inside an account preview uses switches, puts the cursor in the first field and keeps Reset away from Save.
- Adding a workflow step shows search and category in one row, leaving more room for the steps.
- Importing links from a CSV says how many more links and skipped rows are in the file, and explains a missing column once.
- The recording dialog in the Video Editor uses the same Screen, Camera and Microphone switches as the Recorder.
- Reset, invitation, ownership and connection pages use the same look as sign-in, and say what happened and what to do next.
- When a draft changed elsewhere, saving your edits as a copy is now the suggested choice instead of overwriting.
- Deleting an account, workspace or organization now shows what is deleted, what is kept and who takes over in one short summary. When something stands in the way, it comes first, with a link to billing where that helps, and nothing asks for your password until it is cleared.
- Signing in again after your session ends says that your unsaved changes are still on the page, and moves straight to the code field for two-step sign-in.
- Video Editor: Arrange clips shows the preview beside its controls, so nothing is hidden below a scroll.
- Video Editor: Version history lists versions in compact rows and marks the current one.
- Video Editor: on phones, the formats sit in one row, so your projects are in view.

### Fixed

- Track links no longer prints two hints on top of each other when a post has several links.
- Client connection links says when only the earlier links could not load, and lets you try again.
- Clearing the only text in a Discord embed no longer closes the form while you type.
- Alt text opened on an image shows the whole description, takes the cursor and closes with Escape.
- On phones, adding a prompt asks for the category before the buttons, not after them.
- On tablets and phones, the Video Editor's track controls, toolbar and panel buttons stay in their own rows. Lock and solo move into the track menu, and Snapping, Linked selection, Ripple edit and Audio skimming into the timeline menu.
- On tablets, the preview options and full screen buttons are no longer cut off.
- The Video Editor's background work status no longer covers the Edit and Color switch on narrow windows.
- An invitation link no longer says it isn't valid when the server is briefly out of reach. It offers to check again.
- The Deny button is visible again when you authorize a device or the CLI.
- Long account names no longer run off the card when you choose which account to connect.
- Expired or used links no longer offer a retry that cannot work, and a dropped connection no longer leaves a page loading or calls a valid invitation invalid.
- Approval stays unavailable for an application OpenPost could not identify.
- A wrong password when deleting your account now says so.
- Deleting an account without a password or passkey explains what to set up first.
- Theme revisions show readable dates.
- Post history and the "changed elsewhere" notice name what changed in plain words, such as text, media and schedule.
- Error messages no longer say "Try again" twice, and creating a workspace no longer blames the name when the server had a problem.
- Video Editor: Rename opens with the current name instead of an empty field.
- Video Editor: a failed subtitle scan is readable in the light theme.
- Video Editor: saved color looks can be deleted on touch screens.
- An update no longer interrupts someone who already has OpenPost open. Pages opened before the update keep loading the rest of their code, so signing up, checking out and editing continue as normal. When self-hosting, set `OPENPOST_RECENT_PAGES_PATH` to a persistent directory to turn this on.
- Leaving a page while it is still loading no longer counts as a server error in reports.

## [9.30.1] - 2026-12-23

### Fixed

- Write with AI no longer offers the same post twice in other words when your idea holds a single fact.
- Brainstorm and Find topic ideas work again when a dev/null account is selected.
- The "Your ideas are ready" notification shows the ideas on any device, not only the one you asked from.

### Changed

- Brainstorm and Find topic ideas stop waiting for a slow news search once your own ideas are in. You see them within about 16 seconds.

## [9.30.0] - 2026-12-23

### Added

- Close Write with AI while it works. When posts, ideas or AI images take longer than 20 seconds, OpenPost tells you when they are ready, with a link back. Choose in-app or email under "AI work finished" in your notification settings.

### Fixed

- The Write with AI button in the corner goes away once you pick a post.
- Brainstorm and Find topic ideas keep every good idea when a web page will not open or the web search fails. Before, one bad page threw away the whole list.
- When no ideas are found, Brainstorm says so in one sentence instead of talking about a post.
- Plan my week no longer blocks Discord posts that mention nobody when the bot is not allowed to mention people.
- Plan my week and Schedule name settings and networks properly, and say a shared problem once for all networks it affects.
- A draft without text or media can no longer be scheduled.
- A draft from Write with AI is named after its own words, and your accounts follow the shared text again. Editing the post changes every account that uses the same words.
- **Build draft with AI** in an automation no longer fails on very long text, such as big release notes. It reads the start and keeps the link at the end.

### Changed

- **Repurpose** on a post in Analytics opens Write with AI with that post as the idea. No draft is created until you pick one of the posts it writes.
- Brainstorm and Find topic ideas answer in about ten seconds. Ideas from your own work come first, then news that fits you.
- Write with AI finishes in seconds instead of close to two minutes. It gives you four different posts, such as a one-liner, a lesson and a question, instead of four wordings of one.
- AI sounds more like you from the first try. Until you add examples to your voice, it learns from posts you already published yourself.

## [9.29.0] - 2026-12-23

### Added

- Change plan or switch between monthly and yearly in Settings, Plan and usage. OpenPost shows what you pay today, what happens to unused time and when the next payment is before you confirm. During a trial nothing is charged until the trial ends.
- Links shows the icon of the site each link goes to. OpenPost fetches it once and serves its own copy, so your browser never contacts that site.
- Paste an address at the top of Links and press Enter to shorten it.
- On phones, the bottom bar shows unread Inbox messages and posts waiting for review. More shows automation runs waiting for your approval, and Automations there opens those runs.
- Automations shows how many runs wait for your approval on its Runs tab. The number in the sidebar now opens those runs.

### Changed

- Plan and usage shows the price of your plan and when it renews or the trial ends.
- Billing notifications on Discord send one message for each thing that happens: a new trial, a first payment, a plan change, a failed payment or a cancellation. Someone who opens the checkout and does not pay within an hour gets one message too. Each message names the person, their email and their workspace.
- Dialogs, confirmations and menus look and read the same everywhere: Cancel comes first, the action comes last, on or off settings use switches, and short confirmations share one style.
- On phones, dialog buttons share one row like the ones in side panels.
- Deleting a saved mention asks first.
- Lists in Posts, Links, Automations, Prompts and Connections share one row: the same spacing, hover, keyboard focus and actions.
- Right-click a link, an automation or an account for the same actions as its "…" menu.
- "All" comes first in every filter.
- Dates, times and counts read the same everywhere. Analytics shows every digit up to 9,999.
- Small sections keep their place while they load.
- Removing a plan from a user asks first.
- Feedback sent from Hosted or to your own webhook now includes your name, email and workspace, so the team can reply. The form says so before you send. Reports a self-hosted server sends to the OpenPost team still name nobody.
- The Analytics chart always shows each network in its own color, with the day's total in the tooltip. The separate Total view is gone.
- Followers in Analytics show what you gained and lost, per day and for the period, instead of a flat running total. Days without a reading no longer look like zero.
- Every account keeps its name on the composer tabs. The row scrolls when they do not all fit.
- OpenPost opens on a new post with the cursor in the text. Words you type while it is still loading are kept. To open on Today or Posts instead, change **Start page** in Settings.
- OpenPost opens faster. Every page downloads less, and only in your language.
- Each link shows its destination, its clicks over the last 30 days and the networks it went out on. A note appears when it is split, about to change or set to expire.
- Links, Clicks and each link's own page use the same charts and date control as Analytics, and compare clicks with the period before.
- The composer no longer mentions an image it made smaller without changing a pixel. It still says so when an image had to be fitted for a network.
- Signing up for Hosted takes fewer steps: create your account, name your workspace, start your trial. You no longer paste something you wrote before.
- Choose your plan and monthly or yearly billing on the payment page itself, with what you pay today and later next to the card form. The card form is part of the page, so there is no payment window to close or lose.
- A Hosted workspace opens once it has a plan. Until then you can start the trial, change your account settings, export your data or delete your account.

### Fixed

- The Zernio, client connection and client review dialogs open at their full size instead of growing while they load.
- Renaming a file in Media starts from its current name.
- A workspace without client connection links no longer shows an error.
- Rows on phones line up with the edge of the page.
- The client review dialog keeps its size while it loads.
- Feedback screenshots now show profile pictures, post images and the text you are writing. Passwords, codes and videos stay out, and a profile picture that cannot be read shows its initials.
- An earlier unsaved post no longer replaces what you started typing. It becomes its own draft.
- Settings sections, switches in the editors and every other set of tabs now move their mark the same way in every theme. Choosing one from the keyboard is instant.
- Pictures no longer disappear from Calendar and Posts after a post is published. OpenPost used to move the copy it made for posting to Trash. Pictures still in Trash come back on their own.
- Dialogs no longer open cut in half while a picture or list inside them loads.
- Tabs that lead to separate pages, such as Automations, Links and Inbox, slide from one to the next like every other tab.
- Checkout goes on by itself when OpenPost restarts at that moment, instead of stopping with an error.
- Switching between monthly and yearly quickly while signing up now keeps your last choice, also when you close the page and come back.

## [9.28.0] - 2026-12-23

### Added

- An AI connected to the Video Editor can now tidy the video folder on your computer: sort files into subfolders and give them clear names. It never overwrites or deletes a file, waits for a running export, and the clips in your projects keep working.

### Changed

- The AI can add a whole folder to a project in one step. If one file cannot be read, the rest are still added.
- The AI sees subfolders, dates and file types in your folder, and can put clips on the timeline by their place in it.
- Video Editor exports that have to be drawn again are much faster on computers without a hardware video encoder. Zooms, crops, layouts with several clips, blurred backgrounds, color looks, photos, fades and nested sequences no longer pass through the graphics card, and work is divided at your cuts. Recordings and screen captures made smaller in these exports also come out a little sharper.
- 4K recordings no longer start more export workers than a computer with little memory can hold.
- H.264 recordings with B-frames, which many phones and cameras make, keep their original picture in the stretches of an export where nothing is on top.

### Fixed

- Options such as Standard, Whole timeline and Fit + blur are no longer cut short in the Video and Image Editors when there is room for them.
- The "…" button at the top of Inbox and other pages is the same size as the buttons beside it.
- The Video Editor's export dialog and running export fit small phone screens, and the message for a finished export uses the same font as the rest of the app.
- Closing a dialog in the Video Editor on a phone no longer reloads the project, so an export you start there keeps running and your selection stays.

## [9.27.0] - 2026-12-23

### Fixed

- Posts built from one of your own pictures no longer fail Instagram and Facebook checks because of an internal label left in the media settings.
- An open automation run has its own address, so Back returns to the list and reload keeps the run open.
- Zoom controls no longer sit under the test bar on the phone workflow canvas.
- Failed posts stay on their planned day in the calendar.
- Account pictures with a network badge show one letter, so the badge no longer cuts the second.
- The search shortcut in the sidebar is easier to read.
- Inbox keeps its search, filters and refresh when no account is connected but earlier messages are still there.
- A conversation offers one link to the original post instead of two.
- Links on phones give the whole row to the name instead of cutting it for the short address.
- Arabic and Hebrew notes start on the right.
- A draft that could not be saved says "Not saved. Try again" and keeps trying until the connection is back.
- Scheduling and publishing become available again by themselves after a lost connection.
- Opening the account list on a phone no longer brings up the keyboard.
- When a note was changed on another device, choose **Keep mine** or **Use the other version** instead of getting stuck on an error.
- Error messages with buttons stay readable on phones.
- Tooltips no longer open by themselves after a tap or when a dialog closes.
- Recent work in Studio shows saved screenshots and memes as they look now.
- You can delete an image after OpenPost made a smaller copy of it for a network. It used to refuse and blame a scheduled post.
- Video exports no longer show their progress jumping backwards while the sound is encoded.
- A connected agent's next edit is no longer rejected as out of date just because the editor saved the project in between.
- A Facebook video no longer publishes with the name the post has inside OpenPost as its title. It gets a title only when you write one under **Video title**.
- A reply that was not sent now stays in its conversation on every computer, with the reason and buttons to try again or edit it. When a network never confirms a reply, OpenPost says so and asks you to check there first.
- Deleting a scheduled post asks about the scheduled post and names the day it will not go out, instead of calling it a draft. Holding Shift no longer skips that question.
- Instagram's daily post limit and other reasons it names only in its error subcode are now recognised.
- Free posting times come from one place, so a time held by a planned draft is no longer offered to another post.
- In the Image Editor, one color drag is one undo step, a picked stroke color shows at once, clearing a number no longer sets it to zero, and a photo holds its place while it loads.
- Undo in the inbox puts the keyboard back on the conversation it returns, even when the list refreshed in between.
- Finishing a conversation again right after an undo keeps it gone on slow connections, and the keyboard moves on to the next one.
- The composer, analytics and posts pages download about half as much. They carried every text of the app in every language.
- Pages that need many files no longer fail to open with "OpenPost could not show this page" in the installed app or on a repeat visit.
- When a download drops while OpenPost opens, the page tries again by itself before it asks you to.
- Mastodon posts count characters the way Mastodon does. A family or flag emoji takes one character instead of up to seven, and a content warning uses part of the limit.
- Dialogs and side panels no longer darken the page twice.
- Removing a picture no longer stretches the post you are writing.
- Posts hold still when the calendar opens or turns to another month. They only make room for a post you are moving.
- A Queue button that cannot be used yet no longer turns black when pressed.
- When a network refuses the server's app or is not set up, OpenPost says so and who can fix it instead of asking you to try again.
- "Schedule it" in the first steps opens the date chooser for your latest draft.
- Accounts, voices and hints in the Write with AI window open above it instead of behind it.
- The Write with AI window no longer reopens by itself over a new post. What you typed is there when you open it again.
- Edit and retry on a partly failed post opens a draft for only the networks that refused it, with their reasons and links to where the post is already live. It can no longer post twice where the post is live or may be.
- The schedule dialog stays open with the reason when a post could not be scheduled, and saving a draft no longer clears that message.
- A direct message the network never confirmed says so instead of looking sent, a sent message appears in the conversation right away, and a reply that did not send is marked in the list.
- Every notification about a post now opens that post, including the ones you already have. Account notices open the account to reconnect.
- The publish button stays above the tabs on long posts, with no empty strip under it while the keyboard is open.
- The schedule calendar stays put when you pick a day on a phone.
- Opening Accounts on a phone no longer starts in its search field.
- When an account has lost a permission, the inbox names it and offers Reconnect account instead of saying replies are paused.
- Version history says why an earlier attempt failed. The error code moved under Delivery details.
- Typing "next Thursday" on a Wednesday chooses the Thursday of next week, not tomorrow.
- A draft with a planned date offers **Clear date** instead of **Clear schedule**, because nothing is scheduled.
- The LinkedIn formatter and the thread splitter keep links with a question mark whole.
- The character counter counts a link as one word.
- The handle checker says when an account does not exist and when a server could not be checked, and it accepts profile links.
- The video and audio tools stop saying "Reading media…" after a file fails, and name the files they can read.
- The background remover says how much it downloads before it starts.
- Documentation search puts guides ahead of server setup and developer pages, and shows words instead of component code.
- A recording is saved when you press the browser's own Stop sharing button.
- Leaving Recorder, or choosing Discard, asks first while a recording is running.
- Cancelling the schedule dialog no longer changes the draft's date.
- Search shows when posts are still being searched instead of saying nothing matches.
- A problem reported twice for the same account counts once.
- Losing the connection no longer blanks the app or sends you to setup. OpenPost keeps trying and continues where you were.
- Going back returns to where you had scrolled on desktop.
- Analytics no longer fails to open when a measured post was made outside OpenPost.
- Links in older emails open the post they name.
- Notification settings hide the email column on servers that cannot send email.
- Create no longer stacks its notes on top of each other for a moment while it opens.
- The composer stays in place while its accounts load.
- Pressing ⌘K or Ctrl+K right after opening OpenPost opens the search instead of the browser's address bar.
- Posts keeps its view switch in one place across List, Grid and Calendar on phones.
- Analytics says plainly that your numbers have not arrived yet, instead of showing an empty chart.
- Calendar opens on the workspace you are in. Choose All workspaces in Filters to see the others.
- X posts over 280 characters now warn that only Premium accounts can publish them when the account connects through Zernio.
- A scheduled post keeps its full date in view in the composer on phones.
- Page titles and buttons stay whole with larger text on small screens, and the open tab is always in view.
- Long names keep their beginning when OpenPost is in Arabic.
- The diagnostics preview in Send feedback no longer slides under the buttons.
- Search (⌘K) shows only what matches the current words. Changing the words could leave an old post on top, and Enter opened it.
- In Analytics, "Save as inspiration" works for posts published outside OpenPost.
- The browser tab keeps the name of the page after you change the app name or logo, and Find people has its own tab name.
- A reload opens in your workspace's own theme straight away, instead of flashing the default one first.
- MP4 exports with sound work in browsers without an AAC encoder, such as Chrome on Linux. The editor loads its own encoder when it is needed.
- Exports no longer leave a second copy of every finished video in browser storage until the next day. Copies left by earlier versions are deleted when the next export starts.
- Exports no longer drop a few hundredths of a second of sound every five seconds when a clip plays an MP3 or another compressed file, and compressed clips no longer start with a short dropout.
- Import media works in cloud Video Editor projects in browsers without a system file picker, such as Safari and Firefox.
- Timeline buttons no longer move when the pointer passes the edge of a clip.
- A countdown without a finish hold no longer flashes 0 on its last frame, and timers at 29.97 fps start on the right second.
- The Video Editor no longer refuses exports estimated above 2 GB, such as a long video at high quality. The file is written to disk while it renders, so its size does not depend on memory.
- Exports without sound, and image sequences, use the same fonts as the preview. They could fall back to a system font for titles and captions.
- Titles inside a nested sequence wait for their font before the first exported frame.
- The preview no longer shows an empty frame at the edges of a transition.
- Transitions between video clips no longer dip toward black. Exports drew the outgoing or incoming clip as invisible on its far side of the cut.

### Changed

- Accounts shows each connected account as itself, with problems first and the fix beside them, and Social Sets have a place on the page. Networks are offered most-used first, and the whole tile connects.
- Social Sets open in a side panel where you can put accounts in order by dragging or with the keyboard, and closing it asks before dropping changes.
- Disconnecting an account says how many scheduled posts include it.
- Analytics opens with views, engagement and followers side by side, each with its change from the period before. Choose one to see it day by day, in total or by network, with the posts behind each day. Your best posts are compared with each account's usual result.
- See how your audience splits between networks, what each network is good at, and which hours of the week do best. Choose an hour to start a post for it.
- Automations read as sentences beside the flow they run, with the last result in plain words and a switch to turn each one on or off in the list. Runs are grouped by day, failed runs can be retried from their row, and posts waiting for approval can be approved without opening the run.
- Choosing an automation template asks for the feed, repository, instructions or accounts it needs before creating the workflow.
- The calendar fits a whole month on screen, and each post shows its time, words, picture, networks and state. A day opens beside the grid with its free posting times, and a moved post can be undone.
- Pages have clearer titles, plain buttons that show their texture only when you hover or press them, and centered empty states.
- Links are an open list with search beside the tabs. Copy appears when you point at a link, and stays visible on touch screens.
- Point at a theme, or reach it with the arrow keys, to see it on the whole app before choosing. The check mark and the small pages follow what you point at. Moving away or pressing Escape puts yours back.
- Theme cards draw the Posts page in each theme's own colors, type and shapes.
- Theme Studio opens one group of choices at a time, keeps readability in view, and can fix unreadable colors in one step.
- The app name and logo change in the sidebar and tab title as you edit them, before you save.
- Clients answer each post with **Approve** or **Ask for a change** right beside it, see how many are left, and get a clear end. Posts are listed in the order they go out.
- **Client review** on a post now says who answered and what they said, and copies the review link in one click.
- A post OpenPost will retry by itself shows in amber, in the list, on its page and on the calendar. Red is left for the ones that need you.
- Inbox, Create, Links, notifications and automation runs share one filter control.
- Page actions such as Add media and New link are outlined, so New post is the one solid button.
- Inbox and notifications drop the unread dots while only unread items show.
- Changing the workspace theme offers Undo.
- In the composer, Media required carries the same red mark as the issue count.
- One photo on Instagram or Facebook is a feed post. You no longer choose a format first, and you can still pick a Story in the account's settings.
- When a post cannot be scheduled yet, the schedule dialog names the problem and takes you to it.
- Each account's settings now open beside the post from its own button. What the network requires and what you change most comes first, the rest waits under More options, and values from your Social Set are labelled and can be restored.
- The check before publishing separates what you must fix from what is worth a look, lists each problem once and takes you to the place to fix it.
- **Write with less in the way.** The composer shows every account at once, keeps the limit quiet until it matters, and marks the exact text a network would refuse. Pictures are smaller tiles you can drag into order.
- Buttons, tabs, checkboxes and view switches respond as you press them, and the marker slides to the option you choose.
- Create is a wall of notes. Type, paste a link or drop pictures and each note saves behind you. **Write post** opens a note in the composer with its pictures and your default accounts, so there is one place to write. **New note** in the command palette (⌥⌘N) saves a thought from any page.
- In dark mode, view switches, hovers, message bubbles, avatars and empty pictures stand out from the page instead of sinking into it.
- Switches, checkboxes and radio buttons fill with the theme's color when they are on.
- Delete is solid red in confirmations, so it no longer looks quieter than Cancel.
- OpenPost no longer calls a post published before the network has accepted it.
- Tags are chips you can rename or remove in place, and a new tag appears in the list while you type it.
- Deleting an account or workspace shows how much of the name is left to type.
- `media_storyboard` shows up to 48 readable frames, or the exact moments in `times_seconds`, and stays quick on hour-long files. `zoom` crops them to where things move, so hands and small objects are readable in a wide shot. It now returns `times_seconds` instead of one object per frame.
- Editor tools reply with the request's id, status, and result or error only. They no longer repeat the arguments.
- Beat detection finds the song's tempo more reliably instead of half or two-thirds of it.
- Connected agents no longer need to pass session, project or revision ids while one editor is open, so simpler models can edit and export too.
- Agent exports of a project on this device now save to its exports folder unless the agent asks to upload them. Exports are checked before they start and report the time left.
- Empty Media, Links, Create and Automations pages show what belongs there. Automations offers three templates to start from.
- When Instagram refuses a picture for its shape, the failed post now says which picture is too wide or too tall and the shapes Instagram takes. When a network gives no clear reason, OpenPost says so and points at the likeliest cause it can see.
- A failed automation run starts with what to do next. If it was given broken or cut-off JSON, you can correct the text there and run it again. Step data waits under Details.
- The Video Editor timeline stays smooth in long projects with many clips. Opening a project, zooming, scrolling, trimming, undo and autosave all take a fraction of the time they did.
- Search in Posts, Inbox, Create and Media ignores accents and matches the start of words, in every language. Media also still finds letters inside a file name.
- Self-hosted: this version builds search indexes on posts, comments, messages, notes, links and media when it starts. On a large database the first start takes longer.
- Creating a workspace now asks for a name and, if you have one, something you already wrote. Your text opens as your first draft, and your timezone is set for you.
- A new workspace shows three steps to a first post on Posts. They tick as you go and disappear when you finish or hide them.
- Empty Posts, Inbox and Analytics pages say what will appear there, without filters that have nothing behind them.
- Signing up asks for your password once.
- Planning a draft uses the same dialog as scheduling, with typed times, the day's posts and free times. A planned date can be taken off again.
- Posts loads the schedule in the order it goes out, so long schedules open faster and stay in order.
- Google Business accounts show their own mark instead of a plug.
- The Image Editor starts with formats, keeps the main text controls in view, and shows the export preview beside its options. ⌘B, ⌘I and ⌘U style text, and ⌘+ and ⌘- zoom the canvas.
- The Inbox is one list beside the open conversation, with the post, the thread and a reply field that is always ready. Reply or mark it done and the next one opens. Undo replaces confirmations, and everything works from the keyboard. On phones, swipe a row to mark it done or flag it for follow-up.
- A reply that could not be sent keeps its words and its "Not sent" mark after the page reloads.
- An account that cannot reply says so before you write to it, even when your other accounts can.
- OpenPost says a picture is too wide or too tall for Instagram while you write, instead of after Instagram refuses it.
- Creating or editing a short link opens beside your links instead of over them. It starts with the destination and a title; add tags, tracking, an expiration, a later destination or a traffic split when you need one. On phones it is a drawer you can drag away, and it asks before dropping unsaved edits.
- Dialogs stay within a comfortable height on large screens and keep their title still when a section opens.
- Media is a wall of pictures. Dropped or pasted files appear on it at once with their progress, and a failed one keeps its place with the reason and a retry. Opening an item shows it large, with its name, tags, alt text and the posts that use it beside it, and the arrow keys move to the next one. Type, tags and sort sit next to search, and several files can be restored from Trash together.
- Side panels such as Post settings can be closed while they are still opening, and leave from where they are.
- Post settings is a small card instead of a full-height panel.
- Toasts and their Undo arrive faster.
- Sidebar rows and the composer's tools answer a press.
- The List, Grid and Calendar switch glides from one page to the next instead of jumping.
- Networks that are not set up on your server are listed by name, with the reason once, instead of behind "Admin setup required".
- The Zernio settings say what Zernio is for.
- The composer's Ideas button is now called Write with AI. With no account connected, its window offers to connect one.
- A draft with a date that cannot be scheduled yet reads "Planned · Tomorrow 9:00 AM" in the composer. Choose it to change the date.
- After you schedule or publish, one sentence says when and where the post goes. Accounts are listed only when one needs your attention.
- The Inbox tab for comments, mentions and reviews is now called Public, because messages were never part of it.
- Notifications say which post, which network and why, or who wrote and what they said. Several replies to one post, or messages from one person, share a row for the day.
- A paper plane leaves your post when it is live on every network. It replaces the confetti, stops when you press anything and stays off with reduced motion.
- Today shows each direct message that waits for an answer and opens its conversation, instead of only counting them.
- On phones, Back closes the open sheet, panel, dialog or More menu instead of leaving the page.
- Bottom sheets follow your finger, and a flick or a pull down closes them.
- A phone held sideways keeps the phone layout with its tabs.
- Warnings and errors name the setting, account or file in plain words and say what to do next.
- Network names in the composer, previews and warnings no longer mention Zernio. Accounts still shows how each one is connected.
- Plan a date in the calendar shows the date a draft already has and lists drafts without one first. The dialog names the draft, and the message afterwards is short, with Undo.
- Scheduling several drafts now happens on the calendar. **Plan on calendar** in Posts replaces the Schedule drafts dialog, and **Plan my week** replaces the Week view in Create.
- A sent post now opens on what happened: each account with its live link, its numbers and how they compare with what that account usually gets, or the reason it failed with the fix beside it. The post appears next to that as each network shows it, comments lead to Inbox, and version history moved to the post menu. A post still going out updates on its own, and Back returns to the page you came from.
- Analytics counts **Views** instead of "Visibility", the same word as everywhere else.
- Posts shows the schedule day by day with the next post first and empty days ready to fill, one measured result for each published post with its live links, and a plain reason with the fix on each failed one. A post going out updates network by network without a reload. Rescheduling and moving to drafts take effect at once and can be undone.
- LinkedIn and Facebook previews no longer invent a row of zero reactions and comments, and a shortened LinkedIn text ends in one "more".
- Recorder shows your screen, camera and microphone level before you start, counts down, and tells you what to change when the browser blocks a device.
- The screenshot and meme editors keep the picture in view next to its fields. Press Enter in a conversation to write the next message.
- Your saved screenshots and memes show what they look like, above the templates.
- **Shorten with AI** shows the cut in your text before you keep it, and says how far over the post still is instead of cutting the end off.
- `POST /api/v1/post-builder/rewrite` replaces `POST /api/v1/post-builder/shorten`. `GET /api/v1/post-builder/status` tells whether AI rewriting is available.
- The schedule dialog shows the chosen day in order, with its planned posts, free posting times and where this post will go. Type "tomorrow 9" or "24 December 14:30" and press Enter to schedule.
- Posts opens on the first tab that has something when the last used tab is empty, and shows how many posts are scheduled, failed or in drafts.
- Setup opens the composer unless you choose to start on Posts, and a new post on desktop starts with the cursor in the editor.
- Settings has a search that jumps to the exact setting. On phones it opens on a list of pages instead of a menu.
- The audit log is a compact list with people and workspaces by name. Filter it by person, resource and result without opening anything.
- The command palette finds single settings too, so "timezone" lands on the time zone.
- Creating an API token, an identity provider or a theme opens a side panel, and settings pages use one plain column.
- Settings that are on or off use switches with the label first.
- The sidebar puts Posts, Inbox and Create first, with calmer counts and whole rows in Up next and Drafts.
- Search (⌘K) finds people from your inbox, opens with recent commands and drafts, and can plan a draft without leaving the page.
- Notifications are grouped by day, open from anywhere on the row, and keep a button only where something needs fixing.
- Automations in the sidebar shows how many runs wait for your approval.
- Studio shows what each tool makes, your recent designs and videos from OpenPost and this device, and your templates, voice, prompts and brand at a glance. Drop an image or a video anywhere on it to start editing.
- Templates are larger, and a new workspace can start from one in Studio. Voice profiles open in a panel beside the list and ask before discarding changes.
- The first steps of a new workspace moved from Posts to Today.
- Video Editor exports are written straight into the project's folder. A long export no longer waits at the end while a second copy is made, and it needs half the free space. A cancelled or failed export leaves no file behind.
- The Video Editor mixes and encodes the sound of an export in the background, several times faster than before. The editor stays responsive while it does.
- Exporting sound as AAC is much faster in browsers without a built-in AAC encoder. Parts of AAC clips that nothing changes, such as the video sound between timer beeps, are copied as they are and lose no quality.
- An empty Video Editor project now offers Choose files and Record in the frame, and puts the clips you choose on the timeline in order.
- Drop files anywhere in the Video Editor to add them to the project.
- Files appear in Media as soon as you choose them, with their upload progress. If one fails, its card says so and the rest continue.
- Adding clips one after another from Media lines them up on the timeline. A second clip no longer covers the first.
- Quick trim shows upload progress and says to mark in and out before you keep or remove a part.
- The Video Editor exports faster on computers with several processor cores. Up to six workers draw and encode parts of the video at the same time, and the editor stays usable while they do.
- The Video Editor preview keeps up when you jump and scrub. Dragging the playhead now shows pictures as you go, and long jumps land several times faster.
- Playback with color looks, timers, captions and blur transitions needs less of the processor.
- Video Editor exports are faster when the footage only has text, a timer, captions or an image on top. H.264 recordings that fill the frame keep their original picture, and only the part under the overlay is made again. Quality outside the overlay is untouched. The black and white preview clips of an assembled edit are faster too. Transitions, fades and other effects are still rendered, and so is everything with the "Small file" preset.
- A workflow step shows everything at once: what earlier steps give on one side, the settings in the middle and the result on the other. Press a value to add it to a setting, or drag it exactly where you want it. Test the step with Cmd or Ctrl+Enter, and move to the steps before and after without going back to the canvas.
- Test data is part of the trigger, and every step keeps its last result while you test the others.
- A step that uses values from an untested step says which one to test first.
- A step opens with what it received and gave in the last run, and the trigger with the data that started it.
- Last 7 days on Today now compares with the same days one week earlier.

### Added

- Clearing a draft's date in the composer can be undone.
- Clients can approve posts without an account. Choose **A link** in **Send to client**, copy it, and send it yourself. They see each post as every network will show it, approve it or ask for a change, and type their name once.
- **Review links** lists each link with who made it, when it was last opened and the last answer. **Stop** ends one at once.
- When every post needs client review, approval through a link counts only after an admin turns on **Accept approval through a link**. It is off by default.
- Split a post at the cursor with Ctrl or Cmd and Enter, or join it to the one above with Backspace. Splitting, joining and removing a post or picture can be undone.
- Drop or paste images anywhere in the composer. They appear right away and upload in place.
- After **Publish now** you see the post reach each network: waiting, uploading, posting, live, or refused with the reason and its fix. Live posts open from the same line.
- Leave while a post is going out and a small counter keeps the score, such as "2 of 4 live". It stays when a network needs you.
- After scheduling, the post lands in its week next to what is already planned. **Write for the next free slot** starts the next one with its time filled in.
- Dialogs now draw what you are making. Connecting an account joins OpenPost to the network as you fill in the details, and a new short link shows its route.
- Drop a picture or video on Posts, Calendar, Inbox, Analytics or Create to start a post with it. On the calendar, the day you drop it on becomes the post's day.
- Agents connected to the Video Editor can check a whole edit in one image. `preview_storyboard` renders up to 48 frames of the finished sequence, with effects, text and transitions, and labels each with its time.
- `audio_analyze` lets agents measure a recording's tempo, loudness, silences and interval timer beeps. It groups evenly spaced beeps into intervals and names the ones that were not heard, so a workout can be cut by its timer.
- `editor_reference` has a guide for inspecting long footage.
- Agents connected to the Video Editor can split a long fixed-camera recording into its takes. `media_parts` numbers every part where the movement changes, such as one exercise after another, and gives a clip of the length you ask for in each, with a row of its frames cropped to where things move.
- **⌘K** or **Ctrl+K** now finds everything in your workspace: posts and each network's version, replies and messages, notes, links, media and accounts. Half a word is enough, and accents do not matter. A result opens where the words are.
- A search page with filters by kind, network and period. Published posts show their best number, with **Write a follow-up** and **Post again** in their menu.
- Phones have the search beside the bell.
- `openpost search` in the CLI, `search_workspace` for agents and `GET /api/v1/search` find the same things.
- Choose a free posting time in the calendar, the week or Posts to fill it with a new post or one of your drafts. A draft goes out at that time with one click and Undo, and one that is not ready opens with the reason.
- Scheduling a post marks the times of that day whose posts did well before.
- The profile menu has a Help entry that opens the guides, and search finds it for "help", "docs", "guide" and "support".
- Direct messages can be flagged for follow-up, like comments, with the clock button, a swipe or F.
- On Bluesky, Mastodon and the other fediverse networks, the Inbox says who you are answering. A line under the person's name shows how often they wrote, since when and when you last answered, or that it is their first time. Choose it or press H to see everything you said to each other.
- Keep a one-line note about a person there. It stays in your workspace.
- Regulars, a new view in the Inbox, lists the people there who write to you on the most days and who among them still waits. It stays off for the other networks, because several of them do not allow keeping records about a person.
- **Plan my week** puts your drafts on free times right on the calendar, by your posting schedule and the hours that did well before. Drag them around, leave some out, shuffle, then schedule them all at once. Undo puts everything back. [Watch the demo](https://openpo.st/changelog-clips/plan-my-week.mp4)
- After you schedule a week, free times on the calendar offer a note or an older post worth repeating.
- **⌘Z** or **Ctrl+Z** takes back a move on the calendar, and adding **Shift** makes it again.
- **Rewrite words where they are.** Select text in the composer, or press Ctrl or Cmd and J, to make it shorter, clearer or punchier, fix the spelling, or say what you want. The change shows in your text first: Tab keeps it, Escape puts the old words back, and the arrows show other versions. It follows your voice and keeps links, mentions, hashtags and numbers.
- **Say it.** Press the microphone in a note, in Create or in the composer, talk, and press Stop. Your words appear where the cursor was, selected, without the ums and with a new paragraph after a long pause. Ctrl or Cmd, Alt and V starts it from any page. The writing happens in your browser, so your voice never leaves the device. The first time it downloads a speech model and tells you the size. A recording survives a reload or a failed download until its text is saved. With AI set up, a quick note you spoke can become drafts in one press.
- A draft can keep a planned date before an account is connected or its issues are fixed.
- Start from your website. Add its address when you create a workspace, or in Brand settings, and OpenPost finds your logo, colors, fonts and voice, and prepares three posts from your own words, with your About page included. Change or remove anything before it is saved. The posts stay drafts.
- Today opens first: your posts on a line through the day, everything that needs you in one list, last week's results and one idea to write next. Drag a post along the line to change its time, or drag a draft onto it. Reply, retry, approve or schedule without leaving the page. If you chose Posts or New post as your start page, that stays.
- Connected agents can build a whole Video Editor edit from one list of segments: cuts, black and white previews, countdowns, titles, transitions and music. The result is ordinary clips you can keep editing, and one undo removes it.
- Connected agents can find and add files from the folder of a project on this device. Large recordings stay where they are and are not copied.
- A **Disc** timer in the Video Editor for workout intervals: a colored ring, large sporty digits and a knob that moves like a second hand. It can beep in the last three seconds.
- Connected agents can add and restyle Video Editor timers in one step, with size, corner, colors and beeps.
- **Bokeh blur**, a quick lens-defocus transition between clips.
- Your week, one fact at a time: posts sent, times seen, your best post, the network that grew, comments answered and your run of weeks, each next to the week before. The last panel puts the week on one image in your theme, square, portrait or wide, ready to post, download or copy. Open it from Analytics or Today.

## [9.26.0] - 2026-12-22

### Changed

- Messages no longer push the page down. Connection state, payment problems, failed refreshes and confirmations appear as toasts at the bottom of the screen.
- The composer asks for missing details, such as a Discord channel, once and below the text. Tabs, text and preview stay in place when you switch accounts.
- Connecting an account skips the extra confirmation when the network offers a single account, and account choices show only the details that tell them apart.
- On phones, the composer shows the avatars of the selected accounts instead of a clipped count, and toasts stay clear of the publish button.
- European and Brazilian Portuguese now cover sign-up, connecting accounts and writing the first post.

### Fixed

- Deleting the draft you are editing from the sidebar no longer fails because of a recent autosave, and the address returns to a new post.
- Text written offline saves when the connection returns, with one offline message instead of two.
- Network badges on account avatars are no longer cropped.
- A new message no longer disappears when it replaces an older one.
- The LinkedIn account list fits small screens.

## [9.25.0] - 2026-12-22

### Fixed

- "Try again" after a slow checkout confirmation now checks your access again instead of opening a second payment. Closing Paddle's window after paying no longer says checkout was closed.
- **Collection issues** in the Inbox no longer lists disconnected accounts, expired Stories or posts older than 90 days. Nothing could clear those entries.
- When a network refuses to share replies through Zernio, the Inbox now says so instead of reporting that the network could not be reached.
- Enlarged product screenshots zoom smoothly out of the page and open fitted to your screen again. Use Zoom in to pan across details; click the screenshot or press Esc to close.
- The Image Editor export dialog shows the encoded file size again, so quality and format changes have visible feedback.
- Hovering a composer account tab with its own edits explains the dot again: its text or media differs from the shared post.
- What’s new keeps the release you were reading in view while it closes, then opens at the newest release next time.
- Video Editor voice generation shows the first model download size before you generate, like music and transcription.

### Changed

- Hosted no longer shows Zernio key setup on the Accounts page. OpenPost runs that connection for every workspace.

### Added

- Turn on “AI-generated content” to add Meta’s AI info label to Instagram feed images, carousels, Reels and trial Reels, or to Facebook Reels.

## [9.24.0] - 2026-12-21

### Added

- Look up supported formats, required settings and destination choices for connected accounts from the CLI, SDK and MCP.
- Filter posts, media, jobs and Inbox items from scripts. Use `--page` in the CLI or `listPage()` for posts and jobs in the SDK to follow results across pages.

### Fixed

- Retrying a workflow, connection or Social Set after a lost response now reuses the saved item. API clients can send the same `Idempotency-Key` for up to 24 hours.
- MCP can read every page of a calendar range. Schedule and publish dry runs now report errors that would block the post.
- CLI and SDK errors keep the API problem code and field details.
- A worker that loses its publishing job to another worker no longer reports a false delivery failure.

### Changed

- Link click breakdowns show browser, operating system, device and known referrer logos beside each row.

## [9.23.0] - 2026-12-20

### Added

- Self-hosted instances with an approved Snap app can connect a Snapchat Public Profile and schedule Stories with one vertical 9:16 JPEG up to 8 MiB.
- Send a single-use link so a client can connect social accounts without joining your workspace. Choose the networks and expiry in Accounts. Available for browser sign-in through Zernio. [Watch the demo](https://openpo.st/changelog-clips/client-connection.mp4)
- Hosted operators can check publishing failures by network and error code, review uncertain and overdue posts, and see reconnect needs, worker queues and recorded X usage in Instance settings.
- Share an analytics chart as a PNG with the selected dates and networks. [Watch the demo](https://openpo.st/changelog-clips/analytics-share.mp4)
- Choose **Repeat this post** to create a recurring workflow draft. Each copy waits for approval before scheduling. [Watch the demo](https://openpo.st/changelog-clips/repeat-post.mp4)
- Open **Mentions** in Inbox to see posts that tag you on Bluesky, Mastodon and Threads.
- Look up Instagram collaborators by exact username with eligible Facebook and Unified Login connections.
- Self-hosted admins can enter a Unified Login configuration ID when setting up Instagram under Provider apps. [Watch the demo](https://openpo.st/changelog-clips/instagram-login-setup.mp4)

### Changed

- Direct Facebook connections upload photos, videos, Reels and Stories from storage. Your media can stay private.
- Removed Discord, Lemmy and PieFed posts keep their publishing history. OpenPost hides the link when analytics confirms removal and restores it if the post returns.
- Sign-up and password reset show requirements beside the password fields. Invitations and email verification keep long addresses readable on phones.
- See how to set up an authenticator app and review signed-in devices in Security. [Watch the demo](https://openpo.st/changelog-clips/security-settings.mp4)
- Create a workspace from the switcher and see which workspace opens next. [Watch the demo](https://openpo.st/changelog-clips/create-workspace.mp4)
- Review access before connecting an account. Check a typed password with the eye button and jump to a missing field when you submit.
- Direct Mastodon and Pixelfed connections open the server picker in one step.
- The homepage tour has a dithered horizon that stays still with reduced motion. A dotted globe marks Porto on the About page.
- See more of each layer name in the image editor and read clip labels, timecodes and inspector controls more easily in the video editor.
- Profile separates public details from private settings. Posting days and access permissions now fit narrow phones.
- Workspace review settings and backup actions are easier to use on phones. Inbox settings explain what your AI provider receives when you turn on comment labels.
- Choose accounts and default formats in a more compact Social Set editor. Resizing the window keeps your unsaved changes. [Watch the demo](https://openpo.st/changelog-clips/group-accounts.mp4)
- Compare in-app and email alerts side by side. Pause optional emails for one workspace or all of them. [Watch the demo](https://openpo.st/changelog-clips/pause-emails.mp4)
- Post history separates revisions from routine saves and keeps the first event clear of the close button. [Watch the demo](https://openpo.st/changelog-clips/post-history.mp4)
- Choose a scheduling shortcut or type a date, then check the publish time before confirming. [Watch the demo](https://openpo.st/changelog-clips/schedule-shortcuts.mp4)
- Saved mentions show connected networks first. Edit a shortcut to see all its saved handles. [Watch the demo](https://openpo.st/changelog-clips/saved-mentions.mp4)
- Pick the format, grouping and accounts for an analytics export without repeating single-account choices. [Watch the demo](https://openpo.st/changelog-clips/analytics-export.mp4)
- Scan writing prompts by category and show examples when you need them. Random now picks from your filtered results. [Watch the demo](https://openpo.st/changelog-clips/prompt-examples.mp4)
- Play a demo beside its highlight in **What’s New**. The video loads when you select it. [Watch the demo](https://openpo.st/changelog-clips/whats-new-demos.mp4)
- Browse demos in the changelog. Select a preview to watch it at full size, then swipe or use the arrow keys to see the next one.
- Discord announcements show up to four video highlights and link to the full gallery.
- Read a shared client review note once and give feedback beside each post. [Watch the demo](https://openpo.st/changelog-clips/review-feedback.mp4)
- Reopen recent projects from a compact list in Studio. On phones, all four screenshot templates fit in two rows. [Watch the demo](https://openpo.st/changelog-clips/studio-templates.mp4)
- Theme Studio shows which theme each workspace inherits and keeps the full page title visible on small screens. [Watch the demo](https://openpo.st/changelog-clips/workspace-theme.mp4)
- **Up next** loads just the three earliest scheduled posts and still shows the full count. API clients can request the same order with `calendar_order=true`.
- Check GitHub permissions while adding a workflow connection. Cancelling or changing workspaces clears unsaved credentials. [Watch the demo](https://openpo.st/changelog-clips/workflow-connection.mp4)

### Fixed

- Retrying workspace creation after a lost response reuses the workspace you just created.
- The mobile app, CLI and MCP identify messaging-only accounts. The CLI catches an unsupported WhatsApp destination before uploading media.
- If a new workflow can’t open, you can reopen the saved draft without creating a duplicate.
- The language picker scrolls out of the way on small sign-in screens.
- When you connect an account, error messages stay clear of the dismiss button at larger text sizes. Keyboard focus stays visible as you move between invalid fields.
- When scheduling drafts together, you can see which accounts need reconnecting and which networks need an administrator to finish setup.
- Calendar keeps posts visible when a daylight saving change skips midnight.
- The CLI schedules weekdays in your workspace time zone, honors explicit offsets and flags times skipped by daylight saving.
- Screen readers now announce the selected search result as you move with the arrow keys. Press Enter to open it. [Watch the demo](https://openpo.st/changelog-clips/command-search.mp4)
- Long filenames wrap in Media details. Saving alt text confirms the change next to the field.
- Inbox labels and the Not spam action stay readable at larger text sizes.
- Closing a dialog while it opens now reverses the animation smoothly. Partially selected checkboxes show a dash. Buttons and checkboxes keep their keyboard focus indicator in high contrast mode.
- The homepage shows a still pattern and stops requesting animation frames when graphics acceleration is unavailable.
- Preview dates for a group of drafts. The range starts tomorrow across clock changes, and cleared manual times no longer block workspace slots. [Watch the demo](https://openpo.st/changelog-clips/draft-dates.mp4)
- Opening a draft from a free tool checks for a saved copy first. A late save can no longer open the composer after a timeout.
- Switching workspaces refreshes your brand colors. Repeated background colors no longer stop the brand kit from opening.
- Discarding a backup locks the restore action until it finishes.
- Preview and zoom in on your screenshot before sending feedback. If sending fails, your report stays ready to edit. [Watch the demo](https://openpo.st/changelog-clips/feedback-preview.mp4)
- Find people opens the right account settings when Grow is off. You can start your first search and retry without seeing the previous error while it runs. [Watch the demo](https://openpo.st/changelog-clips/find-people.mp4)
- Instagram sign-in options fit on small phones, with the direct login first.
- On narrow screens and at larger text sizes, menus, plans and trial buttons stay on screen.
- The upload area stays highlighted as you drag files over its label and clears when you cancel.
- **More filters** keeps your current media search and tags, then returns to the first page of results. [Watch the demo](https://openpo.st/changelog-clips/media-filters.mp4)
- Start a new stock search while the last one loads. Earlier results can no longer replace the ones you asked for.
- Rename a media tag without losing the new tag name you were typing. Escape returns to your draft. [Watch the demo](https://openpo.st/changelog-clips/rename-tag.mp4)
- Long workspace names wrap in the switcher. The language menu fits on narrow screens with enlarged text and announces the selected language.
- Messages in different conversations now each trigger an alert, even when the network reuses a message ID.
- Large mobile uploads now start reliably and stop reporting progress when canceled.
- Reuse multiline post text as a poll question. Adding or removing an option keeps the keyboard focus in the poll. [Watch the demo](https://openpo.st/changelog-clips/poll-options.mp4)
- Press Enter to save a note and keep typing in Scratchpad. A checkmark confirms each save without covering your notes. [Watch the demo](https://openpo.st/changelog-clips/scratchpad-capture.mp4)
- The SDK stops polling jobs and posts at the deadline and rejects invalid page limits before sending a request.
- Check the recipient and remove posts before sending them for review, even on a narrow phone. [Watch the demo](https://openpo.st/changelog-clips/send-drafts.mp4)
- New short links use the domain shown in the form, even after you disable a custom domain. You can review tracking parameters before creating the link. [Watch the demo](https://openpo.st/changelog-clips/link-tracking.mp4)
- If OpenPost can’t download the app when it opens, you can retry from the page instead of seeing a blank screen.
- Enlarge a product screenshot to pan across it or fit it to your screen. The viewer keeps your theme and the Close button in reach.
- Tracked link totals respect the reporting dates after a time zone change. Pending clicks outside the report no longer mark it incomplete.
- Switching voices during a save keeps your new edits intact. You can retry setting a default voice after a connection error.
- Filtering members no longer makes pending invitations look missing. Check a teammate’s permissions before you send an invite. [Watch the demo](https://openpo.st/changelog-clips/invite-role.mp4)
- Create and rename workspaces using up to 100 characters, including emoji. Names over 80 characters no longer block setup.

## [9.22.0] - 2026-12-19

### Added

- Connect a Telegram channel or group with a private code on Hosted or through Zernio on your own server. You can schedule posts without setting up your own bot. [Watch the demo](https://openpo.st/changelog-clips/telegram-connection.mp4)

## [9.21.0] - 2026-12-19

### Changed

- Facebook Page connections now request Insights access by default. Reconnect existing Pages to collect visibility and reach. If Meta rejects `read_insights`, turn off **Request Facebook Page insights** in Instance settings or set `OPENPOST_ENABLE_FACEBOOK_INSIGHTS=false` and restart OpenPost.
- Read YouTube figures on individual channels and videos. Totals, trends and rankings exclude YouTube data.

### Added

- Add caption tracks in several languages to one YouTube video or Short. Choose a timed VTT or SRT file for each language. [Watch the demo](https://openpo.st/changelog-clips/youtube-captions.mp4)
- Give the same YouTube video a translated title and description in each language. [Watch the demo](https://openpo.st/changelog-clips/youtube-translations.mp4)
- Choose a frame or upload a cover for Facebook videos and Reels. You can also pick an image from the post for Facebook or Instagram Reels. [Watch the demo](https://openpo.st/changelog-clips/facebook-cover.mp4)
- Mark eligible Instagram feed posts and Reels as paid partnerships when connected through Facebook Login.

### Fixed

- Slow media transfers have more time to finish. LinkedIn videos and documents, Bluesky videos and Threads posts now resume from saved uploads while processing.
- Instagram checks for an existing post when publishing is interrupted. It only links a matching post from the original publishing window.
- Facebook recognises more video processing failures. Google Business Call buttons use the phone number on the listing.
- TikTok daily limits and YouTube upload caps stop automatic retries. YouTube sign-in explains when a channel is missing or suspended.
- Instagram reports reposts separately from shares. Repost rules use shares only when a repost count is unavailable.
- The changelog opens correctly with reduced motion enabled. Play the short demos when you’re ready.

## [9.20.0] - 2026-12-18

### Fixed

- Facebook Page analytics now show when visibility and reach need additional access, keep feed engagement available and count reactions once. Operators with Meta approval can set `OPENPOST_ENABLE_FACEBOOK_INSIGHTS=true` and reconnect Pages to grant `read_insights`.
- A failed first comment no longer marks a live YouTube Short or Instagram Reel as failed. Retry an affected destination to reuse the published video and send the comment without uploading the video again. Analytics now exclude first comments.
- WhatsApp Business sign-in now opens Meta’s number picker without requesting a second selection from Zernio.

### Changed

- The container uses Alpine’s Oils shell and standalone utilities in place of BusyBox. Update custom scripts that invoke BusyBox applets directly. The health endpoint now accepts HEAD probes from GNU Wget.

### Added

- Instance admins can choose which networks use a shared Zernio key in Settings or Docker Compose. Team members sign in directly from Accounts without setting up Zernio. Each workspace gets its own profile, and existing connections keep their credentials.
- Open What’s new from your profile to see highlights and a link to every change in that release. A reminder appears when your OpenPost instance updates.

## [9.19.0] - 2026-12-17

### Added

- People with a private OpenPost Hosted signup link can choose a plan and create an account while public registration stays on the waitlist.

## [9.18.0] - 2026-12-17

### Fixed

- Scheduled posts keep temporary attachments when a file is reused or another destination fails. Interrupted upload retries can no longer delete a video awaiting analysis.
- Uploading the same file again repairs a missing copy. If a file is missing or in Trash at publish time, OpenPost explains how to upload or restore it.

### Added

- Self-hosted users can send feedback to the OpenPost team on Discord by default. The form names the recipient, lets you skip the screenshot and shows exactly what you attach. Existing custom destinations and explicit opt-outs still apply.

## [9.17.0] - 2026-12-16

### Removed

- Snapchat is no longer a publishing destination. Zernio no longer offers organic Snapchat posting, so existing Snapchat connections could not publish.

### Fixed

- Required confirmation checkboxes, such as TikTok's preview and consent boxes, now say `Confirm "I previewed this post"` instead of the ungrammatical "I previewed this post is required".
- `openpost post create` no longer sends TikTok's direct-connection posting method and Only me audience to Zernio TikTok accounts. Zernio has no posting-method choice and offers audiences per creator and media type, so the CLI now sends only the audience you pass with `--tiktok-privacy`.
- Instagram direct messages through Zernio sync again. Some conversation times use an offset without a colon (`+0000`), and OpenPost rejected the whole page.
- Analytics still waiting for the provider's first measurement now say so, instead of reporting a failed collection.

### Changed

- Zernio Pinterest accounts now pick a board from a list in the composer instead of typing its numeric ID. The API still takes the numeric `board_id`.
- New accounts start with Analytics and Inbox activity on where the network supports them, so they fill without a trip to account settings. Direct messages and Grow stay opt-in. Directly connected X accounts start with everything off, because their reads spend the workspace's X budget. Existing accounts keep their current choices.
- Workspace admins can now set up Zernio with their own API key from **Accounts → Set up Zernio**, including on OpenPost Hosted. Instance admin access is no longer required. The same applies to connecting a Slack bot.

## [9.16.0] - 2026-12-15

### Added

- AI decision models now support typed yes/no, choice, and rubric evaluations in one request through OpenRouter `/api/v1/decisions` or an OpenAI-compatible gateway, with `OPENPOST_DECISION_MODEL` settings, shared usage accounting, and Hosted zero-retention routing enforcement.
- Choose Check draft in the composer to catch placeholders and, when AI decisions are enabled, missing attachments, promised comments and wording your voice profile avoids. Warnings take you to the relevant field and never block scheduling.
- Route comments, feed items and releases by intent with AI Router. Set confidence thresholds, send uncertain comments to Inbox and inspect each decision in Runs.
- Workspace admins can opt in to labels for new public comments. Filter Inbox by reply needs, questions, support, leads or suspected spam. Dismiss labels without changing read status or hiding comments.
- Repost rules and per-post schedules can skip time-sensitive wording before removing or creating a repost. Analytics lets editors check the wording of a published post and still repurpose it manually.
- Focus Zooms in the Video Editor: spring-smoothed zooms aimed by clicking or dragging on the preview, with Gentle, Smooth, Quick and Instant presets, a timeline strip for dragging and trimming each zoom, and exports that keep screen detail by decoding zoomed clips up to native 4K.
- Find activity suggests zoom moments from a screen recording's own pixels, Auto-zoom clicks turns cursor clicks into smooth zooms, and Follow cursor tracking keeps a zoom on the pointer between clicks. Every suggestion is reviewed before it applies.
- Demo layouts reframe a recording for portrait or square destinations: six presets including Screen + camera and Portrait focus, camera shrink during zooms, and Follow focus when switching aspect ratios.
- Pointer tools import Cap or OpenPost cursor sidecars, smooth cursor motion with click rings, and scale the pointer up to 3×, with an honest notice when the recording already shows its own cursor.
- Arrow, Highlight box and Spotlight callouts in Shapes, dimming everything outside the spotlight cutout.

### Changed

- When a decision model is configured, Post Builder checks drafts against your facts and direction. Draft suggestions check saved references and voice rules, and meme suggestions check caption order.

### Fixed

- TikTok posts through Zernio now show only the audiences available for the selected account and format. If a saved audience is no longer available, OpenPost asks you to choose another before publishing.

## [9.15.0] - 2026-12-14

### Added

- Publish TikTok photo posts and carousels (1–35 JPEG, PNG, or WebP images) through Zernio alongside MP4 video, with photo titles, cover selection, auto-add music, and the same audience, commercial disclosure, and confirmation controls.
- Publish carousels, multi-image posts, Stories, Reels, videos, GIFs, and LinkedIn documents through Zernio across Instagram, Facebook, LinkedIn, X, Threads, Bluesky, Pinterest, Discord, and Telegram.
- Publish threads on X, Threads, and Bluesky through Zernio. Each post keeps its own text, media, and alt text, and the whole thread is sent in one request so it never publishes halfway.

### Fixed

- Clients reviewing a post see the account's alias, or its @username when it has none, instead of its internal slug. Delivery history uses the same name.
- Sending one post for review preselects the client when the workspace has exactly one.
- The Schedule dialog says a date and time are still needed instead of leaving Schedule disabled without a reason.
- Post previews follow the interface language, including timestamps, engagement counts, actions and empty-media hints.
- Remove extra outer padding around the composer preview pane and revert thread posts to the clean hover drag handle without numbered badges.
- Fix variable-height thread reordering glitches and oscillation when dragging posts in the composer.

## [9.14.0] - 2026-12-14

### Changed

- Read comments on one post together across networks, reply from the receiving account and switch between Unread, All and Follow-up.
- Open Links from the sidebar. The library starts with standalone and imported links, with separate views for post links and all links. Existing addresses stay in Standalone.
- Compare click sources, countries, devices, browsers and times side by side. A link shared by several accounts on one post now counts once in that post’s total.
- Compare networks by metric in Analytics, including follower losses and missing measurements.
- Accounts flags known publishing issues automatically. Instance admins can manage Zernio for their workspace in Settings → Configuration → Provider apps.

### Fixed

- Keep Inbox content legible during refresh, restore link searches when going back, and prevent chart dates from overlapping.
- Keep sentence punctuation outside tracked URLs in Arabic and East Asian text. Preserve tags with punctuation when exporting and importing links.
- If a session ends while changing a link’s status, show which link stayed unchanged and offer the action again after sign-in.
- Remove the unavailable title from scheduled workflow templates and point to account settings when a post needs reconnection.
- Plan or move a draft with a time from Calendar or Posts, including on phones. Ideas keep their tentative dates.
- Reopen cloud video projects directly from Studio.

## [9.13.1] - 2026-12-13

### Fixed

- Allow the reverse proxy to request HTTPS certificates for verified branded link domains while keeping forwarded requests blocked.

## [9.13.0] - 2026-12-13

### Added

- Create tracked links, connect branded subdomains and review click reports in Analytics. Track a pasted URL from the composer and open a published post to see results alongside network metrics.
- Create links and check results on mobile, or automate link creation and reporting with Workflows, the API, CLI, SDK, MCP and n8n.
- Connect up to ten branded domains per Hosted workspace. Copy both DNS records together and choose a verified domain as the default.
- Request HTTPS certificates for branded links after verifying the workspace claim and both DNS records through the reverse proxy's private permission check.
- Flag comments, mentions and reviews for your team. The Follow-up view includes flagged items you have already read.
- Drag a sidebar draft onto Calendar, move it between days and times, or choose **Plan on calendar**. Planning leaves the post in Drafts until you schedule it.
- Crop a library photo from the composer and keep the original.

### Fixed

- Open repurposed posts in the composer, show how to restore publishing access and clarify draft dates, account roles and timezone settings.

### Changed

- See how often a workflow runs on its trigger. Scheduled drafts start with an empty text field and queued previews explain what they are waiting for.

## [9.12.2] - 2026-12-13

### Fixed

- TikTok via Zernio now explains that it needs an MP4 and lets you add it from platform settings before choosing your audience and confirming the video.

## [9.12.1] - 2026-12-13

### Fixed

- Instagram sign-in through Zernio now opens Instagram when the authorization link includes a URL fragment.
- TikTok sign-in through Zernio now opens the authorization screen when the registered callback ends in a slash.

## [9.12.0] - 2026-12-13

### Added

- Write and autosave drafts in Create before connecting an account. Compare a suggested edit with your text, keep or dismiss it, and teach a voice from a rewrite.
- Save public Inbox comments and Analytics posts as sources. Use Adapt to pair a reference with your own experience.
- Pick posting days and a weekly goal. Plan week proposes drafts before ideas and leaves scheduled posts in place. Assistants can read the week with `get_content_week`.

### Changed

- Start a voice with a post you wrote. Mobile generation now uses account voices. Writing prompts leave out private interview answers.

## [9.11.1] - 2026-12-12

### Fixed

- Month and Week show the full calendar when the workspace has room, including on laptops and tablets. Crowded hours open a list of the day’s posts.
- Published examples in Voice profiles stay readable on small screens. Identical cross-posts appear once, and selecting a preview keeps the full text.

### Changed

- Choose Bug or Idea in the shorter feedback form. Screenshots and diagnostics are optional, and the send button stays in view on small screens.

## [9.11.0] - 2026-12-12

### Added

- Create brings ideas, saved links, notes and drafts together. Pair an example with your own story, preview a week of tentative dates and create a draft when the text is ready.
- Share text or a link into Scratchpad on mobile. MCP assistants can find inspiration, read an account's writing preferences and plan a week with your approval.
- Open a full image or browse attachments from the post composer. Edit a photo and replace it in place without losing its alt text.
- Hosted instance admins who also administer the workspace can now connect Slack bots and enable Zernio for selected networks.

### Changed

- Calendar shows compact post previews and tentative plans. Choose **No date** to give a note a day without scheduling delivery.
- Voice profiles now start with posts you choose and edits you want remembered. The composer shows which voice each selected account uses.
- Post published alerts are now opt-in. Existing notification preferences are unchanged.
- On mobile, switch between visibility, engagement, and followers above the chart. The calendar fits narrow screens, and Inbox filters now use a single account picker.

### Fixed

- The All tab shows the full image, including tall screenshots. Account previews keep each network's layout.
- Reading or replying in Inbox clears the matching unread alert for you.

## [9.10.0] - 2026-12-12

### Fixed

- The Threads delivery report and CLI post JSON now show which step failed and, when available, the carousel item and provider trace ID. History keeps these details after a successful retry without storing the media URL in the error. A failed container check before publishing no longer suggests the post might have gone live.
- Fixed an HTTP 400 error that prevented Google Business locations from appearing after sign-in.
- When a destination requires a specific format, you can choose it in the composer. Zernio uploads ignore thumbnail metadata and cleared options that do not apply.
- Workspaces that imported accounts from several Zernio profiles can reconnect each destination through its original profile after changing keys. Those profiles remain reserved for the workspace.
- A post no longer reports a missing optional setting as a choice the network removed.
- Editing an Instagram draft connected through Zernio no longer switches it to an unsupported carousel format.
- You can retry an Inbox refresh after losing your connection. A failed refresh no longer shows an error after you leave the page.
- New Zernio messages arrive while older conversations are still importing. Inbox hides the reply box when a network requires a recent incoming message and there isn’t one.
- Mobile preserves your edits while destinations load or automatic generation finishes. Saved destinations that are no longer available remain visible until you remove them.
- Text cards handle Unicode paragraph breaks, including pasted text with blank lines.
- Send feedback now freezes the page for marking in well under a second instead of about two seconds.

### Added

- Self-hosted instance admins can enable Zernio sign-in for selected networks in workspaces they administer. Members can connect their own accounts in OpenPost without a Zernio key and schedule posts alongside direct connections if they have publishing access.
- Eligible Zernio accounts can sync analytics, comments, business reviews and conversations, including WhatsApp Business replies. Slack also supports direct channel posting with a bot token.
- Direct connections support hiding X replies, liking or unliking Bluesky replies and collecting Google Business location metrics with the required permissions.

### Changed

- Start the app and its private database from any checkout with `bun dev`. Run `bun run setup` to prepare browser tests.
- Posts and Calendar load less attachment data. Generating multi-page text cards takes less time and memory.
- Before upgrading a self-hosted instance, back up PostgreSQL, local media and the encryption key. To roll back to v9.9.0, restore that backup with v9.9.0.
- Posts, account settings and editors have shorter instructions. Inbox filters now use the same controls for replies and messages.

## [9.9.0] - 2026-12-11

### Added

- Send feedback has a keyboard shortcut, ⌥⌘F (Ctrl+Alt+F on Windows and Linux). It takes a screenshot first and lets you drag over the part of the page you mean, or keep the whole page, before the form opens.

### Changed

- Feedback diagnostics keep the tab's recent failed requests and page errors across reloads, and the form shows how many there are before you choose to include them.
- Everyday buttons no longer show tooltips. This covers composer settings, preview and shared content, channel tabs, inbox actions, and the editors' playback, zoom and undo controls. Tooltips remain for specialist editor tools, account avatars without names, full dates, warnings and the reason a button is disabled.
- The Theme Studio preview now shows the real app sidebar and the Analytics page with live charts, so you see your theme on the screens your team uses.

### Security

- Server and CLI builds use Go 1.27.5 and golang.org/x/net v0.64.0, which fix denial-of-service issues in HTTP, multipart, JSON and IDNA handling (GO-2026-7037, GO-2026-7038, GO-2026-7039, GO-2026-7049, GO-2026-7051, GO-2026-7052).

### Fixed

- The Theme Studio editor preview no longer stays blank when you open a theme from the Theme Studio list.
- Dragging Accent hue in Fine-tune no longer leaves the theme with an error. The accent keeps readable contrast at every hue, and chart colors follow it.
- A single landscape video now goes to the video format on Threads, Instagram and Telegram, instead of a carousel that asked for a second item. X, Bluesky and Telegram also pick a format that accepts mixed images and video, or several images, when one exists.
- A destination that cannot take the attached media now says so plainly, for example "dev/null does not support video", instead of "no more than 0 item(s)".

## [9.8.0] - 2026-12-10

### Fixed

- Large video uploads no longer fail when finishing them takes longer than the proxy in front of OpenPost waits. The server verifies files over 512 MiB in the background, and the web app, mobile app, CLI and SDK wait for it to finish.

## [9.7.0] - 2026-12-10

### Changed

- Post directions and idea discovery now run in the background and keep working when they take longer than a minute or two. Leaving the screen cancels them.
- The editor assistant shows each completed step while it works instead of waiting for the whole turn.
- `POST /publication-builds/angles` and `POST /publication-opportunities/discover` now return `202` with a run to poll at `GET /publication-builds/angles/{id}` and `GET /publication-opportunities/discover/{id}`, and accept an optional `Idempotency-Key`. Each run can be cancelled with `POST .../{id}/cancel`.
- `POST /editor-agent/assistant` now streams `application/x-ndjson` events (`started`, `heartbeat`, `step`, then `done` or `error`).
- The Client workspace role is now called Approver, and the Review-only client access setting is now Review-only approver access. Rights are unchanged. Existing members, invitations and settings carry over; API and CLI callers must send `approver` instead of `client` for the role and `approver_review_only` instead of `client_review_only`.
- Pages that load many panels at once respond faster: database connections opened for a burst of requests now stay open for the next one instead of being closed and reopened.
- Connected accounts load faster in workspaces with many accounts: their feature settings are read in one query instead of several per account.
- API responses of 1 KiB or more are gzip-compressed for clients that accept it, so post lists and calendars download several times faster on slow or distant connections.
- Signed-in requests no longer write to the database on every call; session activity is recorded at five-minute resolution.
- The Video Editor's local AI features (transcription, voice, music, upscaling) download their WebAssembly runtimes Brotli-compressed, about six times smaller than before.
- With S3-compatible storage, browsers play audio and video and open media files directly from the bucket through short-lived presigned links, after OpenPost checks access, instead of streaming them through the OpenPost server. Images, thumbnails, posters, downloads, mobile and CLI requests, and links fetched by social networks still stream from OpenPost. Local storage is unchanged.
- Large media uploads to S3-compatible storage, including Cloudflare R2, now go straight to the bucket in 16 MiB parts from the web app, mobile app, CLI and SDK. Each part retries on its own, so a dropped connection no longer restarts a large video, and files above 5 GB no longer pass through the OpenPost server. Cancelling an upload releases the stored parts.
- Self-hosting: the bucket CORS rule no longer needs to expose the `ETag` header. Add a lifecycle rule that aborts incomplete multipart uploads (Cloudflare R2 does this after seven days by default). The upload-session API adds `accept_multipart`, a part-signing operation and an abort operation; see the media storage reference.
- Posting schedule settings keep time variation and the composer's time range under More options, so the weekly times come first.
- Appearance hides the colour choice while a custom theme is selected, since custom themes set their own colours.
- Settings are grouped by who they affect: You, the current workspace, Organization, and Instance. Tabs you cannot use are hidden, so only the owner sees Ownership and the organization audit log, and only owners and admins see the other organization tabs.
- Organization branding and the Theme Studio entry moved to Organization > Branding. Workspace Appearance now only picks the workspace theme.
- Queue reminder emails moved from Posting schedule to Notifications, since each person chooses them for themselves.

### Fixed

- AI meme suggestions now stop after 80 seconds with a clear timeout, instead of failing at the proxy.
- Upload buttons in settings match the height of the buttons beside them on desktop.
- The Send invite button lines up with the email field.
- The invite form no longer repeats the role description under the Role picker; each option's hint explains it.
- Notifications no longer stays on a loading placeholder when your preferences fail to load.
- Owners see Audit log and Ownership even while working in another organization's workspace.
- Links to settings you cannot open (posting schedule, billing) are hidden, and a workspace settings link opens Members when General is not yours.

### Added

- Organization owners can make any organization member an Admin, or turn an Admin back into a member, from Settings > People. Admins manage billing, branding, themes, single sign-on and workspaces. Each change asks the owner to confirm their identity and is recorded in the organization audit log.
- The SDK `Workspace` type and `openpost workspaces` JSON output include `organization_role`, the caller's role in the workspace's Organization.
- Self-hosted operators can set `OPENPOST_UPLOAD_URL` to send MCP file-picker uploads to a separate origin, so large files can bypass a CDN's request-body limit.

## [9.6.0] - 2026-12-09

### Added

- Instance administrators can create a ready-to-use account, optionally with a complimentary plan and workspace, from Settings > Instance > Users or with `openpost create-account`, even when registration is closed.
- Theme Studio at `/themes`: a full-screen place to build brand themes from a style, brand colour, background, fonts, corners and spacing, with a live preview, readability checks, undo, and keyboard save. Fine-tune, fonts, code and revisions stay one tab away.
- Theme Studio sets the organization default and each workspace's theme in one list, so every client workspace can carry its own brand.
- Built-in styles with a tinted background now offer a tone: Warm, Gray or Slate.

### Fixed

- People invited to a workspace can now create their account on Hosted while the waitlist is on, without choosing a plan, and land on the invitation after verifying their email.
- Tabs and segmented controls now show a clearly selected segment (fill, border and heavier label), a visible hover, and comfortable label padding in every built-in style and both colour schemes.
- Media tag filters render as proper chips with a visible fill and border, a clear hover and selected state, and a labelled "Manage tags" action.
- Settings now uses the section rail from 1280px wide and the section picker below that, so settings panels keep a usable width on laptops and tablets.
- Timezone names in settings show today's offset name, such as Western European Time for Lisbon, instead of the historical one from 1970.

### Changed

- App branding is now organization branding: one name and square logo that organization owners and admins can show instead of OpenPost in every workspace, client workspaces included. Turning it off keeps the name and logo for later. Workspace overrides, dark logos and wordmarks are removed; each workspace keeps its own avatar.
- `PUT /api/v1/app-branding/{workspace_id}` replaces the separate organization and workspace branding writes and takes `enabled` with a `profile` of `display_name` and an optional `logo`.
- Inviting someone or changing a member's role now explains each role: Admin, Editor, Client and Viewer each show one line on what they can and cannot do.
- A brand kit that you cannot edit now says that only workspace admins and editors can change it.

## [9.5.2] - 2026-12-09

### Fixed

- Threads now retries a carousel or media item when Threads fails to download it from your public media URL (Meta error 1/2207052), instead of failing the whole post. If the download keeps failing, the delivery report names the carousel item, says the post does not need editing, and offers a retry. Publication history now shows "Media link prepared" for media that the provider downloads itself, rather than "Media upload started". (#590)

## [9.5.1] - 2026-12-08

### Fixed

- Stop Instagram own comment replies from reappearing as unread engagement or firing repeated notifications every sync, and deduplicate engagement notifications by provider comment identity.
- Let single-item Required destination details span the full card width instead of squeezing into half a two-column grid.
- Highlight Discord mentions as blurple pills, preserve selected mention ranges in read-only and full previews, and auto-link bare domains and Markdown links on networks that support them.

## [9.5.0] - 2026-12-08

### Added

- Clients can see every post waiting for their approval in one review inbox and approve them all at once. A post edited after it was sent is skipped and stays blocked until it is sent again.
- Authors can send several posts to a client for review in one step. The client gets one notification and one email for the whole batch, and the author gets one notification when the client approves them.
- Workspace admins can turn on review-only client access. Clients then see only the posts sent to them for review plus scheduled and published posts, and can no longer open other drafts or the media library, or connect accounts. It is off by default.
- When a client requests changes, the author sees their feedback in the composer.
- A review shows the name of the team member who sent it, and the sidebar shows clients how many posts are waiting for them.
- Review-only clients keep the workspace's theme and branding, and see each post's channel and account in the preview.
- Review-only clients no longer get notifications or emails about the inbox, accounts or failed posts. Turning review-only client access off needs a signed-in browser session, so an API or CLI credential cannot release clients.
- The calendar marks a scheduled post that needs a client's approval before it can publish, such as one scheduled before the workspace started requiring client review. The day's details also show when a client approved a post.
- Mention Discord roles, people, `@everyone` and `@here` by typing `@` in a post's Discord tab. OpenPost publishes the real mention tags and pings exactly the mentions you pick.
- Choose Slovenčina in the web app to use Slovak for sign-in, client review, posts and other translated controls. Untranslated messages use English.

### Fixed

- Daily digest emails now link each item to its post.
- Reading a post's history or a conversation without access now answers with an access error instead of a server error.
- Ideate now suggests topics when you use a custom OpenAI-compatible gateway. The default OpenRouter connection still researches recent sources.
- A destination format specified through the API now stays selected when you open the post in the composer. API clients can still request automatic selection explicitly.
- Google Business now opens the Google consent flow when you choose Connect on the accounts page.
- Mastodon mentions now sync when the instance grants the standard read permission. Reconnect once if your existing grant was saved without scopes.
- A Discord picker selection now pings only the selected text, even when the same message contains a typed mention of the same role or another broadcast. New broadcast selections stay bound to the Discord server where you chose them.
- Explain what a Discord bot needs when a mention option is unavailable, and document enabling Server Members Intent and the @everyone permission.

### Changed

- Tooltips appear far less often. They stay on unclear icon buttons, shortcuts, status icons, disabled controls and cut-off names, and open after a slightly longer pause.
- The Discord Mentions settings now appear only on posts that already use them. The `mention_policy` API setting keeps working.
- Discord permission changes reach OpenPost within a minute instead of 15 minutes.

## [9.4.0] - 2026-12-07

### Added

- Support `mention_policy: "everyone"` for Discord bots when the bot has Discord's Mention Everyone permission in the target channel, along with quick-insert controls for `@everyone`, `@here`, and selected role or member mention tags in the composer.

### Fixed

- Removed the duplicate "None" choice on Discord Mentions and other select settings that already define a default option, and preserved unavailable saved select values as disabled choices with a clear reason.

## [9.3.2] - 2026-12-06

### Changed

- Automated CLI wrapper and Android release identity bumps before tagging so releases no longer stall on post-tag version checks.
- Sped up local verification, CI caching, Go database test fixtures, frontend test execution, and release binary builds, and pruned redundant tests across the repository.

## [9.3.1] - 2026-12-06

### Added

- Post previews now show links, hashtags and mentions the way each network does. X shortens links like its t.co display, Mastodon and Pixelfed hide `https://` and shorten long links, Instagram and TikTok leave links as plain text, Threads links only its topic tag, and LinkedIn and Facebook leave a typed @name as text. The composer colours them the same way while you edit in the preview.
- Link cards in previews load the linked page's own title, description and image, as each network shows them when the post goes out. A title or description set on the variant still wins, and Telegram text posts now show their link preview.

### Fixed

- Bluesky link cards now go out with the page's title, description and image instead of a blank card. OpenPost reads the page and uploads its image as the card thumbnail, as the Bluesky app does, and still publishes the post when the page cannot be read.
- Scheduling no longer fails when a random posting delay could move the post into the past. The next open slot skips such times, and a composer left open moves a draft whose time went stale to the next open slot with a notice instead of scheduling it at a time the button did not show.

## [9.2.2] - 2026-12-06

### Fixed

- Keep video caption parsing responsive and use secure randomness for recording recovery IDs, including on self-hosted HTTP instances.
- Confine local media and backup extraction to their configured directories, and cap redirects when importing media from a URL through MCP.
- Connect Instagram Business and Creator accounts shared through Unified Login without requiring a linked Facebook Page, preserving the system-user token for publishing.

## [9.2.1] - 2026-12-04

### Fixed

- X accounts can be connected again with X developer apps created on or after December 1, 2026, which cannot enable OAuth 1.0a. Set `X_OAUTH2_CLIENT_ID` and `X_OAUTH2_CLIENT_SECRET` (or `oauth2_client_id` and `oauth2_client_secret` on the X entry in `OPENPOST_PROVIDER_APPS`) and OpenPost connects X with OAuth 2.0 and PKCE.
- ChatGPT, Claude, and other MCP clients that register themselves can now connect end to end. Registration accepts the standard `grant_types` and `response_types` fields, ignores metadata OpenPost does not use, and names the value it rejects.
- The `mcp:read` and `mcp:full` scopes that OAuth discovery advertises can now be registered. A client that registers with them, or with no scope, gets an MCP token that works at `/mcp`, stays read-only for `mcp:read`, follows the workspaces and accounts you approve, and stops working when you disconnect the application.
- Connecting a Mastodon or Pixelfed account through dynamic registration no longer fails with "provider operation is not ready: needs_configuration" after you paste the authorization code. Instances typed without `https://`, in another letter case, or registered by another server process now pass the same readiness check that the Accounts page shows.
- When a provider connection is blocked by readiness, the server now logs a warning with the provider, the instance, the readiness state and its blockers.
- Settings that a variant's current mode, format or media no longer shows, such as TikTok's Direct Post options after switching to Upload, or a TikTok photo option left on a video, no longer block a scheduled post. OpenPost now ignores these hidden values when it checks a post and leaves them out when it publishes, so they never reach the provider (#576).
- Uploaded videos can be seeked, and play in Safari on Mac, iPhone and iPad. Media links now answer byte-range requests with local and S3-compatible storage alike.

### Added

- Instances that already use X OAuth 1.0a move each connected X account to OAuth 2.0 on its next use once OAuth 2.0 credentials of the same X app are set, with no reconnect. X retires OAuth 1.0a on January 31, 2027; without OAuth 2.0 credentials OpenPost keeps using OAuth 1.0a and logs a startup warning.
- X OAuth 2.0 accounts refresh their rotating tokens automatically, upload media through the X API v2 media endpoints, and revoke their token on disconnect.
- Every documentation page ends with "Was this page helpful?", a prefilled "Report a problem" link for that page, and "Edit this page".
- The SDK, HTTP API and self-hosting guides include a prompt to hand to a coding agent, with copy and Open in Cursor buttons. Each prompt points the agent at the current Markdown copy of the docs.
- `@getopenpost/sdk` documents every public method and type inline for editors, and the SDK and CLI packages ship an `AGENTS.md` with usage rules for coding agents.
- Polish is now an interface language. Choose Polski from the language menu or in profile preferences to use the app in Polish, with dates and numbers formatted for Poland. The offline page also shows Polish when Polish is the chosen or browser language.
- Videos in post previews now play. Press the play button on any preview video, in the composer, in client review, on the post page, in the full preview and in the free preview tools, to watch it with sound. Feed posts switch to the browser's player for pausing, seeking, volume and full screen, and Reels, Stories and Shorts pause with a tap as they do on the platform. Only one video plays at a time, and playback stops when the preview closes, is hidden, or moves to another slide.

### Changed

- Sign-in and the first page load download about 180 KB less JavaScript. OpenPost now loads its theme color checker only when a workspace uses a custom theme.

## [9.1.1] - 2026-12-03

### Fixed

- Saving a post in the composer no longer sends destination settings that the destination's current format rejects. A link in the post text was copied into the `url` setting of every destination outside a fixed list, so Discord attachments and TikTok photo posts failed with "url is not supported", and the composer hid the field, leaving no way to clear it. Settings left over from an earlier format are dropped the same way. Opening an affected post and saving it again repairs it.

### Added

- Self-hosted TikTok apps can enable Direct Post and inbox upload independently. Set `OPENPOST_DISABLE_TIKTOK_INBOX_UPLOAD=true` to stop requesting `video.upload` and offer only Direct Post, or `OPENPOST_DISABLE_TIKTOK_DIRECT_POST=true` to stop requesting `video.publish` and offer only Upload. Previously OpenPost always requested both scopes, preventing Direct Post-only apps from dropping `video.upload` before TikTok app review. The composer now lists only the enabled posting mode, and posts saved with a disabled mode surface a clear validation error instead of failing at TikTok.

## [9.0.2] - 2026-12-02

### Fixed

- Instagram accounts connected through Facebook Login collect direct messages and can send replies again. OpenPost now reads and sends them through the connected Facebook Page, where Meta serves them, instead of the Instagram account ID, which returned no conversations and refused replies. Accounts that backed off after repeated empty syncs pick messages up within six hours, or right away when a new message arrives through a webhook.
- A workflow **Create draft** step with no destinations now fails with "Select at least one destination" instead of succeeding and saving a post with no destinations. Before, such a post failed only later at approval or scheduling. When opened in the composer, it showed the workspace's default destinations, so scheduling it could publish to every connected account. The step checks destinations after resolving its Social Set, so a Social Set with no accounts is caught too.
- The web composer opens a saved post without destinations with your default Social Set selected, as it does for new posts and as the mobile app already did, instead of selecting every connected account.
- Ideas no longer fails after three minutes when the four options need a rewrite or the AI provider is slow. A build now has up to eight minutes.
- With local storage, Ideas can read attached images and other files, and image editing can read its source image. Before, both failed with "OpenPost could not read selected asset 1." or a storage error.
- The server log now records the failure code of every failed Ideas build, not only provider rejections.
- A Facebook post with a link is no longer sent again without the link after an HTTP 5xx, 408 or 429 response. The text-only fallback still runs when Facebook explicitly rejects the link.
- Facebook, Threads and Instagram publishing errors with HTTP 5xx or 408 and Graph code 1 ("An unknown error occurred") are no longer treated as safe-to-retry rejections. OpenPost blocks retry for the unconfirmed delivery and either checks its status or asks for manual review. Client errors (other 4xx) with code 1 are still reported as rejected.
- Instagram no longer repeats an unconfirmed Story publish, or an Instagram publish that gets media-not-ready code 9007 (subcode 2207027) with HTTP 5xx or 408. Stories now also recover when a later publish attempt is rate-limited with a confirmed client error.
- The container image installs BusyBox 1.37.0-r32, which fixes CVE-2026-140044.
- The workflow editor now marks **Create draft** destinations as required, as it already did for AI drafts, and flags the step until you choose a Social Set or accounts.

## [9.0.0] - 2026-12-01

### Changed

- TikTok Direct Post now follows TikTok's required posting experience. The TikTok destination shows the creator's TikTok nickname, and privacy choices use TikTok's names: Everyone, Friends, Followers and Only me.
- Commercial content disclosure is now one **Disclose commercial content** toggle. When it is on, you choose **Your brand**, **Branded content** or both, and OpenPost shows the label TikTok will apply. Branded content can't be posted with **Only me** visibility. Posts saved earlier keep their disclosure choices.
- The **I confirm I can use this music** checkbox is replaced by TikTok's Music Usage Confirmation (and Branded Content Policy for branded content), shown before you post. After posting, OpenPost tells you TikTok can take a few minutes to process the post.
- When TikTok isn't accepting more posts from an account, the destination asks you to try again later instead of showing a generic error.
- Error messages across the app say what failed and what to do next, instead of "Failed to save draft" or "Could not load posting options". Composer warnings name the account they are about, and loading errors that were only in English are now translated.
- Server validation errors explain the problem in plain words, for example "Pick a time in the future to schedule this post." instead of "scheduled_at must be in the future".
- A failed post names the network that rejected it and says what to try next.
- **Breaking:** the `openpost publication` command group and the rendition names are removed. Use `openpost post` for everything:
- `openpost publication create|list|view|update|delete` is now `openpost post create|list|view|update|delete`
- `openpost publication validate|schedule|cancel|publish-now|retry|events|comments|reply` is now `openpost post validate|schedule|cancel|publish-now|retry|events|comments|reply`
- `renditions <publication-id>` is now `post variants <post-id>`
- `delete-rendition` is now `post delete-variant`
- `reply <rendition-id>` is now `post reply <variant-id>`
- `inbox --publication-id` is now `inbox --post-id`
- `openpost post update --content` now always derives the title from the new content unless you pass `--title`.
- JSON output keys still mirror the API, including `publication_id` and `renditions`.
- **Breaking:** the old MCP tool, prompt, and parameter names are removed and no longer accepted. Use the post and variant names:
- `create_publication|list_publications|get_publication|update_publication` is now `create_post|list_posts|get_post|update_post`
- `validate_publication|schedule_publication|cancel_publication|publish_publication_now|list_publication_events` is now `validate_post|schedule_post|cancel_post|publish_post_now|list_post_events`
- `set_publication_renditions` is now `set_post_variants`
- `reply_to_rendition|list_rendition_comments` is now `reply_to_variant|list_variant_comments`
- prompt `adapt_platform_renditions` is now `adapt_post_variants`
- parameters `publication_id`, `rendition_id`, and `renditions` are now `post_id`, `variant_id`, and `variants`
- `list_inbox` and `mark_inbox_read` take `post_id` instead of `publication_id`
- structured results use `post` and `posts` instead of `publication` and `publications`
- the widget views `publication`, `publications`, and `renditions` are removed; use `post`, `posts`, and `variants`
- The unprefixed `search`, `query`, and `execute` tool names are removed; use `search_operations`, `query_operation`, and `execute_operation`.
- The TypeScript SDK (0.6.0) now uses post and variant names only: `client.posts`, `upsertVariants`, `deleteVariant`, `retryVariant`, `describeVariant`, `summarizePost`, and the `Post`, `PostVariant` and related types. Breaking: `client.publications`, the `Publication` and `Rendition` types, `upsertRenditions`, `deleteRendition`, `retryRendition`, `describeRendition`, `summarizePublication`, the `renditionId` outcome field and the `MockPublications` mock are removed. Mock history operations are now named `posts.*` and history entries carry `postId`. The HTTP API and its wire fields are unchanged.
- The n8n node (0.3.0) renames its resource `publication` to `post`, the operations `setRenditions` and `retryFailedRenditions` to `setVariants` and `retryFailedVariants`, and the parameters `publicationId` and `renditionsJson` to `postId` and `variantsJson`. Breaking: saved workflows that use the old Publication resource or operations must re-select the Post resource, the operation and the Post ID, and rename `renditionsJson` to `variantsJson` in any expression.
- The composer fits images that are over a destination's limits, such as Bluesky's 2 MB per image, on its own instead of showing a Fit button. The original stays in your library.
- Analytics compares networks in a compact table, one row per measure and one column per network, with the leader in each row emphasized.
- The web app and marketing site run on SvelteKit 3, which closes open security advisories in SvelteKit 2.
- Social Sets show their defaults plainly. "Open new posts with this set" makes a set the default, and the default set carries a Default badge in the picker. Each account in a set has a labelled Default format.
- When a Social Set is active and you pick a different format in a destination's settings, "Make default in" the set saves it as that account's default format.

### Added

- Provider settings can declare nested toggles, settings and choices that are unavailable while other settings conflict, a requirement to choose at least one option, and provider notices. The API, CLI and MCP enforce the same rules as the composer.
- The sidebar Inbox item shows your unread count, with a dot when the sidebar is collapsed, and the Inbox tabs show unread comments and messages.
- Public profiles draw posting activity as a dithered heatmap with month and weekday labels, a hover and keyboard readout, and a legend, in your theme's primary color.

### Fixed

- The composer no longer warns that a change was "Not applied" to destinations you never customized, for example right after applying a Social Set. Images fitted automatically for a destination now follow All's media instead of counting as a separate variant. The notice appears only after you edit text or media on All while a destination keeps its own variant, names what was skipped, and offers "Copy to them too" or "Keep their variants".
- The container image installs OpenSSL 3.5.9-r2, which fixes CVE-2026-124709.
- Menus, popovers, dropdowns and the menu bar now close when you click the editor canvas or timeline, instead of staying open until you click somewhere else.
- A tooltip on a button that opens a menu no longer resets the button mid-click, so the image editor tool buttons open their variants reliably.
- A selected video track header now shows the selection fill instead of an outline that looked like keyboard focus.
- Threads and LinkedIn comments show the commenter's name and picture.
- Portrait camera photos keep their orientation, so Bluesky no longer crops them into a landscape frame and thumbnails are no longer sideways.
- Image uploads refuse TIFF files, which no destination accepts, closing a crash on crafted files.
- When the app cannot load its startup files, it shows "OpenPost could not show this page" with Try again instead of a blank page.
- Analytics metric cards keep their trend chart on the bottom edge, so cards without a change line no longer show the chart floating above an empty strip.

## [8.2.1] - 2026-11-30

### Fixed

- Threads threads that mix media posts with text-only replies validate again when the spoiler toggle is set, and a spoiler is only sent for the posts that carry media.
- A switched-off option left over from an earlier format or attachment no longer blocks a post as an unsupported setting.
- Upgrading a v7 SQLite instance to v8 no longer fails at `social_accounts` when accounts were connected through an OAuth grant. Their empty stored tokens now import as empty values instead of NULL, for both the automatic import and `openpost db import-sqlite`.

### Changed

- Every language now has the newest image editor, video editor, theme, settings and composer text instead of English. Arabic is complete thanks to a community contribution.

## [8.2.0] - 2026-11-30

### Fixed

- Instagram Unified Login (`config_id`) asks Meta for an authorization code with `override_default_response_type=true`, and keeps System-user access tokens as issued instead of trying to upgrade them to long-lived tokens.
- When OpenPost cannot exchange an authorization code, the diagnostic now names the failing Meta request (`step=code_exchange` or `step=long_lived_token_exchange`).
- Composer: account tabs wrapped in a tooltip keep their underline style instead of showing a filled pill.
- Image editor: a text box now grows to fit its longest word when you enlarge the font, and stays centered or right-aligned around the same edge, so alignment and export match the canvas.
- Image editor: Smart layout resizes a framed photo around the same point, so the subject stays in frame when a post becomes a Story or a banner, and cut-out layers stay aligned with their photo.

### Changed

- Analytics: the network comparison shows one bar per network for each measure, with its value, instead of a radar chart where smaller networks collapsed to dots.

### Security

- Listing an Organization's members now requires the Organization Owner or Admin role. Accepting any Workspace invitation, including a client invitation, adds the person to the Organization, which let clients see the email addresses of people in other Workspaces.
- Billing status includes the billing contact email only for people who can manage billing.
- Post review requests and decisions check Workspace access before they lock a post or check whether it can still be edited, so people outside the Workspace no longer learn whether a post was published.

## [8.1.0] - 2026-11-30

### Added

- Image editor: **Cut out subject** in the Layer menu removes the background on a new layer above the photo, in place, so text and shapes can sit between the subject and its background in one step.

### Fixed

- Video editor: syncing clips to beats no longer leaves a gap after a clip whose footage ends just before its beat. The clip now ends on the last beat its footage reaches.
- Composer: the "Image optimized without quality loss" notice no longer stays on an empty composer after a post is scheduled.

### Changed

- Themes and colors are now separate choices. Pick one of five styles (Dithered, Flat, Soft, Sharp, or Editorial), which set type, corners, spacing, and how buttons and cards look, then one of six colors (Orange, Green, Blue, Violet, Rose, or Graphite). Every combination supports light and dark, and the default is Dithered in Orange.
- Settings > Appearance shows the styles as cards with the colors below them. Custom themes sit beside the styles, and admins make the current theme the organization default with Use current theme.
- Workspaces and organizations on Workshop, Moss, Studio, Iris, or Graphite move to Dithered in Orange, Green, Blue, Violet, or Graphite. Upgrades apply schema migration 0071 automatically.

## [8.0.4] - 2026-11-30

### Fixed

- LinkedIn posts from personal profiles now collect impressions, members reached, reactions, comments, reposts, saves and link clicks. Every request named the post in a form LinkedIn rejects, so these posts showed no analytics and only follower counts appeared.
- Analytics syncs that fail with a provider error now record the HTTP status when the provider gives no error code, and the worker logs the failure.

## [8.0.3] - 2026-11-30

### Fixed

- The bundled PostgreSQL starts when `/data` is a host folder that cannot hold Unix sockets, such as a Docker Desktop bind mount on macOS. v8.0.2 placed its socket in `/data/postgres`, so on such folders the container stopped at start-up. The socket now lives in a private temporary folder inside the container.

## [8.0.2] - 2026-11-30

### Changed

- Analytics trend and follower days now follow the Workspace timezone from Workspace settings instead of UTC, including across daylight saving changes. An empty or unknown timezone uses UTC. Workspaces set to UTC see the same days as before.
- Custom analytics date ranges (`from` and `to`) are calendar days in the Workspace timezone, so the first and last day of a range are whole local days.
- The analytics export's daily table and its `from`/`to` dates use the same Workspace days as the dashboard. The export `timezone` still controls publish times and day, week and month grouping.
- The audit log merges its sources in one database query. A page can now hold fewer items than the limit when some events are hidden by projected filters, but paging continues to the end without skipping events.
- Public registration on self-hosted instances now closes once the first account exists unless `OPENPOST_DISABLE_REGISTRATIONS=false` is set. An empty value counts as unset. Accounts that a configured single sign-on provider creates at first sign-in stay allowed unless the variable is explicitly `true`. Hosted is unchanged.
- The sign-up page of a fresh instance offers registration to the first administrator even when registration is closed afterwards.
- `OPENPOST_PUBLIC_URL` defaults to `OPENPOST_APP_URL` without a trailing slash, and `OPENPOST_MEDIA_URL` defaults to `/media` under it.
- The database enforces the links between Organizations, Workspaces, Publications, destinations, Media, Social Accounts, memberships, sessions and credentials, so deleting one removes what it owns. Workspace, Organization and account deletion check for pending jobs in one database query instead of loading every job.
- References that stored an empty value for "none" (a Workspace's Organization, a post's Social Set, Workspace-scoped API tokens, prompts, notifications and CLI sign-ins) now store no value and are enforced by the database. The API still returns an empty string for these fields.
- Reordering, adding or removing thread segments saves in fewer database statements.
- Inbox updates, scheduled posts that are due, editor agent requests and queued background work start within moments of the change instead of waiting for the next once-a-second check, including across several server processes. Each process holds one extra PostgreSQL connection for notifications.
- An idle OpenPost server queries its database far less often: idle queue lanes, open inbox tabs and the inbox collector wait for PostgreSQL notifications and re-check only every 15 to 30 seconds.
- Requests that hit a PostgreSQL serialization failure, deadlock or lock timeout answer `503` with `Retry-After: 5` instead of a generic server error.
- Organization, Workspace, Publication and credential locks no longer write the locked row, which removes a row version and its WAL from every guarded job enqueue and upload.
- Instance backups export every table with PostgreSQL `COPY` and restore into a fresh v8 schema in one transaction. A v7 backup ZIP restores through the SQLite importer. Backup operations now exclude each other across processes.
- The image starts as root only to fix the ownership of `/data`, then runs as the `openpost` user, so `user: 0:0` is no longer needed. Started as another user, for example `user: 1000:1000`, it runs directly. The image no longer ships SQLite or sets `OPENPOST_DATABASE_DRIVER` and `OPENPOST_DATABASE_PATH`.
- Release binaries need `OPENPOST_DATABASE_URL` unless PostgreSQL server programs are on `PATH`.
- OpenPost runs on PostgreSQL only. `OPENPOST_DATABASE_URL` (or `DATABASE_URL`) is required, and `OPENPOST_DATABASE_DRIVER` is removed. `OPENPOST_DATABASE_PATH` now only names a v7 SQLite file to import.
- Existing PostgreSQL databases upgrade in place from any v7 release from v7.0.0 on.
- Back up `/data` before upgrading: starting v7 again does not undo the move to PostgreSQL. See [Upgrade to v8](https://openpo.st/docs/self-hosting/upgrade-to-v8).
- Upgrading a PostgreSQL database that v7 has migrated since early releases now brings its schema to exactly the shape of a new v8 install: column types, defaults, NOT NULL, checks, indexes and triggers are aligned, and the retired v7 Post tables (`posts`, `post_destinations`, `post_variants`, `post_media`, `post_media_deliveries`, `thread_drafts`) and v7's `schema_migrations` are dropped. The upgrade stops, without changing anything, if a legacy Post has no Publication, a `publish_post` job is still pending, or the database has tables, columns, functions or types that OpenPost does not know; the message names them.
- Search in Posts, Inbox comments and messages, the media library, Image Editor designs, Team and instance users ignores accents as well as case, so "creme" finds "Crème". Post, comment, message, alt-text and design-title search matches whole words from their first letters ("launc" finds "launch") and accepts "quoted phrases", `-word` to exclude a word, and `or`. Names, handles, emails, filenames and tag names still match any part of the text. Results keep their existing order.
- Email addresses, usernames, invitation emails and Social Set names are unique regardless of letter case in the database. The upgrade stops with a count if two accounts share an email that differs only in case, or two Social Sets in one workspace share a name that differs only in case. Merge or rename them, then start OpenPost again.
- Every stored timestamp is now `timestamptz`, and JSON documents (job payloads, publication and rendition settings, workflow runs, video projects, analytics metrics and others) are stored as `jsonb`. The upgrade converts existing data in place; empty values become the column's empty JSON value and escaped NUL characters are removed. If a stored value is not valid JSON, the upgrade stops and names the table, column and rows to repair.
- JSON read back through the API in string fields (for example `repost_override_json`) uses PostgreSQL's normalized formatting: keys may be reordered and spacing changes. The values are unchanged.
- Workflow step results and Video Editor documents drop NUL characters before they are stored.
- OpenPost v8 upgrades databases from any v7 release from v7.0.0 on, SQLite and PostgreSQL alike, so installs pinned to an older v7 tag (such as the Umbrel app on v7.39.0) no longer need to start the last v7 release first. On the first start v8 applies the v7 changes the database had not reached, then its own. A database from before v7.0.0 still stops with a message asking you to start v7.45.0 once.

### Added

- Self-hosted instances generate `OPENPOST_JWT_SECRET` and `OPENPOST_ENCRYPTION_KEY` on first start when they are unset or empty, store them in `/data/secrets/instance.json` (mode 0600), and reuse them on later starts. Values set in the environment always win and never overwrite the file. Instance backup ZIPs do not include the file.
- OpenPost records a fingerprint of the encryption key in the database. A self-hosted instance refuses to start instead of generating a new key over existing encrypted data or a pending v7 import, and refuses a generated key that does not match the recorded one.
- Invitees can register with their invitation link while public registration is closed. The register request accepts an optional `invitation_token`.
- The container image runs a bundled PostgreSQL 17 in `/data/postgres` when `OPENPOST_DATABASE_URL` is unset. It listens only on a Unix socket, and OpenPost starts and stops it.
- On first start against an empty PostgreSQL database, OpenPost imports the v7 SQLite file at `OPENPOST_DATABASE_PATH` (default `/data/db/openpost.db`), keeps a `openpost.db.pre-v8-backup` copy, and renames the file to `openpost.db.migrated-to-postgres`. A failed import rolls back and leaves the file untouched. SQLite files from v7.0.0 onward are supported.
- `openpost db import-sqlite --from <file> --to <url> [--dry-run]` runs the same import by hand and prints the row count of every table.

### Fixed

- The server checks its bootstrap secrets at start-up again. Since v5.2.0 only `check-config` validated them, so a self-hosted server could start with an empty JWT secret or encryption key. Hosted now refuses to start without either secret.
- Deleting a Publication now removes its destinations, thread segments, media links and history. Before, those rows stayed behind in the database. The upgrade removes these leftovers from earlier deletions.
- Deleting a Workspace now removes its designs, design templates and Brand Kit. Before, those rows stayed behind, and a Workspace whose designs had saved revisions could not be deleted. The upgrade keeps existing designs; it clears design and page previews that point at media which no longer exists.
- Reposts on PostgreSQL record their provider writes again. Each repost attempt was rejected by a database check, so policy reposts failed.
- The MCP `list_media` tool's `used` and `unused` filters failed on every database without the retired `post_media` table. They now match the Media Library's definition of used media.
- Posts approved by a client can be scheduled and published again. On PostgreSQL every approval was treated as stale.
- External application tokens can reach Workspaces again. Their authorization query failed on PostgreSQL, including on Hosted v7.
- The Organization theme library lists themes again instead of reporting the theme service as unavailable.
- Repeating an identical screenshot template export reuses the existing media instead of reporting a different recipe.
- Analytics syncs back off again when metrics have not changed, so unchanged accounts and posts call providers less often.
- Comments with attachments are no longer marked edited on every sync, and workflow runs of the published definition record the published revision.
- Times returned by the API are in UTC even when the server's local time zone is not UTC.
- `rotate-encryption-key` re-encrypts outgoing webhook signing secrets. They were left on the previous key.

### Security

- Self-hosted instances replace a weak `OPENPOST_ENCRYPTION_KEY` on start-up. A key that is unset, shorter than 32 characters or a published example value (template placeholders such as `change-this-...` and `REPLACE-WITH-...`, and the values from a community Synology guide) protected nothing in v7. When every kind of stored secret decrypts with it, OpenPost generates a new key, stores it in `/data/secrets/instance.json`, re-encrypts all stored secrets in one transaction and records the new key. Otherwise it refuses to start and changes nothing. Before a v7 SQLite import, OpenPost checks that the key it will use decrypts the secrets in the SQLite file; without such a key it refuses before importing and leaves the SQLite file in place.
- Self-hosted instances replace a weak `OPENPOST_JWT_SECRET` the same way and sign out every session once. v7 instances started without the secret signed sessions with an empty key, so anyone could forge one.
- After a replacement the generated value wins over the weak environment value, which is ignored with a warning on every start until it is removed.
- The sign-in service refuses to sign or accept tokens with an empty secret.
- Hosted refuses to start with a weak JWT secret or encryption key, not only a missing one. `OPENPOST_PROXY_AUTH_SECRET`, `OPENPOST_MEDIA_SIGNING_KEY` and `OPENPOST_ENCRYPTION_PREVIOUS_KEYS` reject published example values as well as short ones.

## [7.45.0] - 2026-11-30

### Changed

- Workshop is the default theme again, now with the dither texture on every action (including secondary buttons), on charts, progress, and empty states, plus roomier spacing.
- Built-in themes are now five palettes on one shared design: Workshop, Moss, Studio, Iris, and Graphite. Every one supports light and dark.
- Settings > Appearance shows all themes in one compact grid. Choosing a theme applies it right away, and custom themes and organization defaults sit below.
- Settings pages are tidier: Brand uses one button style per action and gives page backgrounds their own section, Members hides search and filters until a workspace has enough people to need them, and Preferences has its own icon.

### Removed

- Retired Calm, Dither, Dither Moss, Notebook, Playroom, Cloud Garden, Study Hall, Corkboard, Midnight, and the look-alike brand themes. Workspaces that used Dither Moss move to Moss, and the others follow their organization default, which becomes Workshop if it was a retired theme.

## [7.44.0] - 2026-11-30

### Added

- Composer: Preferences can show destination tabs as account pictures only, with each account name and network in the tab tooltip.

### Fixed

- Composer: destination tabs show each account name beside its avatar again, and the media picker tabs keep their full labels.
- Composer: the account picker no longer scrolls sideways.
- External applications: workspace access checks for external application tokens work on PostgreSQL again; a reserved word in the query made every check fail on Hosted.

## [7.43.3] - 2026-11-30

### Security

- Self-hosting: OpenPost refuses to start when `OPENPOST_JWT_SECRET` is unset, shorter than 32 characters, or a published example value such as a template placeholder. Before, only `check-config` checked it, so an instance started without a real secret signed sessions with a value anyone could use to sign in as any user. Generate one with `openssl rand -base64 32`, set it, and restart; everyone signs in again once. A weak `OPENPOST_ENCRYPTION_KEY` is reported in the log; OpenPost v8 replaces it and re-encrypts stored tokens on upgrade.

## [7.43.2] - 2026-11-29

### Added

- Arabic is now an interface language. Choosing العربية switches the app to a right-to-left layout with mirrored navigation, dialogs, sheets, menus and directional icons, and formats dates and numbers in Arabic with Western digits. The Video Editor, Image Editor, Quick Cut, Recorder and the workflow canvas keep their left-to-right timelines and canvases.
- Bluesky posts and thread segments can now include an animated GIF. OpenPost converts it to a silent MP4 and publishes it as a video embed with GIF presentation, so it loops like a GIF on Bluesky. A GIF must be the only attachment; OpenPost rejects a GIF mixed with images or video before uploading anything to Bluesky.
- Self-hosted instances can let OpenPost reach services on their own private network, such as a Mastodon, Pixelfed or PeerTube server on the same host or behind a VPN. List only those networks in `OPENPOST_ALLOWED_PRIVATE_CIDRS`, for example `10.7.7.0/24`. Every other private and local address stays blocked, an invalid CIDR stops startup, and Hosted rejects the setting.
- Failed workflow runs can be retried from the failed step, keeping the results of steps that already finished, or run again with the saved workflow. Each retry is a new run, so the failed run keeps its history.
- "Test this step" on Build draft with AI writes the posts from test data and shows a preview for each account without creating a draft.
- Automations flags steps that cannot run yet, such as AI steps on a server without AI or accounts that are no longer connected, and asks before publishing or running such a workflow.
- Workflow lists show when the last live run failed, and the Runs list shows the failed step and reason with a filter for failed runs and runs waiting for review.
- Bluesky image posts and thread segments now support up to 10 JPEG, PNG, or WebP images. Posts with 1–4 images retain the existing image embed; posts with 5–10 images use the Bluesky gallery embed with ordered alt text and aspect ratios.
- Support up to 20 items in Instagram carousels across validation, publishing, and docs.
- Add per-token minute and hour operation rate limits for MCP tool calls.
- Show a live character counter on inline media alt-text editors based on active destination limits.
- Image Editor canvas right-click menu with cut, copy, paste, duplicate, group, arrange, align, hide, lock, fill page, remove background and delete. The Layers list uses the same menu, and the Layer menu gains Bring to front ⇧⌘], Bring forward ⌘], Send backward ⌘[, Send to back ⇧⌘[, Hide ⇧⌘H and Lock ⇧⌘L.
- An align and distribute row sits at the top of Properties for any selection. One layer aligns to the page; several align to each other.
- Fill page makes a selected image cover the whole page. The first large photo added to an empty page fills it, small images such as logos arrive at a quarter of the page width, and new images use Cover so resizing never distorts them.
- The color picker shows the colors already used in the design and the workspace brand colors. New shapes start in the first brand color.
- Apply brand in the Image Editor recolors and re-fonts every page of a design from the workspace brand kit in one step that Undo reverses, mapping template backgrounds, accents and text to brand colors and headline and body text to brand text styles.
- Brand kits keep logos. The Image Editor Add panel has a Brand section to apply the brand, place a logo or add text in a brand text style, and links to Settings > Brand.
- Page background has Apply to all pages.
- File > Resize into copies creates one new design per chosen social format, laid out with Fit or Fill, and leaves the original unchanged.
- Image Editor: export a design as a multi-page PDF for LinkedIn carousels and printing. Page size follows the design, not the export scale.
- Image Editor: export at 2x, export only the selected pages, or send the export straight to a new post.
- Image Editor: Apply brand offers light, dark and bold palette variations, and Resize can add a resized copy as a new page.
- Image Editor resize now offers format presets, a live preview and Resize and copy, which keeps the original and adds the new size as a page.
- Smart layout keeps logos and text at their nearest edge and refills full-page photos and shapes, so a 4:5 post becomes a story without white bands or cropping.
- Inbox search now finds comments, mentions and reviews by their text and by the author's name or handle, on every tab. "Mark all matching read" respects the search.
- Inbox triage keys: J and K move between comments, R opens a reply, E archives, and Cmd+Enter or Ctrl+Enter sends a reply.
- Press ⌘K (Ctrl+K on Windows and Linux) anywhere in the app to jump to any page or settings tab, create a post, video, image or automation, switch workspace, or run the open editor's commands.
- Media Library cards, planner drafts and Posts list rows have a visible "…" button that opens the same actions as right-click, so touch and keyboard users can reach Rename, Duplicate and the rest.
- Developer API tokens can be created without an expiry. Choose **Never** in **Settings → Personal → Developer**, or send `never_expires: true` to `POST /api/v1/api-tokens`. These tokens work until they are revoked, and `openpost auth token list` shows them as `never`. The default stays 90 days, dated tokens still last at most one year, and an organization's token lifetime policy still applies.
- Video Editor commands for agents and menus: project canvas and rename, sequence creation and duplication, In and Out, markers, Workspace Media import, color, looks and LUTs, EQ presets, ducking, noise reduction, crop, motion presets and template fields.
- AI agents can run every Video Editor command through MCP `video_edit`, including the Speech panel's transcript cleanup and captions, up to 50 per batch with references to earlier results.
- Agents can create and open video projects in the connected tab, so one browser tab processes many videos one after another.
- New `item_inspect` and `transcript_inspect` tools read an item's inspector sections and the timeline transcript with word timings. `editor_reference` is searchable and paged, and lists the editor's commands with their argument schemas.
- Quick trim with one file opens a focused mode: the source monitor to mark In and Out, a Keep ranges / Remove ranges list in source time, the timeline as the result, and Export in the header. Ranges snap to clean cuts, so three kept ranges export instantly without re-encoding. "Full editor" leaves the mode, and agents can keep or remove ranges with `quickTrim.keepRange` and `quickTrim.removeRange`.
- The Video Editor export dialog leads with the export path: Instant export, Instant video or Full render, with up to three reasons and a one-click fix for each (snap cuts to keyframes, close a gap, use the source size or codec, use an SRT file, or show the item on the timeline).
- Export presets name the outcome (Same as source, Best quality, Recommended, Small file, Vertical), with a range card, a file name and a checklist of what is ready.
- Exports queue and close the dialog. A pill in the header shows progress, and one popover holds the queue and previous exports with Download, Open, Use in a post, Retry and Cancel.
- Quick trim: choose one or more recordings and they open back to back in the Video Editor with Snap cuts to keyframes on, ready to export without re-encoding.
- Extract In/Out (`'`), disabled clips (Shift+E), cut-list import and export (CSV, TSV, chapters, SRT), frame capture as PNG, JPEG or clipboard from the preview, and Find clips… on media items.
- Files with several audio tracks list them in the media info, and the clip inspector's Source track chooses which one a clip plays in exports, waveforms and transcripts.
- Agents can plan a video export with `export_preflight`, which returns the export path, typed blockers and fixes, and pass format, codec, quality, size, range and caption options to `export_start`.
- Video Editor: Enhance voice on speech clips. One switch plus Strength applies a voice EQ, gentle compression, noise reduction and loudness normalization to -14 LUFS with a -1 dBTP true-peak limiter, the same in preview and export. The detailed EQ, effects and noise reduction sections show what it set.
- Video Editor: the EQ opens in a wide, movable and resizable window with the response curve on top and one card per band; clip, track and master EQ all use it.
- Video Editor: the clip inspector header has the clip's type, an editable name, an enable switch, and Copy attributes, Paste attributes, Reset all, Save as style and Delete.
- Video Editor: with nothing selected, the inspector shows the project's format, frame rate and length, with "Change format…".
- When a clip placed in the Video Editor points the other way from the frame (16:9 footage in a vertical project, or the reverse), the editor offers to fill the frame once per project.
- The Video Editor's **Speech** panel replaces Captions: transcribe one clip or the whole timeline, edit by text, clean up and caption in one place. Click a word to seek, select words to delete (with the cut's length), correct, add as text or copy, and type over a selection to correct it. Deleted words stay in the script struck through and put the cut back when clicked.
- Cleanup chips count fillers, pauses and repeated takes and highlight them in the script. Each removes in one undoable step with "Removed 7.4 s · Undo"; pauses shorten to 0.3 s. **Review** groups every suggestion with one sensitivity slider and a preview per row.
- A **Captions** switch builds caption layers from the transcript, with style presets, words per line, lines and karaoke. Vertical videos start with a style clear of the TikTok, Reels and Shorts buttons, and a **Safe area** overlay shows those zones in the preview.
- Agents can run `speech.transcribe`, `speech.removeWords`, `speech.correctWords`, `speech.removeFillers`, `speech.shortenPauses`, `speech.removeRepeats`, `speech.suggestCleanup`, `speech.cleanup`, `captions.enable`, `captions.style` and `captions.export`, the same commands the panel uses.

### Fixed

- Connecting Instagram or a Facebook Page no longer fails with "OpenPost could not list the available accounts" when a selected Business Portfolio has client Pages that were not granted to OpenPost, as happens for agencies. OpenPost now skips Business Portfolio requests that Meta refuses and offers the Pages it could load; it only fails when no Page is available.
- TikTok videos sent to the TikTok inbox with the Upload posting method no longer fail after the upload succeeds, and retries no longer send duplicate videos to the inbox. OpenPost keeps the upload's publish ID and waits for TikTok to finish processing it. TikTok photo posts with the Upload posting method now publish instead of failing with "tiktok file upload supports video attachments only".
- Instagram carousel posts no longer stay pending for up to 24 hours after Meta times out downloading one of their items. OpenPost retries the unfinished step.
- When Meta rate-limits an account, OpenPost waits at least 15 minutes, or Meta's own estimate of up to an hour, before checking a pending Instagram post again. It used to check every 10 seconds, which kept the account rate-limited. Pending posts are also checked less often the longer they stay pending.
- Ideas **Generate options** no longer fails on OpenAI-compatible AI gateways backed by Anthropic or Gemini that reject the strict response schema as too large or too branching. OpenPost now shortens the schema for custom endpoints and retries a rejected schema once as plain JSON, still validating every result. Failed builds also log the provider's rejection reason for operators.
- Media library: previews of media in the trash load instead of returning an error.
- Calendar: opening the filters moves focus into the popover for single-workspace users too.
- Media limits guide: videos can be up to 16 GiB; images and other files stay at 50 MB.
- Settings: deleting a workspace with a mistyped password says the password didn't match, instead of suggesting you lack access.
- Long file names, post titles and account names stay on one line instead of wrapping mid-word, and show the full name on hover when they are cut off.
- The node settings dialog fits the screen on phones and in right-to-left languages.
- Insert buttons between workflow steps no longer sit under the connecting line.
- Retry transient HTTP 429 and 5xx errors per chunk during TikTok video uploads without restarting the upload.
- Reject Meta's sentinel `"0"` container ID on Instagram publishes and separate standalone Instagram Login grants from Facebook Login grants.
- Fence Pinterest creation timeout error code `21` as an ambiguous write so OpenPost never auto-replays `POST /v5/pins`, and retry explicit HTTP 400 code `1` refusals.
- Wait for YouTube Shorts video processing to complete before applying custom thumbnails, and revoke YouTube OAuth grants at Google on disconnect.
- Retry transient HTTP 404 responses on LinkedIn first comments and classify HTTP 422 duplicate-URN rejections clearly.
- Classify Threads invalid link attachment (`4279047`) and Facebook `robots.txt` media-crawler blocks (`FileUrlProcessingError`) with actionable diagnostics, and fail closed when Meta long-lived token exchange fails.
- Notify account connectors and workspace administrators once per break when background token refreshes fail permanently.
- Enforce Google Business Event and Offer settings during pre-publish validation, normalize Discord bot-token 401 errors across read/reconcile paths, route default `slog` logging through secret/JWT redaction, block NAT64/SIIT SSRF prefixes, and surface blocking capability errors in the composer validation summary.
- The Coolify, Dokploy, Portainer and Dockge Compose files now pass `OPENPOST_TRUSTED_PROXY_CIDRS` through, so an instance behind a container proxy can trust it without editing the file. Set the variable to the proxy's address; without it, browser writes behind an HTTPS proxy are rejected with `cross-site session request rejected`.
- Composer and post page errors show translated reasons inline instead of raw server text, and error toasts no longer cover the header actions.
- Copy fixes: "Publish now", "Custom selection", "1 account" and "Attempt 1".
- Disabled options in editor segmented controls and disabled toggle rows in menus now explain why on hover and to screen readers.
- The timeline and keyframe zoom sliders name themselves in a styled tooltip instead of a browser tooltip.
- External applications lose access to a workspace's posts as soon as their workspace grant is revoked. Publication commands previously still accepted their per-account grants. Account listings for a revoked grant now come back empty instead of failing with a server error.
- Image Editor page thumbnails show a plain placeholder instead of a transparency checkerboard while the page preview renders.
- The pointer position readout no longer sits under the zoom control.
- The Color workspace tabs no longer clip or wrap, and Layers keeps four rows in Color mode.
- The dark-mode pasteboard is dark gray instead of black.
- Edit menus list Cut before Copy.
- Clicking the canvas takes focus back from header buttons, so Space pans instead of reopening a menu.
- Image Editor: an image added from the Add panel to a workspace design now saves, instead of leaving the design showing "Save failed".
- Color pickers accept hex values typed or pasted without `#` and `rgb()` values, and mark an unreadable value instead of silently reverting it. New brand colors start with distinct hues instead of the same orange.
- Exporting to Media now confirms with a toast that opens Media or starts a new post with the exported pages in order.
- The Image Editor export dialog names the outcome (page count, files, dimensions and a readable file size), previews every page, hides Quality for PNG and GIF, explains why GIF is unavailable, keeps its footer visible while the body scrolls, and shows the resume note only after an export stops. Animated designs open on GIF, and export can start while the preview is still rendering.
- Selected radio buttons show a visible dot in the calm theme.
- Settings > Brand has a Brand kit heading, confirms saves with a toast, aligns color rows and uses upload buttons instead of raw file inputs.
- Returning to a post from the Image Editor no longer raises "This draft changed elsewhere" when the editor was opened right after typing.
- The editor Assistant says why it is unavailable (plan, server setup, edit access or connection) and offers View plans or Retry. AI images explain the missing setup without naming a provider and no longer cover the zoom controls.
- The Image Editor Color tabs read Adjust, Curves, Wheels and Scopes without clipping, the wheels are labeled Shadows, Midtones, Highlights and Overall, and adjustment labels such as Temperature fit.
- Image Editor design cards look the same for workspace and browser-only designs and show page count and last edit date, load behind skeleton cards and fit two per row on phones. Starting a design from a post lists your existing designs so one can be attached, and the media picker action reads Design an image.
- In Arabic, sliders outside editor canvases fill from the right, and percentages such as background opacity and export quality use the locale's percent format.
- Image Editor: Apply brand keeps each page's own palette match instead of forcing the active page's palette onto every page.
- Image Editor: a resumed export reuses only pages uploaded at the same scale, and GIF exports always render at 1x.
- Image Editor: Unlock from the canvas menu names the locked layer that is actually under the pointer.
- Image Editor: screen readers announce layer type and state without stray commas.
- Image Editor: clicking a transparent part of the selected image keeps it selected instead of grabbing the layer underneath, and shift-click on the canvas adds or removes layers from the selection.
- Image Editor: the layer list shows lock and visibility controls on hover and keeps a locked or hidden layer's icon visible, with a distinct open lock for unlocked layers.
- Image Editor: Open an image in a workspace creates one design instead of an extra local-only copy.
- Media: uploading a file that already exists no longer leaves a broken tile in the library, and any file that fails processing shows a failure state on its tile.
- Image Editor: a failed export explains the problem in plain words instead of showing raw server text.
- Image Editor: Apply brand keeps text that already uses a brand color and never leaves text too faint to read on the new background.
- Image Editor: Escape clears a pixel selection, and a pencil stroke drawn outside the selection says why nothing appeared.
- Image Editor: canvas coordinates show only while drawing or selecting.
- Image Editor: Back returns to Your designs, or to Media when the design was opened there.
- Image Editor: the assistant button no longer shows a connected dot while the assistant is unavailable.
- Media: the upload drop zone no longer offers several files when only one is allowed.
- Image Editor: a selection that mixes layer types shows only shared properties.
- Image Editor: page thumbnails keep their last image while they refresh, and show a loading placeholder instead of an empty page the first time.
- Image Editor: failed requests explain the problem in plain words instead of showing raw server text.
- Image Editor: new text wraps inside its box instead of running past the page edge when the font had not loaded yet.
- Image Editor: **Flatten page** and **Merge down** no longer fail intermittently with "The design changed. Nothing was replaced. Try again." shortly after a design autosaves or attaches its cover preview.
- The Image Editor start screen now shows "No designs yet" with a shortcut to the format list instead of a bare heading, says "Trash is empty" when Trash has nothing in it, and has a single "Custom size" disclosure that matches the rest of the app.
- Image Editor design cards show their size and when they were last edited instead of an "Online" label, and designs without a saved preview show a page shape in the right proportions.
- The note that local designs stay in this browser now appears only when Local storage is selected.
- Self-hosting: upgrading no longer fails at migration 183 on servers with a large jobs table. The migration no longer rewrites every job row, and migrations may run longer than the 10-second database read limit that app requests keep.
- Scheduled posts publish on time while other background work runs: publishing has its own worker lane instead of waiting behind AI builds, image generation, media probes and sweeps.
- Every background job now runs with a deadline. A job that hangs past it stops renewing its lease, so crash recovery retries it and its lane moves on to the next job.
- A job that loses its lease to another worker stops at once instead of running twice.
- Retrying one destination of a post no longer changes the retry time shown for the post's other destinations, and an interrupted attempt can no longer overwrite the retry time of a newer one.
- The MCP `search_docs` tool now points assistants at the current docs pages instead of redirected ones, and finds the Video Editor, Image Editor, Automations, the CLI and MCP tool references, single sign-on and self-hosted backups.
- Media tiles show keyboard focus, name their favorite buttons after the item, and open their actions from a visible menu or Shift+F10.
- File sizes, dates and tags read in the right order in Arabic, and alt text follows its own writing direction.
- Disabled menu items show why they are disabled under their label, and keyboard and screen-reader users can reach that reason.
- Typing a letter in an open menu jumps to the matching item again.
- Closing an Image Editor menu with Esc returns focus to the menu you opened, not to File.
- Publishing no longer falls back to sending a thread's flattened first post when its segments cannot be loaded. The job fails with the database error instead, and media, history and delivery reads report real database errors rather than empty results.
- On phones, Add media, Upload media and the profile picture dialog now fill the screen instead of opening half off the edge. Every dialog keeps one placement rule in both reading directions.
- On phones, the workspace scrolls the whole page, so pull to refresh, tap to top and collapsing browser bars work. An open conversation in the Messages inbox fills the screen with its reply box in view.
- On phones, notifications appear above the bottom navigation instead of covering it, and dismiss with a swipe instead of a close button.
- On phones, the Inbox search, read filter and filter button share one row.
- The Video Editor start page and other pages with an import button no longer scroll sideways on phones and tablets.
- On phones, Posts list rows show when each post goes out and the accounts it goes to under its text.
- On tablets in portrait, the calendar stacks the day's posts under the month instead of squeezing them into a narrow column.
- In right-to-left languages, back, next and expand arrows in the calendar, Studio, composer, voice profiles, image and Video Editors point the right way again.
- The n8n node's binary media upload no longer fails with "Invalid URL" on instances using local media storage. The node now sends the upload to the OpenPost origin with its API token.
- Server faults never show their internal cause (such as "sql: database is locked"). A busy database answers 503 with a retry hint, and sign-in limits say how long to wait.
- Accepting a workspace invitation twice, for example after a page reload, no longer reports that the invitation cannot be accepted.
- When a session ends mid-edit, the page and its unsaved text stay put. Signing in again from the dialog resumes the pending save, and the composer keeps unconfirmed text on the device until the server saves it.
- Saves that failed while offline retry when the connection returns.
- Sign-in and sign-up errors are translated and say how long to wait after too many attempts.
- Invitation links name the workspace and who invited you, prefill your email, and join without asking you to create a workspace first. Joining ends on "You joined <workspace>".
- The first-run composer connects an account in place and keeps the draft, and a disabled Queue next slot says why next to the button.
- A failed account connection shows its error once, in the dialog where it happened.
- Workspace editors see General and Posting schedule settings read-only, with a note that only admins can change them, instead of a form that fails on save.
- New workspaces default to the browser's timezone, shown and editable on the onboarding card.
- Sign-in copy uses sentence case and one verb pair (Sign in, Sign out). The password field has no fake placeholder, and the register checklist drops the maximum-length rule (still checked on submit).
- The work account block on sign-in shows only when an organization has single sign-on set up. Without email delivery, the forgot-password page tells you to ask your server admin instead of showing a form that cannot send.
- Error pages no longer show raw HTTP codes, and the media library says "No media yet" when it is empty.
- A new workspace can queue its first post before anyone sets up a posting schedule: Queue next slot uses the suggested daily times until a schedule exists.
- Checkout on a server without billing tells admins "Billing isn't configured on this server" with no retry, and sends everyone else back to the app.
- Primary navigation items are links, so they open in a new tab and are announced as links. /posts, /ideas and /compose open the pages they name.
- Onboarding, invitation and checkout pages use the app's default theme (font and accent) instead of switching themes before a workspace exists, and registering from an invitation joins that workspace instead of asking to create one.
- The self-hosted home page for signed-out visitors is the sign-in card with the logo, product name and both ways in, filling the screen.
- Video Editor: dragging a clip onto another track drops it on the track under the pointer instead of snapping back to its own track.
- Video Editor: the source monitor takes keyboard focus the first time it opens on narrow windows, the arrow keys move its scrubber and In/Out handles, and Home and End jump to the ends.
- Video Editor: each effect's menu button is announced as "More actions for" the effect, separate from its collapse toggle.
- Templates: the Designs, Screenshots and Meme tabs switch their content again.
- Menus: the reason a menu item is unavailable is read as its description instead of being added to its name.
- Generating a suggested schedule no longer duplicates existing times, and only workspace admins can do it.
- Public profiles are fully translated, format dates and counts in the reader's language, open the activity strip on the newest dates in Arabic, and show initials when an avatar fails to load.
- Hardened post publishing, retries, and background workers against lost-lease overwrites, stalled queues, and concurrent database lock deadlocks: workers now cancel in-flight work on lease loss, preserve confirmed post IDs when a slow upload finishes near stale recovery, clear stale retry indicators once retries exhaust, isolate malformed stale jobs, and validate every unpublished thread part before the first write.
- Fixed Pixelfed text-card publishing ownership checks, cross-part caption isolation in threads, Telegram and Discord bot replies, YouTube/TikTok reply policy checks, deleting partially published failed posts, preserving other variants' scheduled or pending jobs during **Retry failed**, and transient token-refresh errors falsely triggering reconnect alerts.
- Scheduling or publishing from the TypeScript SDK no longer fails with `503 Service Unavailable`. The database now accepts the SDK origin on publication authorization receipts. Upgrades apply migration 184 automatically.
- Text cards and screenshot templates no longer leave wide gaps after emoji and CJK characters, and text cards show emoji in color.
- Screenshot templates made on mobile now match the web, including right-to-left text.
- Opening Settings > Ownership directly keeps the current workspace in the sidebar.
- Leaving a page with unsaved changes now asks in the app's own dialog, including when switching between settings pages.
- Agent transcript reads and transcription status work in cloud projects.
- Video exports started by an MCP assistant or the built-in Assistant now reach Workspace Media, and the assistant receives the media ID to attach the video to a Post. Pass `destination: "project"` to `export_start` to keep an export in the project only. Results also report whether the export copied the source without re-encoding (`render_path`) and any warnings.
- Agent `text.set` edits on styled multi-line text, such as the Lower Third preset, now change the rendered copy and keep each line's style. Library text slot fills keep per-line styling too.
- Agent `text.style` and `item.transform` edits on animated properties now add a key at the requested frame instead of a static value the animation hides.
- Typing in one line of multi-line text in the Video Editor inspector no longer rebuilds the field after each change.
- Video Editor: Detect beats, Cut on beats and Sync clips to beats find the beats of music with soft or sustained kicks instead of reporting none.
- The editor no longer says an agent is connected when none is.
- Proxy progress is reported once, in the status chip, instead of in the preview and the media panel.
- Panel separators and canvas size fields have accurate names, the canvas tools take two tab stops instead of thirteen, and tabbing through the timeline no longer jumps it to the end.
- Video Editor shortcuts keep working after you click a button, slider, tab or the ruler. A focused control keeps only its own keys (Enter and Space when you reached it with the keyboard, arrows on sliders and tabs), and open menus and dialogs keep theirs. Shift+Arrow on a focused trim edge now trims ten frames instead of moving the clip on the canvas.
- Opening a Video Editor dialog closes any other one, so a late-loading dialog never appears under the Export dialog. The shortcut and settings dialogs load ahead of time.
- The Video Editor status chip always shows the save state first (Unsaved changes, Saving…, Saved) with background work beside it, names the first task instead of "2 background tasks", and no longer shows "0%" before a task reports progress. Its popover shows when the project was last saved and links to version history. Closing or reloading the tab warns while changes are not stored, and hiding the page saves at once.
- The Video Editor clip menu is shorter and fits the screen: everyday edits sit at the top, Audio, Captions, Color, Enhance and Arrange open as submenus, the deletes come last, and a multi-selection leads with Nest selection, Repeat selection and Link. Unavailable Enhance actions say why. "Dissolve compound clip" is now "Unnest sequence", and "Clear" is "Clear keyframes".
- Right-clicking a track header opens the same menu as its "…" button. Track actions (height, grouping, closing gaps, deleting empty tracks) live only there, and Timeline options keeps timeline-wide settings.
- New tracks get numbered names instead of a template's name, and default track names stay hidden in every language.
- The Video Editor preview options menu no longer repeats the transport bar. It holds Safe area and Theater mode as checkboxes, mark in and out, and frame capture, and lists the step and stop buttons only when the bar is too narrow to show them. Voiceover settings stay on the microphone button, and the zoom menu shows a chevron and a check on the current zoom.
- "+" on a Video Editor media card places the clip at the playhead on the targeted track in one click; from the keyboard it still starts placement mode. A format tile on the Video Editor start page creates the project at once instead of asking for the format again.
- Video Editor media panel copy: the Sequences heading is sentence case at the editor text size, sequences show their length as 0:03 instead of "90f", media details say "MP4 video" instead of "video/mp4", the search reads "Search media", the start page's Custom tile drops its repeated subtitle, and Find clips no longer mentions an engine picker that is not there.
- Video Editor export is honest about its path. "Same as source" no longer says it copies without re-encoding when the banner says the export renders, and the banner offers fixes such as Snap cuts to keyframes only when applying them makes the export instant. The time estimate is rounded to whole seconds and learns from finished exports on this device. Checks collapse to one "Ready to export" line when nothing needs attention, and a new check warns when music plays past the last frame of picture, with a one-click "End audio at 0:35" (also in the clip menu as Trim audio to picture end). Failed exports say what went wrong in plain words, with Retry, instead of "Failed to fetch".
- Switching a Video Editor project to another shape, such as 9:16, offers one inline choice for every photo and video: Fill frame or Keep whole video, with Undo. A multi-selection gets the same two actions in its clip menu, and agents get them as `clips.reframe`.
- The exports panel no longer shows unreadable dark-theme text in the light theme, and finished exports no longer show raw storage paths.
- Clearing the export queue no longer cancels the render in progress.
- A video export no longer disappears from the queue, without a finished notice, when the project changes while it runs.
- LottieFiles animations without a GIF preview no longer show blank tiles.
- Effect and transition thumbnails in the rail now load.
- Scene search keeps its toolbar on one row and says "1 scene" instead of "1 scene(s)".
- Files that cannot be imported say so on their card instead of showing an empty info table.
- Video Editor: the blend mode list no longer reads "Normal: Normal"; modes are grouped under headings and the list keeps the common ones.
- Video Editor: paired X/Y and W/H fields fit five-digit values at narrow inspector widths.
- Quick Cut no longer writes files that turn grey after the first cut: cuts that start between keyframes are re-encoded instead of spliced.
- Quick Cut keeps AAC audio in MP4 files when it re-encodes exact cuts, instead of switching to Opus.
- MP3 export is no longer offered as ready when this browser cannot encode MP3.
- A freshly applied slide or pop animation shows its curve (for example Snappy spring) instead of "Mixed".
- The keyframe editor offers Split only when the panel is tall enough for both views, and the graph ruler counts in round frame steps.
- Dragging an audio effect slider in the Video Editor creates one undo step and saves the change, instead of one undo step per mouse movement.
- The keyframe segment easing menu opens fully instead of being cut off inside the timeline.
- A Workspace video that cannot be added to a new Video Editor project shows the problem in the Media panel instead of pushing the editor down.
- Video Editor: the Cold and Warm effect presets now shift white balance instead of rotating hues, so skin and orange trams keep their color.
- Video Editor: nesting silent footage no longer adds an empty audio clip, and selecting a linked picture and audio pair shows the picture settings, including template fields, with the audio settings beside them.
- Video Editor: the inspector opens at 340 to 400px, so field labels and segmented choices no longer truncate. Drag its edge to resize it.
- Video Editor: the Color page opens on the clip under the playhead, shows the curves beside the wheels on wide screens, offers a way forward when no clip is selected, and uses calm sentence-case labels in the window controls.
- Video Editor: a transition after a clip used to its last frame now fits into the neighboring still or clip with spare footage, and when neither clip has spare footage the editor says so instead of claiming no clip touches it.
- Video Editor: after marking In, clicks on the source scrubber seek again. The marked range moves from a thin bar below the scrubber.
- Video Editor: editing a multi-line title on the canvas keeps its layout. Each line edits on its own, select-all stays in one line, and the edit is one undo step.
- Video Editor: Export offers "Make it instant", "Move cuts" and other fixes only when applying them really makes the export instant. Moving cuts never brings back source that a transcript edit or a ripple delete removed.
- Video Editor: the keyboard placement status no longer stays over the Export dialog or other dialogs. It names the track and time as you move, and the arrow keys stop at the outermost track.
- Video Editor: music generation asks before a large model download and names its size. Downloads, transcription and voice show plain progress with bytes or elapsed time instead of sitting at 0%, with no engine names.
- Video Editor: toasts sit in the timeline's lower corner, one at a time, so they no longer cover the playback controls.
- Video Editor: click the transport timecode to type a time such as `45`, `1:30`, `00:01:02:15` or `+2s` and jump there.
- Video Editor: in the transcript, a clicked word is removed with Backspace or Delete, and the script is one tab stop that arrow keys move through.
- Video Editor: an export for a post keeps "Open composer" on screen until you use or dismiss it. Export presets explain themselves in tooltips, and the sequence size option no longer truncates.
- Video Editor: trimming the end of an overlay clip no longer cuts the clips on the main track.
- Video Editor: Find clips drops its results and asks you to search again when the transcript or audio track changes, instead of offering clips cut from the old words.
- Video Editor exports no longer fail with "A timeline clip ended before its planned audio duration" after a cut that keeps the end of a recording whose audio stops slightly before its video. The missing tail now plays as silence.
- Pause cleanup only proposes stretches where the audio is quiet. A gap in the transcript that contains speech is no longer offered as a silent section, and the "Transcript gaps" mode is gone. The transcript view marks such gaps as untranscribed speech.
- Transcription reports when detected speech has no text ("18 s of speech has no text") instead of showing success.
- Transcript words and captions no longer carry Whisper's leading spaces, so corrections and exported captions have single spaces.
- SRT and WebVTT files can be imported from Import media or the transcript panel. They line up with the selected clip, or start at the beginning of the sequence.
- Embedded subtitles from a file that is not on the timeline are added at the playhead instead of failing.
- Video Editor: Repeats still finds a repeated start after filler or pause cuts split the take.
- Video Editor: a word deleted in the Speech script always stays visible struck through, with Restore, even when the cut clipped its edge.
- Video Editor: caption and title previews load their font before drawing, so a reopened project shows the same captions as the export.
- Video Editor: "Lines: 2" captions break lines to fit the caption box, so the export never shows a third line.
- Video Editor: Generate (AI voice and music) moved to its own tab under Media, and Editor settings has a Models page listing downloaded models, linked from every model picker.
- Video Editor: when the Assistant is unavailable it says why, offers the next step (plans, configuration or retry) and hides the prompt box.
- Video Editor: lazily loaded panels show a skeleton while loading and a retry when loading fails; transcription shows "Finishing the transcript" instead of sitting at 100%.
- Video Editor: each line of a two-line text template (Lower Third, Speaker) can be a template field, from a Template field switch in the Text section or the layer menu, which now says why a layer has no fields. Agents get `template.addField` and `template.removeField`.
- Video Editor: each applied motion preset has Easing and Length controls in the Animate tab, so an Overshoot slide-in takes two clicks. Agents get `motion.retimePreset`.
- Video Editor: the motion presets panel uses the editor type scale, shows each preset as a glyph that plays on hover or focus, and adds a preset as a separate layer with Alt-click instead of a second button per tile.
- Video Editor: Fit in the keyframe sheet frames the keys, short animations open framed, and the sheet shows only animated properties when the clip has keys.
- Video Editor: the Color page clip row shows one graded thumbnail per clip with its number and start time, and Shift or Cmd-click selects several clips so a look or pasted grade reaches all of them.
- Video Editor: Looks preview the frame under the playhead, a look sets Primaries Temperature and Tint instead of adding a second hidden Temperature control, empty scopes say why, and color controls keep a readable width with sentence-case labels.
- Video Editor: the timeline ruler shows frames when zoomed in past one label per second, text clips keep Frame among the visible sections, Appearance summarises the clip opacity instead of the animated value, caption files are named after the project, the cleanup button names what it removes, and Safe area sits above the caption styles.
- Video Editor: Repeats finds a repeated sentence even when transcribed word timings overlap by a few hundredths of a second.
- Vertical and 4:5 projects show 9:16 and 4:5 instead of raw pixel sizes.
- Video Editor: fade handles, the linked-sync offset badge, level meters, scope overlays, on-canvas guides and the source waveform follow the light and dark editor themes.
- Video Editor: Left and Right step the playhead one frame (Shift: ten) after selecting a clip instead of moving the clip. Press Enter on a focused clip to move it with the arrow keys.
- Video Editor: combined clips draw the waveform in a band below the filmstrip instead of over it.

### Security

- Update gorilla/websocket, used by the Discord integration, to fix GO-2026-6278, a weak random number generator for WebSocket mask keys.

### Changed

- Analytics opens with one answer, such as "LinkedIn led visibility with 3.8K, ahead of X at 1.2K", over one line with the date range in your language, the account and post counts and how much was measured.
- Each network keeps one color in every chart, legend and the Data notes, and Audience now groups followers by network.
- Account performance is a sortable table that follows the selected tile and marks the leader. Insight cards without a finding are hidden, and unmeasured values show "-".
- Chart labels use the interface font in sentence case, the loading skeleton matches the page, and on phones Export and Refresh share one menu.
- The export dialog keeps one filled action, explains YouTube terms in a footnote and shows every account as included when "All accounts" is checked.
- Messages: the inbox opens on unread conversations. When none are left it says you're all caught up and offers Show all conversations.
- Media library: the search box is labelled Search media.
- Workflows: the canvas zoom and fit controls share one toolbar.
- Icon-only buttons across the composer, calendar, inbox, Media, Templates, Automations and the sidebar now show their name in a tooltip, with the shortcut where one exists.
- Disabled actions say why on hover, for example why Add media or Publish is unavailable.
- Status dots and glyphs, such as unread, paused or a workflow step's result, name their state on hover.
- Run failures read as sentences and link to the fix, such as the AI setup guide or Accounts.
- Publish changes is disabled until the workflow has unpublished changes, and the editor shows when saved changes are not yet published.
- `/automations` opens Automations, whose tabs are now links, so Back and shared links keep the tab.
- Node cards summarize their setup, saved default step names follow the reader's language, and the node picker leads with content steps and hides comment actions outside comment workflows.
- Templates are grouped into publishing, comment replies and reposts with readable repost descriptions.
- The schedule trigger offers fixed intervals from every 15 minutes to every week.
- Settings, Inbox, Analytics, Grow, Posts, Media, Studio, Accounts and Automations drop the explainer lines under headings, controls and empty states. Labels carry the meaning; only state, problems you can act on, and provider or legal notices remain.
- Accounts no longer show each account's CLI shortcut on its card. It stays under Developer shortcut in the account details.
- Error pages show a title and recovery actions without a repeated description.
- Icon buttons, account avatars and truncated names on these pages show the shared tooltip instead of the browser's native one, and Studio cards explain each tool on hover.
- Editing a scheduled post shows when it goes out next to Save changes. Pick a new time with the same Schedule dialog, or use the menu to publish now or move the post back to drafts. The preview shows the scheduled time instead of "Now".
- "Queue next slot" names the slot it will use, for example "Queue · Tomorrow 09:00".
- A new post no longer preselects destinations that need media, such as YouTube, while the post has none. The destination picker marks them "Needs a video" or "Needs media".
- A blocked primary action stays focusable and lists what stops it. Activating it takes you to the first problem, and Publish now and Schedule in the menu say why they are unavailable.
- Threads show every post in the X, Threads and Bluesky tabs and in the side preview. Networks that join a thread into one post say so in one line. Thread posts are numbered, and Cmd or Ctrl+Enter adds a post (add Shift to queue or save).
- The side preview has a network picker and follows the open destination tab, so the editor column no longer jumps.
- Destination tabs scroll with faded edges and arrows instead of clipping. Accounts with the same handle show their network. Each tab's issues appear in its accessible name, in a tooltip and in a notice inside the tab.
- When an edit on All does not reach a customized destination, a notice says so and offers "Apply too" or "Keep separate".
- The media picker's Library tab uses one row with search and a Filters menu.
- The documentation has a new look: a task-first home page, section landing pages with demos and screenshots, numbered steps, callouts, cards and a calmer reading rhythm in light and dark.
- Documentation sections now follow how you use OpenPost: Guides, Video Editor, Image Editor, Automations, AI assistants, Developers, API reference, then Self-hosting. On phones, the menu switches sections.
- Documentation search ranks user guides above API and assistant pages, shows popular pages before you type, and suggests pages when nothing matches.
- The Image Editor and Video Editor share one header. The design or project name opens its menu (Rename, version history, export and the rest), and double-clicking the name renames it in place. The Video Editor gains Edit, Clip, Timeline, View and Help menus. Edit and Color sit as tabs in the middle of both headers. The Assistant opens from the header in both editors, and the save state is a quiet icon that shows words only when something needs attention.
- Ideas checks whether this server can write with AI before showing the form. When it can't, the page says so plainly, links to the setup guide and offers to write a post instead, rather than failing on Generate with an engine name.
- A disabled Generate button now says what it needs, several post options no longer show several filled "Use this post" buttons, and the builder is called Ideas everywhere.
- Ideas errors explain the problem in plain words instead of showing server text.
- The Image Editor Add panel is titled "Add", shows short source labels that fit, uses one close control, searches as you type, and shows an explicit Replace selected image toggle.
- Image Editor layers show distinct icons for rectangles, rounded rectangles, ellipses and lines.
- The Image Editor start page and the templates gallery drop their helper sentences, so formats and templates lead.
- Image Editor export shows the format and size without byte counts, GIF limits or destination descriptions, and the resize dialogs drop their explanations.
- The brand kit settings and the editor's Brand section show section titles without descriptions.
- Image Editor panels and dialogs drop helper sentences and revision numbers; tool hints and disabled reasons stay available to tooltips and screen readers.
- The Text tool places text where you click and opens it for typing with the placeholder selected, so typing replaces it. Text is white over dark pixels. Tool shortcuts stay off while you type, Enter edits the selected text, and text layers are named after their first words until you rename them.
- Image Editor icon buttons show tooltips with their shortcuts. More actions appears only below desktop width, where the menubar is hidden, and Send feedback moves into Help.
- The Image Editor mirrors its panels and menus in right-to-left languages; the canvas stays left-to-right.
- Help lists only commands that have a shortcut, grouped by menu. The View menu item is now "Properties panel".
- Background removal shows its progress over the canvas instead of pushing it down, and ends with a toast that offers Undo.
- Image Editor: the start screen and the composer's Design an image screen share one layout, with template search, featured templates including the carousel, and Show all templates in both.
- Image Editor: tooltips name every icon-only control with its shortcut, say why a tool or align action is unavailable, explain blend modes, export formats and color tools, and show the full text of cut-off layer, design and template names.
- Inbox comments are compact rows, newest question first, with Reply and Like beside each comment and the other actions in a menu. Unread comments carry a dot, and an Unread or All switch sits beside search so the current view is always visible.
- A sent reply now shows under its comment, first as sending and then as replied, and the toast names the network.
- Inbox errors explain the problem in plain words instead of showing server text.
- Finished background jobs are now pruned hourly: completed jobs after 30 days and failed jobs after 90 days, measured from their last run. Pending and running jobs are never pruned, and posts, destinations, lifecycle events and delivery receipts keep their own history. Operators who need longer job history should export it before upgrading.
- Background jobs now record when they were created, and `GET /api/v1/jobs` returns it in `created_at`. Cursor pages of the job feed skip the total count and report `X-Total-Count: 0`; the first page still reports the total.
- The Media Library keeps search, one View menu (favorites, sort, layout, more filters) and Select on one row at every width, and search filters as you type.
- Tags appear as chips above the library and on each tile. Active filters show as removable chips.
- Tagging works from one picker that finds or creates a tag, for one item or a whole selection.
- Files dropped anywhere on the Media page upload at once, and closing the upload window asks before it stops unfinished uploads.
- Delete moves media to Trash at once with Undo instead of asking first.
- The list layout is a compact table with type, size, dimensions, tags, use and date, and its name, size and date headers sort the list.
- Media details add Use in post, Replace file for unused media, and previous and next (also with the arrow keys).
- In selection mode, Cmd or Ctrl+A selects every item on the page, Shift-click selects a range and Escape stops selecting.
- Stock search appears in the upload window only when a provider is configured, and otherwise explains who can add one.
- Every menu shares one opaque surface, one row height, aligned icon and text columns, and one shortcut format: ⌘ ⌥ ⇧ glyphs on macOS and Ctrl+Shift+K elsewhere.
- Menus fit the screen: they flip when there is no room, scroll only as a last resort, and open submenus toward the reading direction in Arabic.
- On phones, More opens as a sheet from the bottom edge, and tapping the Workspace name at the top switches Workspaces.
- On phones, the on-screen keyboard gives the composer the screen: the bottom navigation and header rows step aside while you type.
- Below 1280 pixels wide, Preview in the composer opens in a sheet beside or under the post instead of a new browser tab, and phones get a Preview button.
- Notifications open on the list itself. Temporary mutes live only in Notification settings, the header says "Mark all read", and "Delete all" sits beside the read filter.
- Each notification shows its own icon, with failures in red and account problems in amber, and a title that opens it. The page and the bell use the same timestamps, and the bell now offers the notification's own action, such as Reconnect or Retry.
- A suggested weekly pattern fills only the chosen days and asks before replacing existing posting times.
- Posts (Scheduled) and Calendar link straight to the posting schedule.
- Failed posts lead with the reason. Validation failures offer "Edit and retry", each failure group has one action, and engine codes move to the diagnostic report.
- Published and failed post pages show real account avatars, show the post text once, link to each live post and keep secondary actions in one menu.
- The calendar's month chips keep the time and icons visible, and the week view fits all seven days, shows a short time-zone name and opens at the current hour. List, Grid and Calendar keep the view switch in the same place.
- Opening a prompt starts a new post with the prompt shown above an empty editor. Its example stays folded away and never becomes your post text.
- Prompts is titled Prompts, shows categories in sentence case, and adds search and a Your prompts filter instead of a Built-in label on every card.
- Voice profiles open on a list of voices with the default marked and the accounts that use each one, with New voice in the header.
- The composer shows the voice its AI writes in next to Ideas and lets you switch voice there.
- Screenshot templates (messages, group chats, receipts and status pages) now render on the server, so web, mobile and Workflows produce the same image. The preview updates as you type and keeps the last image on screen while the next one renders.
- Workflow and MCP post builds now finish planned screenshot templates and memes themselves instead of leaving the draft waiting for an image.
- Text card previews render about 25 times faster and keep the current cards visible while you type.
- Meme previews render 4 to 13 times faster.
- The Video Editor exports MP4 (H.264) by default. It uses the hardware encoder where one is available and is accepted by every supported network.
- Each settings page shows its own title, and the browser tab names the page.
- Settings forms that hold names or credentials share one save bar. It appears only when something changed, offers Discard, and says why Save is unavailable.
- General shows field errors under the field, puts name and color side by side, and explains up front why the workspace cannot be deleted yet.
- Server validation messages read as sentences.
- Settings > Preferences holds light and dark mode, language, landing page and sounds; Profile keeps only who you are.
- Notifications, posting schedule options and queue reminders save as you change them, with a quiet "Saved" status. Queue reminders moved next to the posting schedule.
- Temporary mutes use a duration instead of a date field.
- Appearance is one page under Workspace with themes and app branding. Picking a theme card selects it, and one Apply action uses it.
- Built-in themes named after companies have new names. Saved choices keep working.
- Members shows each person's name, picture and role in one row with a menu for access changes. The last active admin can no longer be demoted, deactivated or removed from the list, and the page says why.
- Invitations validate the email under the field and show "No pending invitations" when there are none.
- Settings copy uses lowercase "workspace", "organization" and "owner" mid-sentence, says "audit log" and "events" instead of "evidence", and drops engine terms such as "UserInfo" and "Opaque user ID".
- Ownership separates transferring ownership from deleting the organization, says why Nominate is unavailable, and keeps the workspace selected.
- Single sign-on checks the provider form and domain under the fields, explains why Add domain is unavailable, and saves the access policy through the save bar.
- Settings errors read as translated sentences; server validation messages stay visible.
- Accounts: connect dialogs check each field under it instead of browser bubbles, provider icons line up, account chips are readable, and the extra "Create a post" button is gone.
- Organization audit puts its filters in one popover with a workspace picker, shows results first and moves the privacy note below them.
- Security opens with one sentence about two-step sign-in instead of a log-style summary, and its expandable sections share one style.
- Tooltips now wait a moment before the first one opens, then open at once as you move along a toolbar. They can carry a short explanation under the control's name, so screens stay free of helper text while the context is one hover away. Both editor headers use them for the Assistant, save state, Undo and Redo.
- REST errors are problem details with a stable `code`, such as `not_found`, `validation_failed`, `workspace_access_denied` or `workspace_role_required`. Upload, avatar and backup routes outside the typed API now answer with the same `application/problem+json` shape and keep their `error` member for older clients. Workspace access messages are the same on every route.
- MCP tool failures are now tool results with `isError: true`, a readable message and a JSON block that carries the same stable code, so assistants can explain and recover. JSON-RPC errors are reserved for malformed requests, unknown tools and arguments that do not match a tool's schema.
- Studio opens with your recent designs, videos and template drafts, gives Recorder its own icon, and links the Brand kit.
- Image Editor, Video Editor, Quick trim and Recorder share one header with the tool name, language and Back to Studio, and both editors use the same format cards with size and ratio. The Image Editor's main action reads New design.
- Templates is the one home for Image Editor designs, screenshots and memes, in underline tabs; the Image Editor shows four starter templates and links to the rest. Your template drafts show a preview and when you last edited them.
- Agent requests reach the open editor through long polling, so a simple read takes tens of milliseconds instead of about half a second.
- `editor_sessions` names each project, its storage and revision, and drops closed tabs within seconds. Agent history shows when a person undid the agent's change.
- `timeline_inspect` lists tracks from top to bottom with V1 and A1 labels and track targets, and `library_search` pages beyond 30 results.
- The Video Editor drops helper sentences under panels, sections and controls: the inspector, Speech, Generate, Scenes, Quick trim, the recorder, voiceover, editor settings, keyboard shortcuts and the Assistant panel now let their labels speak. Model download sizes appear only as one short line right before a download.
- AI voice choices are named by what they speak ("English", "31 languages") instead of by model name.
- The Video Editor export dialog now states the outcome in plain words ("Instant export · about 1 s" or "Export · about 12 s"). Why a full render is needed stays behind Details, and moving cuts slightly to make an export instant is one small link.
- The export dialog lists problems only when something fails. Passing checks, preset descriptions and In, Out and Duration for the whole timeline are gone.
- Finished-export toasts and the export queue show the format and size ("MP4 · 1080p") instead of codecs, frame counts and render internals.
- Video Editor: timeline toggles (snap, linked selection, skimming) show a quiet tinted pressed state instead of a filled one.
- Video Editor: the clip EQ reads "Flat" and hides its bypass switch until the EQ changes anything.
- Video Editor: track headers show only the V1 or A1 badge for default track names, and a renamed track's name next to it.
- Video Editor: the voiceover button in the transport uses a neutral microphone instead of a red record icon.
- The Video Editor header is calmer: back, the project title as the project menu (rename, project settings, version history, duplicate, export project file, send to OpenPost, view and layout options, keyboard shortcuts, editor settings and feedback), one status chip, Undo, Redo and Export. The More actions menu, the Edit, Color and Motion switcher and the separate clean-up and exports buttons are gone; Alt+1, Alt+2 and Alt+3 and the project menu still switch pages, and Esc or Back to edit returns from them.
- One status chip reports saving, background tasks with progress and Cancel, failures, and an agent only while one is editing the project.
- Panel and timeline sizes follow the window: the media panel, inspector and timeline are remembered as proportions for laptop, desktop and large screens, the preview keeps at least 40% of the width, and the timeline shows at least four tracks at 1280x800. Docking is two checkboxes, with layout presets and Reset layout.
- In right-to-left languages the panels mirror while the timeline, ruler and transport stay left to right.
- The Video Editor opens faster: its export dialog, settings, recorder, cleanup, version history, Color and Motion workspaces, keyframe tools and every gallery except Media now load when first used, and the text-to-speech runtime loads only when a voice is generated.
- Video Editor keyboard shortcuts, menus and the connected agent now run the same editor commands, so a shortcut acts on the focused surface (source monitor, transcript, keyframe editor) and otherwise on the timeline, and typing in a field never triggers an edit.
- A single click on a Video Editor media card selects it; a double click or Enter opens the source monitor. Panels show placeholders while they load, clips show a quiet dithered filmstrip placeholder until frames are ready, and timeline toolbar toggles use a neutral "on" state so Export stays the only accent.
- Quick Cut is now part of the Video Editor. Quick Cut links open Quick trim, and saved Quick Cut projects open as editor projects with their cuts, disabled segments, markers, transcripts and track choices.
- Send to OpenPost uses the export dialog's settings and shows its upload progress in the header.
- Every Video Editor browser (effects, transitions, text, elements and scenes) is now the same gallery: one search, section chips, a favorites chip, poster thumbnails with one live preview on hover, a star, arrow-key navigation and a tooltip that says what a click does ("Apply to talk.mp4" or "Add at 0:12").
- Elements is one scrolling gallery with Shapes, Backgrounds, Stickers, Animations and Timers. Text is grouped into Titles, Lower thirds and Callouts with "Add text" first. Effects and Transitions are two tabs, and Transitions shows twelve common transitions first with "Show all".
- Library is no longer a separate panel: favorites are a filter in every gallery and saved items appear at the top of the gallery they belong to.
- The nine Iris transitions are now one Iris with a Shape option, and the five shape reveals are one Shape reveal. Existing projects convert on open.
- The CSS "Basic" effects are now their GPU equivalents everywhere, including existing projects, the inspector and the editor agent.
- Media cards show the duration on the thumbnail, a waveform for audio, and one "..." menu (also on right-click) with Info, Rename, Relink, Enhance and Delete. Stock appears only when a stock provider is configured.
- The video editor start page shows a poster frame for each project.
- Video Editor: inspector sliders use a lighter editor slider, so selecting a clip in a large project opens its settings faster.
- Video Editor: the inspector has two tabs, Edit and Animate. Effects is a section of Edit. Sections are grouped by what most people need: essentials open, the rest collapsed with a one-line summary, and an Advanced drawer.
- Video Editor: every inspector value uses the same control row (drag, type, arrows, reset), with units in the field, and a drag records one undo step.
- Video Editor: selecting several clips edits all of them, says "Showing settings shared by N clips", and shows "Mixed" where values differ. Audio effects, ducking and noise reduction no longer change only the first clip.
- Video Editor: the audio mixer shows a channel strip for every track that carries sound, including video tracks with a voice.
- Video Editor: fades from black sit next to opacity, text style chips own stroke and shadow, and each item type has one corner radius. "Create voice from text" moved to the text section's menu.
- Video Editor exports of untouched cuts, including several cuts and joins of files recorded with the same settings, now copy the original video and audio instead of re-encoding them. With a music bed or edited audio, the video is still copied and only the audio is re-encoded. The export dialog says which path it will take.
- Rendered exports aim for the source bitrate within each quality preset, so a re-encode is no longer larger than the recording it came from.
- Video Editor: one keyframe editor for the Edit timeline, the Color page and compositions. It opens as a sheet under the tracks (Keyframes button or Shift+K) with sheet, graph and split views, value fields and previous, add and next key buttons on every property, marquee selection, drag to move keys, Alt-drag to scale their timing, double-click to add a key, and a Record switch that keys every value you change.
- Video Editor: easing is one set of twelve named curves (Linear, Hold, Smooth, Ease in, Ease out, Snappy, Anticipate, Overshoot and four springs) plus a custom curve and saved curves, picked from a thumbnail grid that applies to every selected segment. Existing projects keep their exact motion.
- Video Editor: the Color page has a full-width clip navigator with graded thumbnails and a scrubbable playhead, labelled palette tabs, Copy grade, Paste grade and Looks with real graded previews in one header, keyframes beside the controls instead of over them, keyframe buttons on the wheels and balance fields, a square curves plot, compare controls over the viewer, and scopes with Wave, Parade, Vector, Histogram and All. Up and Down move between clips.
- Video Editor: Qualifier, Window and LUT show their controls right away and apply on the first change.
- Video Editor inspector values share one control row: drag the label or the field to scrub (Shift for bigger steps, Alt for finer ones), type and press Enter, or press Esc to cancel. Units sit inside the field, numbers follow your language's decimal separator, and a reset arrow appears only when a value differs from its default.
- Video Editor inspector sections remember whether they are open on this device.
- The Video Editor timeline, keyframe editor, value graph and easing editor follow the light and dark theme.
- Video Editor messages appear bottom right above the inspector instead of over the timeline, and errors explain what went wrong in plain language instead of technical text.
- Video Editor: every icon button, status glyph, cut-off name and disabled control now has a styled tooltip with its name, shortcut or reason, and effects, blend modes, easings and editing terms carry a one-line hint. Export is the only filled accent; Play and Save animation are quiet.
- Video Editor: the Motion page and its second timeline are gone. Compositions, including existing Motion compositions, open as nested sequence tabs in the Edit timeline (double-click the clip, or Open sequence), where their layers are ordinary tracks edited with the same tools, inspector and keyframe sheet. A "Back to" breadcrumb in the sequence switcher returns to the sequence it was opened from.
- Video Editor: "Nest selection" replaces "Create compound clip" and the Motion composition commands. A nested sequence is transparent wherever it has no content, so the tracks below stay visible. The Animate tab's "Animated scene" card nests the selection and opens it.
- Video Editor: "Add controller" is in the timeline's empty-space menu, and the inspector's Advanced drawer sets a clip's transform parent.
- Video Editor: an open nested sequence shows and edits its own canvas size and background in the inspector.
- Video Editor: projects last left on the Motion page open in Edit.
- Video Editor: dragging the playhead, skimming the timeline and scrubbing the source monitor now show a continuous stream of frames instead of freezing until the pointer stops.
- Video Editor: preview proxies for 4K and other heavy footage are kept between sessions, so reopening a project no longer re-encodes them.
- Video Editor: playback, clip selection and dragging stay responsive on long timelines; the inspector and transcript no longer redraw on every frame during playback.
- Quick trim is now a focused trim view: the source monitor, the range list and one Export. Export copies the trimmed video at once, without a dialog, when no re-encoding is needed; "Export options" opens the full Export dialog.
- Video Editor: ripple trim is an opt-in Ripple edit toggle in the timeline toolbar and only moves clips on the trimmed track. Alt-drag a trim to turn it off for one edit.
- Video Editor: the trim preview labels its panels Ends at, Starts at and Gap instead of OUT, IN and GAP.
- Video Editor: Frame offers Fit with blur, which fits the clip and fills the frame behind it with a muted, blurred copy. Choosing it again does not add another copy.
- Video Editor: media bin video cards show a poster frame, newly placed clips are selected, and clip inspector hints use the shared tooltips.
- Video Editor keyboard shortcuts open in their own dialog, from the project menu or with `?`. It shows a full keyboard with Shift, Cmd and Option layers, keys colored by group, a selected-command card with record, unassign and reset, dense rows with search and custom and conflict filters, and preset import and export.
- Editor settings keep one size across tabs, use flat rows, link to app Settings for the language and reset one section at a time. Interface sounds are off until you turn them on.
- Transcripts now belong to the source media. Transcribing a clip adds to that file's transcript, the transcript panel reads from it, and deleting the caption layer no longer removes the text. Correcting words updates the transcript and the caption layers made from it, keeping their bold, italic and alignment. Older projects keep working from their caption layers.
- Editor settings > Models is the one list of downloaded models. It shows what each model is for, its real size or the size of its first download, total storage, and Remove all. Feature panels no longer embed their own model lists; transcription shows a one-line size note before the first download.
- Transcription defaults to Whisper Base and no longer offers Whisper Tiny.
- Clip context menu > Enhance holds Clean voice, Remove background noise, Split at scene changes, Upscale and Smooth motion. Upscale and Smooth motion render an enhanced copy into Media and move the clip onto it, keeping its trim and crop. They are no longer in the media library's tile menus.
- Music clips have a Beats submenu with Detect beats, Cut on beats and Sync clips to beats. The timeline toolbar's Beat markers panel is gone; beat detection reports in the task list.
- The "Clean up recording" dialog and the inspector's Transcript tab are gone; their work happens in the Speech panel. Caption style in the inspector uses the editor's standard rows and no longer scrolls sideways.
- Repeated takes are found when a sentence is said again after a short aside, such as "let me say that again".
- The Video Editor start page has one New video button, format cards, and a single list of cloud and on-device projects with their format, length and storage. Every project has the same menu: open, rename, project settings, duplicate, keep offline, export project file, move to OpenPost and move to trash with Undo.
- New videos are created from one dialog that asks for a name and format and remembers where you save. Cloud projects keep the name you type.
- Project settings (name, format and background) use the same format picker on the start page, in the editor's project menu and in the canvas panel.
- Video Editor: when a ripple delete also cuts a clip on a sync-locked track, such as a music bed, a notice names the clip and how much was removed, with Undo.
- Video Editor: published controls are now Template fields. Inside a nested sequence, a text layer's text and color and a shape's fill and stroke color become template fields from the layer's ⋯ menu > Template field; the sequence's inspector lists, renames and removes them. Each instance of the sequence shows its template fields with per-instance overrides marked by an orange dot, a reset arrow per field and Reset all overrides.
- Video Editor: new projects and sequences start with one visual track (V1) and one audio track (A1). Placing, dragging, pasting, source monitor edits and agent inserts share one placement rule: the targeted track first, then V1 for video and A1 for audio, stacking b-roll above the talking head instead of hiding it underneath.
- Video Editor: source monitor edits create the same clip as Place, a video clip that carries its own sound, instead of separate linked video and audio clips.
- Video Editor: agents can omit `track_id` on `media.insert` to use the placement rule.
- Video Editor: the timeline toolbar is one row with the sequence switcher, visible Select, Blade and Trim tools with a hint chip, split, ripple delete, snapping, linked selection, audio skimming, markers, mixer, keyframes and zoom with a one-click Fit.
- Video Editor: track headers show V1/A1 badges that set the target track, always-visible state icons, and dim hidden or muted tracks with a dither pattern. The track menu sets the height and adds tracks above or below.
- Video Editor: the pointer position on a clip edge chooses trim, ripple or roll without switching tools, with matching cursors and a hint.
- Video Editor: the first clip on an empty sequence zooms the timeline to fit.
- Video Editor: the clip menu is grouped as Edit, Clip, Audio, Enhance and Arrange, adds Paste and Duplicate, and Arrange > Repeat… places 1 to 100 copies of the selection with a gap and an optional end boundary.

### Deprecated

- `POST /publication-builds/{id}/commit` is deprecated. Commit the alternative you chose with `POST /publication-builds/{id}/options/{option_id}/commit`.
- `GET /diagnostics/config` is deprecated. Read `GET /diagnostics/public-config`, which returns the same switch without a token.
- Both keep working for at least 90 days and two stable releases. See [Move off deprecated operations](https://openpo.st/docs/automate/api/reliability#move-off-deprecated-operations).

### Removed

- Video Editor: "Retime 0.9x", the 17-preset and easings.dev curve lists, and the per-property auto-key "A" buttons.
- Video Editor: expressions, property links (pick-whip), separate X/Y dimension lanes, live behaviours (float, breath, shake, sway, spin) and their Bake action. Opening an older project bakes them into ordinary keyframes over each clip's range, so it looks the same and stays editable in the keyframe editor. Motion presets, applied motion layers and text motion stay.
- The Video Editor no longer converts FreeCut project files. OpenPost projects from every earlier version still open and upgrade as before.
- Auto-split at scene changes is now a single action. It always uses the frame-by-frame detector and confirms cuts with the local scene model only when that model is already downloaded, so splitting never starts a model download. The Fast and Detailed choices are gone.
- The MOSS voice list no longer offers a voice imitating a real public figure. A saved choice of that voice now generates with the default MOSS voice.
- The Video Editor no longer offers the MOSS Nano voice engine. Kokoro and Supertonic remain, and a saved MOSS choice falls back to Kokoro.
- Upscale no longer asks for a footage type. The Animation and 3D render variants are gone; every upscale uses the general model.
- AI scene captions no longer add a subtitle layer of scene descriptions. Scene descriptions stay available for scene search, and existing scene-caption layers become plain subtitles that keep their text and timing.
- The CLAP filler-confidence model (164 MB) is no longer downloaded; fillers come from the transcript. Its cached files are removed when you open **Models**.

## [7.42.5] - 2026-11-22

### Fixed

- Mastodon authorization-code exchange now checks instance readiness using the registered instance URL when the request supplies only the server name.
- Custom AI gateways that reject numeric and array bounds in strict response schemas, including Anthropic's OpenAI-compatible endpoint, now receive those bounds as schema descriptions.
- Discord and Telegram messages that contain a link keep their channel, chat and mention settings, so the composer no longer reports `channel_id is not supported for Discord message` or hides the destination settings after a link is added.
- Threads text length now counts one per character and counts only emoji by their UTF-8 bytes, as Meta documents, so Japanese and other non-ASCII posts are no longer rejected as `text_too_long` at about a third of the 500-character limit.
- The YouTube integration setup guide in the documentation now displays the YouTube title icon.

## [7.42.2] - 2026-11-16

### Fixed

- Facebook Page photo posts, multi-photo posts, and photo stories now send the authored image alt text to Facebook.
- Removed the stale "All channels" Social Set that the 3.0 upgrade created beside Select all. Its membership froze at upgrade time, so channels connected later were silently excluded; edited sets keep their saved name, defaults, and membership.
- Deleting a Social Set works for legacy IDs that contain a colon.

### Added

- The mobile app supports securely stored custom proxy headers for self-hosted servers, including connection checks, sign-in, uploads, and media previews. Configure them under Advanced during setup or Proxy headers in the workspace menu.
- Hover the character counter or open "Issues to review" when a post is over its limit to shorten it with AI. The edit keeps the meaning and wording where it can, and a toast (or Ctrl+Z / Cmd+Z) undoes it.

## [7.41.6] - 2026-11-14

### Fixed

- A failed automatic alt-text generation no longer raises a page alert that can cover composer controls. The media editor shows the failure with a Try again action.
- Updated SvelteKit to address a security advisory affecting malformed rewritten paths.
- Bluesky direct messages now reach the account's own PDS. The bsky.social entryway answers chat requests with "Method Not Implemented", so Bluesky-hosted accounts never collected messages.
- Message collection stops retrying when a provider refuses access (HTTP 403) or does not offer chat for the account (HTTP 501). The account shows a clear status, OpenPost checks again daily, and these refusals no longer add failed job records.
- Grid view on Posts gives post text the full card width instead of one word per line.
- The Posts Failed tab lists only delivery job records; Inbox collection failures stay in Inbox.
- The schedule dialog explains the actual blocker, such as choosing an account, instead of always asking to connect a destination.
- Media details show MP4 containers as `mp4` and link each post that uses the file.

### Removed

- The Home page and tab are gone from the web app, the phone navigation, and the native app. Opening OpenPost now lands on Posts, and the personal landing preference offers Posts or New post. The full setup checklist that lived on Home is replaced by the next-step line in the composer.

### Added

- Maintained umbrelOS App Store packaging with persistent local storage, independent per-install session and encryption keys, public URL settings, and provider callback and media access through Umbrel's gateway. Official store availability is subject to Umbrel's review.

### Changed

- Ideas is a full page. A build keeps running when you leave the page and can be resumed from any screen.
- The sidebar shows the next scheduled posts with their count and time, in one navigation list.
- Inbox pages share one Collection issues control and one search plus Filters row. Features you turned off are no longer counted as issues, and Reviews and Comments have their own empty states.
- Settings navigation has icons and clearer groups. Instance configuration rows stack on narrow panels and keep environment variable notes quiet.
- Billing leads with the current plan and usage; payment actions sit together with a quieter cancel action.
- Notification settings list events first, choose the digest timezone from a list, and keep temporary mutes after the form.
- Account pickers use one Select all checkbox.

## [7.40.2] - 2026-11-13

### Added

- Self-hosted AI gateways can use `OPENPOST_AI_BASE_URL` with `OPENPOST_AI_API_KEY` and their model settings for post generation, image alt text, meme suggestions and workflow decisions. Custom endpoints omit OpenRouter-specific routing and attribution. Legacy `OPENROUTER_API_KEY` and mounted-secret settings remain supported as fallbacks. (#508)

### Fixed

- Server and CLI builds use Go 1.27.4, fixing the standard library HTTP vulnerability GO-2026-6859.
- CI retries transient media-tool downloads and waits for SQLite write locks in the Messages recovery fixture.

### Changed

- The mobile app uses the current compatible Expo patch versions.

## [7.39.0] - 2026-11-10

### Added

- Admins can require client review for every post in a workspace (Workspace settings > Client review). While it is on, scheduling, publishing and provider writes refuse any post whose current version has no client approval, including posts created through the API, CLI, MCP and Workflows, and automatic reposts are disabled. Enabling it requires client reviews on the deployment (`OPENPOST_CLIENT_REVIEWS_ENABLED`); disabling it requires a signed-in browser session, so API and CLI tokens cannot turn it off. `GET`/`PATCH /workspaces/{id}/settings` and the app bootstrap expose the new `require_client_review` field.

### Fixed

- The `video_edit` and `image_edit` MCP tools no longer advertise `"required": null` for actions without required value fields (`text.style`, `item.transform`, `page.add`, `page.duplicate`, `page.delete`). MCP clients that validate tool schemas, such as Claude Code, rejected both tools and did not load them.
- The workspace timezone picker now lists every IANA time zone the browser supports, including Atlantic (America/Halifax) and Newfoundland (America/St_Johns) time. A zone saved through the API stays selectable even when the browser lists it under another name.
- SQLite upgrades no longer stop at migration 171 because of unrelated historical foreign-key violations in sync-state tables. The engagement table rebuild still validates its own foreign keys and incoming references, preserving existing data.

## [7.38.6] - 2026-11-08

### Fixed

- The Video Editor preview unlocks its audio on the first pointer interaction, so playback started after a preview click keeps sound when the browser has suspended the shared audio context.
- Feedback, diagnostics and meme requests accept bodies up to their documented limit exactly; the previous allowance of one extra byte is gone.
- Small account avatars keep one initial so the platform badge no longer covers the second letter.

### Changed

- Interface sounds use the new cuelume cue set. Signature, Velvet and Crisp now map to cuelume's warm, trackpad and mechanical materials, and each sound follows its interface job: selecting, confirming, closing, toggling on or off, deleting and errors.
- The server is built with Go 1.27.3 on Alpine 3.24.4, with refreshed Go and JavaScript dependencies.
- Analytics is redesigned around dithered charts: stat cards carry their recent trend, daily visibility and engagement stack by network, followers show the account-wide total over time, the audience donut spotlights an account from its legend, and a network profile compares every network with the strongest one on each measure. Account rows show a follower trend.
- Charts can be inspected from the keyboard with a live readout, and every chart keeps an accessible data table. Themes without the dither decoration draw flat fills in their own chart colors.
- Instance administration trends use the same dithered bar charts.

## [7.37.2] - 2026-11-05

### Fixed

- Facebook Reels retain their video ID after publishing, so comments and video analytics use the correct Meta object. Pending Reel publishes also recover correctly from existing checkpoints. Previously published Reels with an incorrect stored ID still need their identity corrected.
- Keep every channel in the public navigation menu reachable on shorter desktop windows with a bounded, scrollable panel.
- Nightly and manually started package checks compare SDK, CLI, and n8n changes against the latest published release instead of failing with an empty comparison revision.
- Updated the mobile app to the compatible Expo SDK 57 patch releases while retaining its Swift concurrency compatibility patch. The new Android app version is 0.2.73.

## [7.37.1] - 2026-11-02

### Fixed

- Restore official YouTube icons in public channel navigation and cards, and keep the account connection row compact while preserving the artwork's colors, proportions and clear space.

## [7.37.0] - 2026-11-02

### Fixed

- Instagram keeps ambiguous `media_publish` errors pending for read-only reconciliation, including Story sequence progress, rather than permitting another publish request.
- Instagram does not send a publish request for a container already reported as published, even when a later status read is inconsistent.
- Direct Instagram Login reads older messages through the conversation node and retains its nested pagination cursor.
- Graph `100/33` guidance describes inaccessible objects and unsupported actions without claiming that a Facebook Page was deleted or asking users to republish a live post.
- Instagram server diagnostics identify the failed Graph operation and endpoint template, a bounded object ID, and safe provider codes without logging tokens, captions, media URLs, or response bodies.
- Replayed delivery errors restore their separate provider code and subcode, retaining Meta recovery classification without sending a rejected write again.
- Publishing through a Discord bot token that the server rejects now reports an administrator action ("update the Discord bot token in the server settings") instead of asking the account owner to reconnect their Discord authorization, which could not fix the problem.
- Mastodon and Pixelfed connections reject failed profile lookups instead of saving an account with a placeholder identity. This applies to OAuth callbacks and pasted authorization codes.
- When Instagram accepts a post but the publish response is lost, resuming the destination now recovers the published post's ID by matching the account's recent published media against the authored caption and media type. Post links and analytics work again instead of recording an accepted post with no external ID; ambiguous or empty-caption cases keep the previous behavior rather than guessing.
- The MCP local media upload widget now resolves the host-exposed tool name before calling the upload-ticket tool, so it works behind MCP gateways that prefix tool names (such as Cloudflare MCP Server Portals) and falls back to the direct connection name when the host does not report one. Failures now show a clear message instead of a silent error.
- Meta analytics preserve permission, token, rate-limit, and unavailable-object errors instead of treating them as missing metrics. Requests where every metric fails also retain their error.
- Restored centered headlines on the homepage, Contact, and Channels pages.
- Enforced the Hosted X spending limit before looking up photo-tag handles, including accounting for uncached lookups.
- Limited reconnect notifications to accounts with confirmed credential failures, and kept temporary provider outages from hiding or repeating those alerts.
- Kept mobile Posts view preferences scoped to the active Workspace while its saved preference loads.
- The Video Editor color picker samples the first paused preview frame immediately, so picking a color works even when the preview renders before the normal sampling interval has elapsed.
- Telegram video posts and albums retain their analyzed dimensions instead of appearing square.
- Bluesky image and video posts include known aspect ratios, including media attached to quote posts. Publishing retains analyzed dimensions and duration through direct, ordinary, resumable, and thread uploads.
- TikTok connections with Display API disabled now request only basic profile fields. Connections also recover from HTTP scope denials for optional username access without hiding invalid-token failures.
- YouTube profile checks use the authorized channel API without requiring Google profile or email permissions.
- Provider setup guides match the requested TikTok, YouTube, and Threads scopes.
- Consume published direct changelog entries so later release announcements no longer repeat old fixes, while preserving notes added after the release tag.
- Phones: the workspace shell now defines the mobile bottom navigation's height and clearance variables, so page content no longer slides under the semi-transparent fixed nav and shows through behind its passive icons.
- Image Editor: the Line tool no longer shows a remove (×) glyph, the tablet ellipse marquee no longer shows a pending (clock) glyph, and the desktop "More" menu can no longer open phone-style sheets stacked over the persistent panes.
- Image Editor: "Resize page" and "Rename page" no longer share the same pencil icon.
- Video Editor: the transcript inspector tab no longer scrolls inside its own nested box within the scrolling inspector.
- Recorder: the local-space estimate no longer adds a "plus 20% working headroom" clause on top of a figure that already includes it.
- Composer: the schedule dialog announces failed time parsing to screen readers, the post-publish feedback uses the shared success notice, and the publication link respects base-path deployments.
- Publications: status and analytics delta colors use semantic theme tokens so organization themes render correctly; the failed-load state keeps the page chrome; loading defaults to the localized message everywhere.
- Media library: the active-filter count badge no longer spends the focal action color on a passive chip.
- Marketing: hero headings step down again on phones, so accented phrases such as "For your next post." and "Choose for the job." stay inside 320px screens.
- Image Editor: the phone "More actions" Layer section explains destructive rasterizing again, matching the desktop menu.
- Docs: the copy button announces "Copied" after copying, and the 404 figure includes screen-reader context; marketing FAQs share one keyboard focus treatment; the image dropzone limit hint derives from the actual limit; the media converter dropzone shows drag feedback.
- Developers: removed 10 duplicate byte-size formatters and consolidated media-duration formatting and editor control-height tokens onto their shared owners.
- Video analysis now accounts for non-square pixels before rotation, so anamorphic videos retain their display aspect ratio in publishing metadata and media validation.
- Video Editor clip menus close after trimming, so the next clip can be trimmed without reopening a stale menu.
- X destinations with "Tag people" now validate photo tags before publishing: at most 10 people per post, entries must be X handles or numeric user IDs, and tags require a photo attachment. OpenPost resolves handles to numeric X user IDs when publishing and caches the result per workspace, so retries do not repeat paid lookups. Over-limit lists are rejected at authoring readiness as well.
- Clarify which YouTube data OpenPost accesses and stores, how users can request deletion, and the refresh or deletion duties that apply to downloaded reports and shared copies. Include source-fetch dates in post and grouped exports.
- Expire cached YouTube analytics, imports and comments before their 30-day deadline, and clear those caches when a destination is disconnected or its grant revoked. Refresh authorized channel profiles independently of analytics, expire stale profiles and abandoned channel selections, and remove copied notification data, cached avatars and revoked authorization metadata.
- Use current official YouTube artwork at its minimum display size on connection cards, with text attribution in compact controls instead of undersized marks.
- Keep revocations effective when cleanup retries, preserve comment operation receipts across reconnection, and fence expired import cursors without changing account opt-in or activation.

### Changed

- When a connected account's credentials break, OpenPost now notifies the person who connected the account and the workspace administrators once per failure, in addition to the per-post failure notification for the post's author. Repeated failures for the same broken account no longer create a separate notification for every scheduled post.
- Simplified Analytics on web and mobile by removing recommendation cards and repeated explanations. Web reporting actions use compact labelled icons, and audience by account appears directly after the trend chart.
- Analytics reuses the shared account picker with multiple-account and Social Set selection. Totals, charts, rankings, and export defaults follow the same selection while preserving Visibility and provider-specific measurements.
- Refresh the README, product screenshots, and demos for the Calm interface.
- New default Calm theme with Manrope, softer surfaces, and a single warm accent. Saved themes are unchanged.
- Rebuilt navigation around Home, Posts, Inbox, Analytics, Ideas, Studio, Media, Automations, and Accounts, with labelled phone tabs. The app now opens on Home; choose New post under Preferences to open on the composer and show Drafts in the sidebar.
- Rebuilt Home, onboarding, Posts, Inbox, Analytics, and Settings around one clear job per screen. The composer shows a live preview on wide screens. Accounts is now its own page, and Brand merges Brand kit and App branding.
- The Image Editor tool rail now fits eight slots: Add, Select (move, marquee, lasso, and magic select variants), Crop, Text, Shape, Draw (pencil, eraser, magic eraser, fill, gradient), Eyedropper, and View (hand, zoom). Every tool keeps its shortcut and stays reachable from its slot's flyout.
- The Image Editor Edit/Color mode switch and the AI studio's selected states use the same neutral selected color as sidebar navigation instead of the peach selection tint.
- Back to Studio on the Image Editor start page is now a quiet link at the very top of the page, above the title.
- Properties on phone-sized screens is now a non-modal bottom sheet without a scrim, so the canvas stays visible and interactive while adjusting properties.
- Onboarding now asks what you want to do when you open OpenPost instead of how you mostly work. The choices are "Write a new post" (opens the composer and shows Drafts in the sidebar) and "See what's going on" (opens Home with your schedule, inbox, and results), each with a one-line explanation.
- Settings, composer, workflows, and theme screens now use one shared disclosure control for expandable rows, so chevrons, focus styles, and touch targets stay consistent.
- Deleting a previous-data restore point in instance backup settings asks for confirmation first.
- Rebuilt the Reddit post preview around the real card chrome: community and author line with `r/` and `u/` labels, a horizontal vote pill with the score between the arrows, comment and share/save actions, and Reddit's typography, colors, and card border in both schemes.
- Matched the Lemmy and PieFed post cards to their real interfaces: comment count first, then the compact upvote/score/downvote group, with the published time, community, and creator line placed like the source UI.
- Rebuilt the Pinterest preview on the real Pin closeup: on wide containers the image sits beside a details column with react, share, and more actions, the red Save button, title, description, author row with Follow, and a comments section; the full page shell adds the related Pins column next to the closeup.
- Gave TikTok photo posts their own photo-mode chrome: one progress dot per slide at the bottom center instead of the video progress bar.
- Added the channel view count to the Telegram message footer, matching the Telegram web channel preview.
- Rebuilt the PeerTube preview on the real watch page: stats line under the title, labeled Like/Dislike/Support/Share/Download actions, the channel row with Subscribe, a "No comments." state, and a page shell with the Other videos rail instead of the generic sidebar.
- Polished the Pixelfed status card against the real web app: handle header with the time and place line, caption above the action row, pill-shaped actions, and Pixelfed's own fonts, colors, radius, and shadow.
- Aligned the Facebook post preview with Facebook's own CSS tokens: the real system font stack, the #0866FF rebrand blue, borderless 8px cards with the verified base shadow, exact 15px message typography, and the engagement and action bar metrics in both schemes.
- Aligned the Discord message preview with the client's documented variable palette: 16px/1.375 message body, corrected text and hover colors in both schemes, the real floating action toolbar, and 4px attachment and embed radii with the verified 400x300 inline cap.
- Rebuilt the Bluesky card on the real social-app palette and metrics: Inter type, pure-black dark theme, 15px posts with the real content-warning hider, media radii, action row, and hover washes.
- Rebuilt the Mastodon card on the current indigo flavor design: Inter type, 700px feed metrics, accent-alpha borders and washes, the callout content warning, and the redesigned split action bar; the page shell follows the same palette and column width.
- Aligned the Instagram card with the production web app: the Optimistic product font, 470px feed metrics, 4px radius, the real Stories ring (production five-stop gradient with the band-and-gap geometry, fixed for every ring consumer), and the current dark background.
- Aligned the YouTube watch card with the live watch page: 20px/400 title, the joined like/dislike pill with its divider, 36px action pills, the description box and Sort-by chip, the signed-out channel row without the bell, and the icon-only guide rail on the page shell.
- Aligned the X card with the live client: the Chirp font stack, 15px posts and name row, 12px cell padding, 18.75px action icons with the verified per-action hover tints, and the lights-out palette; the page shell follows the same tokens.
- Aligned the Threads card with the live app: 15px/600 usernames, 15px/1.4 bodies, 13px timestamps, and the verified system font stack.
- Aligned the LinkedIn card with LinkedIn's own tokens: the real cool-gray surfaces and hairlines, 14px/600 names with 12px metadata, the #378fe9 like dot, the teal Author pill on replies, 12px comment typography, and the real two-row engagement layout with the count line above the divider; the page shell follows the palette.
- Aligned the Google Business card with Google's tokens: Google Sans and Google Sans Text, the resting #1a73e8 action blue (not the pressed state), 14px/500 weight rules, and the corrected dark palette; the page shell follows with real hairlines and fonts, and event ranges use the real dash separator.
- Hardened every phone shell from visual review: bottom navigation now pins to the frame bottom across the X, Bluesky, LinkedIn, Facebook, Instagram, YouTube, and TikTok shells, the Reddit feed spans the full phone width, Facebook gained its missing mobile navigation, and the composer Post button, channel headers, and dark covers render correctly in both schemes.
- Built out the /dev/null preview from the real dev-null.sh interface: the commit card now shows the commit hash chip, star/quote/reply actions, and the site's Geist theme in both schemes, and the full page preview renders the real Log layout with the icon rail, the bordered commit column, and the GitHub sign-in aside instead of the generic fallback.
- Video Editor: clip actions now have one canonical home per surface. The top-bar overflow "Clip" section is gone (Split, delete, and ripple delete stay in the timeline and inspector clip menus), "Add crossfade" is available from the timeline clip context menu, and empty timeline space offers Add track like the toolbar and track menus do.
- Video Editor: double-clicking a timeline marker now opens its details instead of deleting it; delete stays on the explicit button and context menu.
- Video Editor: modified Appearance, Crop, Playback, Anchor, and Corner pin groups are now marked "Modified" instead of the meaningless "Active" when collapsed.
- Video Editor: the phone inspector pane toggle is now labeled "Properties" so it no longer collides with the "Edit" workspace tab.
- Video Editor: phones now switch panes from one bottom dock above the timeline instead of stacked top tabs, the desktop tool rail shows every content panel without an overflow menu, and the source monitor no longer floats over the preview.
- Video Editor: audio EQ, effects, ducking, and noise reduction sit beside the other audio controls in Properties instead of nested inside Advanced.
- Video Editor: the audio EQ, effects, and ducking panels use the editor's shared disclosure and toggle controls, one consistent on/off pill style, and editor theme tokens instead of mixed app-theme styles; the mixer drawer no longer shows a duplicated "Track EQ" header, and fader drags announce their value to screen readers.
- Video Editor: every content browser has search (shapes, timers, and text templates join effects, stickers, backgrounds, and scenes), and the scrub fields across color, transform, crop, and playback share one numeric-scrub control with PageUp/PageDown and Home/End keyboard support, unit suffixes, and display scaling. Speech cleanup, transitions, text motion, motion presets, local music, and settings sliders use the shared rows, and the Image Editor's color sliders use them instead of a private component.
- Editors and start pages: the storage destination choice now reads "OpenPost cloud" / "This device" instead of the past-tense status strings; the Recorder keeps the toggle visible and labeled while recording.
- Quick Cut: panels use the shared editor disclosure and scrub controls, the empty state says to open a video (there is no create action), and playback shortcuts plus Escape keep working in repurpose mode.
- Image Editor: the tablet tool rail now behaves like the desktop rail (click activates the remembered variant; menus open on repeat click and arrow keys), the page strip is resizable with a stable reset, and touch targets meet the 44px minimum.
- Image Editor: properties sliders (opacity, rotation, curve, adjustments, lens) share the standard editor slider row with typed and scrubbable values.
- Image Editor: Color workspace adjustment and wheel-ring controls use the standard editor slider row (one label, track, value field, and reset line), keeping the mixed-value placeholder, reset buttons, and 0-100 display scale.
- Composer and workspace copy now use the product terms consistently: "variant" instead of "rendition" or "account versions", and "account" instead of "channel" for connectable destinations.
- Message catalog: trailing "..." normalized to "…", labels no longer end with periods, and the video editor agent error prefix no longer apologizes. Broken machine-generated Quick Cut translations ("Cut in", "Cut export" shown as literal text in French, Portuguese, Spanish, German, and Japanese) are replaced with correct translations, and Quick Cut strings that silently dropped their second sentence are restored across nine locales.
- Posts and Media share one search control and the same tabbed filter chrome; status and delta colors follow semantic theme tokens.
- Mobile: Media tab shows the standard full-page error state on first-load failure, More drill-ins use the native stack header, empty states fall back to a fitting icon, and the media placeholder and drawer scrim follow the theme.
- Public site: one heading system and section rhythm across marketing pages, shared FAQ keyboard focus, dropzone drag feedback, and limits derived from the actual configured size.

### Added

- Read and answer dev/null comments and nested replies from Inbox using existing SSH connections.
- Add an automatic first comment to dev/null posts.
- Instagram destinations now enforce Meta's 1000-character alt-text maximum on image posts, including carousel image children. Scheduling, publishing, and API or MCP submissions that project longer alt text onto an Instagram image destination fail readiness and publish validation with a clear message instead of silently truncating. Alt text on Reels, Stories, and video carousel children is never sent to Meta and stays unvalidated. The Instagram destination settings dialog caps the alt-text input at the limit and shows the provider hint; the media library and other destinations keep accepting longer descriptions.
- Instagram connections through Facebook Login now support Meta's Unified Login for newly created Meta apps: provider app entries accept a `config_id`, and the consent dialog is built from the Facebook Login for Business configuration instead of explicit scopes. Apps created before Meta's change keep working unchanged; end-to-end verification against a fresh Meta app is tracked separately (#495).

### Improved

- Run development servers from multiple checkouts with separate local URLs, ports, databases, and media.

## [7.35.4] - 2026-10-30

### Fixed

- Instagram Story publishing omits the unsupported `alt_text` parameter and records a rejected media container as a definite failure with the provider error visible, instead of leaving the publication processing until reconciliation expires.
- Resuming an Instagram Story create checkpoint now retries container creation when Meta never returned a container id.
- `openpost publication create --content-profile story` no longer writes a `post_type` setting that server validation rejects.
- Release recording now removes the changelog entries that shipped with the tag instead of repeating them in every later release, while keeping entries added after the tag.

## [7.35.3] - 2026-10-30

### Fixed

- Self-hosted instance administrators can record certification evidence for Telegram bot publishing. Recording derived the expected contract from the managed-production flag, while readiness decisions and the certification context derived it from the provider's mandatory certification policy, so every Telegram, Pinterest and Google Business Profile evidence append on a self-hosted instance was rejected with "provider readiness evidence was rejected". Both paths now share one contract derivation.

## [7.35.2] - 2026-10-30

### Fixed

- Prevent a delayed GitHub run status from failing release CI coordination. Retry pending tag status briefly and retain main CI when tag liveness cannot be confirmed, while keeping full release qualification required.
- Restore public site delivery after CI reruns retain an earlier successful public build, while keeping artifacts tied to their original successful execution.
- Self-hosted instance administrators can record certification evidence for Telegram bot publishing. Recording derived the expected contract from the managed-production flag, while readiness decisions and the certification context derived it from the provider's mandatory certification policy, so every Telegram, Pinterest and Google Business Profile evidence append on a self-hosted instance was rejected with "provider readiness evidence was rejected". Both paths now share one contract derivation.

## [7.35.1] - 2026-10-30

### Fixed

- Fixed posts being blocked by a `caption_mentions is not supported` error even without mentions. Caption reset markers and authored caption metadata no longer count as unsupported provider settings, and null settings no longer block publishing.
- Keep Instagram connection choices and other multiline actions readable at desktop and touch sizes, with their labels, descriptions, and setup notices inside the button.
- Restore LinkedIn Page follower and post analytics with current follower parameters and correctly encoded API requests.
- Keep browser worker source maps private and verify their upload before frontend packaging.
- AI draft workflows preserve complete writing instructions separately from the short outcome, so release-post instructions longer than 200 characters no longer fail before generation.
- Self-hosted instance administrators can record certification evidence for Telegram bot publishing. Recording derived the expected contract from the managed-production flag, while readiness decisions and the certification context derived it from the provider's mandatory certification policy, so every Telegram, Pinterest and Google Business Profile evidence append on a self-hosted instance was rejected with "provider readiness evidence was rejected". Both paths now share one contract derivation.

### Added

- Analytics now combines supported post impressions and video views into an inspectable Visibility total, with the same calculations, account performance and ranked posts on web and mobile.
- Evidence-backed next actions identify strong posts to build on and connections needing attention. Suggestions use stored results and each account's own history.
- dev/null analytics now collects public follower, following, and commit counts, plus stars and replies on published commits. Missing counters remain unavailable, and views are not reported. Profile refresh also recognizes the current public API handle field.

### Changed

- Analytics distinguishes posts from their published destination outputs, adds month-to-date and last-month ranges, and includes Visibility in exports while keeping original provider metrics available.
- Automated repository updates require the OpenPost bot identity. Changelog-only main pushes skip duplicate GitHub CI while the public changelog continues deploying; release recording and fragment cleanup remain one commit.

### Improved

- Balance application browser test shards using recorded durations, retain marketing test timings, and avoid unused browser downloads in application test jobs.

### CI/CD

- Deploy verified public-site artifacts with retained rollback bytes and coordinate duplicate release qualification.
- Build marketing and documentation through one task graph and reuse verified generated documentation inputs.
- Process private browser source maps without uploading build-only server symbols for static web and marketing builds.

## [7.34.2] - 2026-10-29

### Fixed

- Releases can run from an exact published-main snapshot when another worktree owns the local main branch, while still rejecting other branches and unpublished detached revisions.
- Self-hosted instance administrators can record certification evidence for Telegram bot publishing. Recording derived the expected contract from the managed-production flag, while readiness decisions and the certification context derived it from the provider's mandatory certification policy, so every Telegram, Pinterest and Google Business Profile evidence append on a self-hosted instance was rejected with "provider readiness evidence was rejected". Both paths now share one contract derivation.

## [7.34.1] - 2026-10-29

### Fixed

- Show LinkedIn organization Page logos when choosing accounts and refreshing connected profiles, including the required image URN encoding.
- Self-hosted instance administrators can record certification evidence for Telegram bot publishing. Recording derived the expected contract from the managed-production flag, while readiness decisions and the certification context derived it from the provider's mandatory certification policy, so every Telegram, Pinterest and Google Business Profile evidence append on a self-hosted instance was rejected with "provider readiness evidence was rejected". Both paths now share one contract derivation.

### Changed

- Releases keep unchanged Android, CLI, SDK and n8n downloads on their existing versions, with verified links in the release notes. App browser checks prepare earlier, and Android builds reuse Gradle and native compiler caches.

## [7.34.0] - 2026-10-29

### Fixed

- Keep the Image Editor Alt-drag origin ghost above the page background and behind its multi-selection, including while animated layers re-sync.
- Keep a newly applied Image Editor page background behind the layers that already exist instead of placing it above them until reload.
- Keep a newly added Image Editor layer above a selected layer that belongs to a group, and draw the layer-tree drop line below an expanded group's full subtree.
- Anchor Image Editor range selection at a newly added layer so the next shift-click starts from the new layer instead of the previous selection.
- Insert Video Editor shapes, timers, Motion generated layers, and saved library text overlays above occupied video tracks instead of hiding them behind existing clips.
- Keep automatic Video Editor placement on visible tracks, and let media and nested sequences share a track with non-exclusive adjustment layers and transform controllers.
- Scene insertion and regular Video Editor adjustment layers now choose visible tracks and use the same non-exclusive occupancy rule as other placement paths.
- Avoid duplicate default Video Editor track names when a matching track is hidden and source insert creates a new visible track.
- Self-hosted instance administrators can record certification evidence for Telegram bot publishing. Recording derived the expected contract from the managed-production flag, while readiness decisions and the certification context derived it from the provider's mandatory certification policy, so every Telegram, Pinterest and Google Business Profile evidence append on a self-hosted instance was rejected with "provider readiness evidence was rejected". Both paths now share one contract derivation.

### Changed

- Run affected checks on main and pull requests while keeping complete release qualification on tags and nightly runs. Separate mobile source feedback from Android packaging and preserve production release gates.
- Select shared package consumers through declared dependencies, avoid unrelated public-site builds, and retain browser test timing reports for regression and selection audits.
- Check unpushed changes locally before releases; retain full local rehearsal as an explicit command.

### Added

- LinkedIn Community Management authentication uses the approved Profile API and individual Page lookups for Development Tier integrations. Self-hosted installations retain OpenID Connect as the default and can opt into Community Management with `OPENPOST_LINKEDIN_AUTH_MODE=community_management`.

## [7.33.0] - 2026-10-29

### Fixed

- Self-hosted instance administrators can record certification evidence for Telegram bot publishing. Recording derived the expected contract from the managed-production flag, while readiness decisions and the certification context derived it from the provider's mandatory certification policy, so every Telegram, Pinterest and Google Business Profile evidence append on a self-hosted instance was rejected with "provider readiness evidence was rejected". Both paths now share one contract derivation.

### Changed

- Make long account lists searchable and responsive across the composer, Social Sets, workflows, repost settings, analytics exports, and native destination selection. Keep selection controls reachable and preserve hidden selections while filtering.
- Label creation-menu actions New image and New video, and keep the sidebar arrow button square.

## [7.32.2] - 2026-10-28

### Fixed

- The native Ideate flow now chooses destinations through the same shared destination chooser as the post composer: the same `Social Set` drawer title, checkbox rows with account avatars and platform labels, default-first set chips, shared loading, offline and error states, a `Done` action that stays disabled until a destination is selected, and one summary label format. Set members whose account is gone stay visible as explicit, removable rows instead of being silently dropped, and the build request still sends only publishable ids in the order chosen.
- Image Editor tool shortcuts work on non-Latin keyboard layouts while preserving Latin layout mappings, text entry, IME composition and browser shortcuts.
- Prepare translations once per component-browser shard instead of repeating compilation in every isolated test process.
- Run local type, policy, lint and test checks before release pushes, keep the candidate revision fixed, and resume existing tags after main advances. Report local preparation separately from remote CI and deployment.
- Bound CI browser/media setup and report canceled job steps and timeout annotations with recovery on the same revision.
- Reuse public-site build-test results with their declared inputs, run the suite once per check, and keep documentation builds on their committed external-source snapshot.
- Keep shared UI builds ahead of both web and marketing type checks in one dependency graph.
- Keep valid sessions signed in when a save requires reauthentication; clear the session only when the server explicitly rejects its credential.
- Prevent disabled editor knobs from committing keyboard edits while they retain focus.
- Handle Quick Cut cancellation after output starts without leaking an unhandled rejection.
- Facebook and Instagram direct messages keep their sent time. Graph returns `created_time` and `updated_time` with an offset without a colon (`+0000`), which the messaging adapters rejected, so collected messages were stored in the year 1: conversations showed year 1 as their last activity and no reply window was recorded.
- Instagram and Facebook direct messages that share a post or reel, reply to a story, mention the account in a story, or attach an image without a declared type no longer appear empty in the Inbox. The Meta messaging adapters did not request the `shares` and `story` message fields, read image attachments from `image_data.src`, and ignored the story on a story reply delivered by webhook. These messages now show a link to the shared content.
- Posts and threads no longer reject authored mention metadata as an unsupported provider setting, including after clearing selected mentions. This fixes Bluesky, Mastodon, LinkedIn, and other destinations carrying empty mention metadata. Selected mentions still require a matching network and account authority.
- Bound local task steps and CI jobs so a hung build or a missing binary fails in minutes instead of blocking a run for hours.
- Stop every process in a timed-out task step, not only the direct command, and keep a changelog entry beside a documentation change from enabling the complete CI matrix.
- Facebook comments keep an attached photo, video, or link, and Threads replies keep their own image, video, or audio, so the Inbox shows the attachment instead of text only.
- Preserve composer appearance, text and editing behavior after the mention editor migration. Pointer editing stays free of outlines while keyboard focus remains visible. Mention suggestions stay within phone viewports. Empty or failed searches allow caret movement, Mac editing shortcuts work, single-post saves retain annotations and whitespace, description edits clear removed identities, and native readiness reflects later thread edits.
- Direct messages the social network cannot describe show a short explanation instead of an empty bubble.
- Collected direct messages that were stored without content keep their text and attachments once the provider describes them again, instead of staying blank because the remote message already existed. Only blank, not deleted messages change, and a repair does not notify.
- Threads mentions keep their activity time. Graph and Threads return offsets without a colon (`2026-10-24T10:00:00+0000`), and provider timestamps now share one parser that accepts every layout the providers send.
- Keep the Image Editor stable when merging or flattening animated layers.
- Preserve source text and selected mentions when editing or resetting joined video captions.
- Update Go HTML and JOSE dependencies to address reported security vulnerabilities.
- Include required model assets in public-site CI checks and isolate the file-watcher regression probe from dependency scanning.
- Retain hidden discovery files when reusing public-site CI artifacts, and update the patched query-string dependency. Keep the unpatched deepmerge advisory confined to the reviewed development graph, with checks against dependency drift and runtime imports.
- Prebundle GIF encoding before component tests so dependency discovery cannot reload an active test runner.
- Isolate route tests from media component tests in bounded browser sessions.
- Self-hosted instance administrators can record certification evidence for Telegram bot publishing. Recording derived the expected contract from the managed-production flag, while readiness decisions and the certification context derived it from the provider's mandatory certification policy, so every Telegram, Pinterest and Google Business Profile evidence append on a self-hosted instance was rejected with "provider readiness evidence was rejected". Both paths now share one contract derivation.

### Added

- Image Editor can import animated GIF layers, preview playback, select, duplicate and delete frames, edit timing and looping, and export the composed design as GIF. Editable projects retain the original GIF and frame decisions. Decoding and encoding run in bounded, cancellable browser workers.
- Image Editor offers reversible anamorphic flare, starburst, mist, prism and shaped bokeh effects derived from image highlights, with strength, threshold, size and direction controls and matching canvas/export rendering.
- Build comment campaigns in Workflows with post or Reel targeting, included and excluded keywords, reply priority, and daily run limits.
- Send a saved Instagram private reply when someone requests a resource, then optionally acknowledge it publicly after Instagram accepts the message. Saved responses work without AI.
- Prepare or automatically send AI replies from approved product information, review and edit replies in Inbox, and hand off questions that need a person.
- Inspect reply delivery and stop pending automatic replies from Inbox or the workflow. Repeated events and matching rules do not duplicate sends, and private campaigns send once per person per post.
- Save reusable Workspace mentions and insert them with @ from the shared composer. Each saved mention has its own network text or supported native identity. Each insertion keeps its mappings, so editing or deleting the library entry leaves existing posts unchanged.

### Changed

- Reduce component-test loading overhead while preserving real translations, file isolation and coverage runs.
- Remove verified duplicate test execution and unused test-only code, strengthen weak assertions, and document checks that future tests must protect.
- Add local checks for affected owners with explicit omitted gates and a full-preflight fallback for shared or uncertain changes.
- Check formatting before costly preflight generation and builds.
- Avoid package version increases for excluded test-only edits while rejecting compiled tests in npm payloads.
- Instagram comment webhooks can collect comments on media published outside OpenPost, using the receiving account's current authorization.
- Run the public artifact contract in a dedicated CI job, reuse the docs and marketing artifacts that job needs, persist the local Turbo cache across jobs, and keep changelog-only pull requests out of the full matrix.
- The composer keeps image restore out of the main flow: "Use original image" now lives in each destination's three-dots menu instead of floating under the post editor, and restoring a shared image from a destination tab still replaces that attachment for every account while keeping per-account settings, alt text, and captions intact.

### Operator notes

- Comment campaigns require account comment permissions and collection. Instagram private replies require a professional account and provider-approved access. External Instagram media require the comments webhook. This release does not provision Meta app approval or subscriptions.
- Apply migration 175 before running new web and worker binaries. Pause comment workflows and stop pending automatic replies before downgrading; retain the added receipts and opt-out records.

## [7.31.1] - 2026-10-26

### Added

- Instance administrators can download a full backup of a self-hosted instance and restore it from **Settings → Instance → Backup and restore**. The backup is one ZIP file with a consistent snapshot of the SQLite database and every uploaded media file. A restore is checked first, applied on the next start only after explicit confirmation, and keeps the replaced data as a restore point that can be deleted from the same page. Exports protect local media against concurrent deletion; interrupted restores recover from a durable journal without consuming their staged input. Backups need the default SQLite database, local media storage, and a single server process; the encryption key is not included and must match.

### Fixed

- Keep release image-index publication running after successful image builds when proven artifacts replace upstream build jobs.

## [7.30.4] - 2026-10-25

### Added

- Analytics now offers last-year, all-time, and custom date ranges, with matching exports and mobile date controls. Older published posts retain their original dates and can be inspected without changing their publication history.

### Fixed

- Appearance settings only show a loading indicator for the selected tab.

## [7.29.4] - 2026-10-24

### Fixed

- LinkedIn text posts and root-plus-comment posts accept inherited and custom links without changing the selected format. X quotes containing a link retain the quote access check instead of reporting an unsupported setting.
- Links no longer block X, Threads, Mastodon, or Pixelfed threads. Pixelfed also accepts URL text alongside media and generated text cards.
- Threads keeps links in the caption when a text or GIF attachment is selected, rather than adding a conflicting link card. Explicit conflicting cards still require correction.
- Keep connected-account profile pictures in OpenPost storage so Facebook, Instagram, Threads, and other provider image links cannot expire underneath them. New connections and reconnects save pictures locally, and Refresh profile repairs existing expired pictures without reconnecting the account. Failed downloads preserve the previous picture.
- Add, remove, and edit image alt text from account previews, including Stories, carousel images, and attachments beyond a preview's visible limit. Account changes preserve shared images and thread segments.
- Keep image descriptions, tags, and focal points when preparing or restoring images. Editing image settings creates an account variant without changing its text.
- Show readable image size limits and a direct media editing action when reviewing publishing issues.
- Text posts with a link in them publish to Threads, Mastodon and other providers that take a native link again. Publish checks rejected the link the composer had attached with "url is not supported for Threads post" (or Mastodon post), so posts without media that contained a URL were blocked.
- Preserve native LinkedIn hashtags while keeping URLs, ordinary hash characters, and user-supplied markup safely escaped.
- Respect Mastodon instance image byte and pixel limits during capability validation and image preparation.
- Avoid oversized intermediate images when creating previews of very narrow or tall media, including fitted images and text-card avatars.
- The TypeScript SDK reports its installed package version in HTTP request headers.
- Plain-text clients retain unchanged selected mentions and safely remap surrounding edits. Ambiguous edits fail atomically, and publication revisions include identity changes.
- Canonical-only edits refresh inherited destination text while keeping independent legacy variants. Structured CLI creation retains every source when a destination joins a thread.
- Added web and native mention editors with keyboard suggestions, stable selections, structured copying, undo and exact thread text. Updated API, CLI, MCP, SDK and n8n contracts, plus authoring guides.
- Native AI assist keeps generated destination text in the fields people review, and rendition summaries mirror their first saved output.
- Show a visible keyboard focus indicator on tab panels, including appearance settings.
- Keep keyboard focus on the correct thread part after reordering post editors.
- Explain exhausted YouTube daily upload quotas and ask users to reschedule instead of repeatedly retrying them as short-term rate limits.

### Added

- Optimize PNG attachments automatically in the web composer without quality loss. Fit oversized images for one account when resizing or quality reduction is needed, while retaining the original.
- Mark all matching Inbox comments read across every page on web, mobile, and the API. The action respects the current filters and shared Workspace read state.
- Collect incoming Bluesky, Mastodon and Threads mentions independently of posts created in OpenPost. Collect Google Business reviews, including anonymous and rating-only reviews, with durable pagination and account permission checks.
- Google Business owner replies use durable, serialized operations and expose moderation state separately from submission acceptance. Review collection preserves existing Inbox read and archive state.
- Web, mobile, API, CLI, SDK and MCP expose incoming mentions and reviews with matching filters, shared read state and inspectable action receipts. Mobile can explicitly select a fitted image copy for one account without replacing the original.
- Fit images to connected destination limits through the API and MCP, using the same server operation as the composer. Each ready copy retains its original and must be selected explicitly. Animated images are rejected instead of flattened.
- Selected people and company mentions carry stable provider identities through publication segments, destination versions and joined threads. HTTP, MCP and typed contracts support the same UTF-8 byte annotations and account-scoped lookup for Bluesky, Mastodon and LinkedIn company pages.

### Security

- Update Echo to v4.16.1 for fixes to WebSocket proxy handling and bounded request-body middleware.
- Update the application's Zod validation dependency to 4.6.7. Check the remaining legacy toolchain dependencies and unused SvelteKit APIs before admitting their advisory exceptions in release audits.
- Update Undici and serialize-javascript in the build toolchain for newly disclosed denial-of-service, integrity-check and serialization issues. Re-review the dependency admission while retaining its exact lockfile and editor-boundary checks.

### Changed

- Update the pinned SEO audit toolkit to v2.5.0, including bounded fetches, browser request isolation, and hardened Google OAuth handling.
- Social account connection choices show mainstream networks first, with smaller networks later and dev/null last in the built-in provider list.
- Explain TikTok Direct Post approval restrictions in self-hosting guides and the provider app form, including internal-use ineligibility and private-only posting before audit.

## [7.27.2] - 2026-10-22

### Fixed

- Give generated Paraglide output a single writer: marketing no longer regenerates `apps/web/src/lib/paraglide`, web's Vite plugin passes the same options as `generate:i18n`, and `check-i18n` fails when the two drift apart. The web locale strategy keeps `preferredLanguage`, so first-time visitors still get `Accept-Language` detection.
- Generate translation declarations without the upstream TypeScript emit that dominates `check -- frontend-marketing` on the full catalog. `generate:i18n` and the Vite plugin now share the fast declarations in `scripts/paraglide-declarations.mjs`; typed message inputs, locale options, and plural variants are unchanged.
- Show the destination account photo on delivery cards, publication history rows, and workflow approval rows from the server-projected destination identity, with the platform badge preserved. Destinations whose account is unavailable retain their delivery details with a platform fallback.
- Preserve the recorder's observed system-audio status when a screen recording contains microphone audio. An encoded audio track no longer implies that system sound was shared.
- Message retries retain one operation identity, outbound echoes converge with queued sends, and uncertain provider outcomes remain inspectable.
- New incoming messages reopen archived conversations, unread controls retain a visible indicator, and replies dispatch independently of slow media jobs.
- Mobile Inbox uses quieter filters, compact conversation rows, grouped timestamps and smaller moderation controls. Swipe to archive with Undo keeps the list focused on conversations.
- Inbox rows announce their latest message or comment text to screen readers, not just names and read state.
- Outlined native text fields retain their bottom border with the theme's original subtle color.
- X messaging now shares durable REST quota admission across OAuth1 and OAuth2 and rejects send responses that lack a message ID.
- Animated memes honor the requested output height, matching static meme rendering.
- Prepare the application TypeScript configuration before marketing builds import shared application modules, so fresh checkouts build reliably without regenerating application translations.
- Keep images added to a post sharp. The composer tile showed the small library thumbnail stretched across the editor column; it now shows the original image and uses the thumbnail only as a fallback.
- Let Ideate find topic ideas for every supported publishing platform, including Social Sets with more than five platforms.
- Reattach files from the media library and restore removed attachments after a reload, including temporary files. Preserve each attachment's publishing permission.
- Discard topic-search results when the idea, accounts, or voice has changed during the search.
- Show the media library grid at the 400px thumbnail tier and the inspector and approval preview at the original image, so large previews are no longer stretched from a 150px square crop.
- Keep saved text-card images visible when a publication stores only sparse card settings, instead of losing them after a save.
- Clear the media picker grid when the workspace changes, so another workspace's media cannot be selected while the new list loads.
- Restore the Quick Cut cloud-conflict heading, so the notice is reachable by heading navigation again.
- Save edited attachment alt text on destination media rows that already exist in the native composer.
- Request the 400px tier for the native draft attachment thumbnails instead of each full original.
- Keep the media conversion limits out of the marketing tool route bundle, so tool pages no longer load the conversion engine before hydration.
- Render saved memes at 1080px so the composer and social feeds no longer upscale the 600px preview size; animated GIFs keep 600px to bound their size.
- Import the original Pixabay photo when available, then the 1920px full HD and 1280px large copies, and report the delivered file's dimensions and media type.
- Encode thumbnails as transparent PNG for uploads with alpha and serve the matching content type, so transparent images no longer get a black background.
- Stop stretching extension screenshots beyond their captured width.
- Show image tiles in the media picker at the 400px thumbnail tier instead of upscaling the 150px one.
- Keep generated text card footers clear of the last line of body copy. Long posts no longer draw the page arrow into the text on full pages.

### Added

- Mobile Inbox with separate Chats and Comments, existing-chat replies, account filters, search, archive recovery, saved drafts, public thread context, and safe retry receipts.
- Native Posts, Inbox, Analytics, Media and More navigation, with Calendar and Queue retained under Posts.
- Foreground Inbox updates shared by web and mobile, incremental Bluesky chat logs, signed Meta message intake, leased Mastodon streams, and lazy network message history.
- Separate X OAuth2 authorization for legacy direct messages, preserving OAuth1 publishing, with signed event receipts and explicit operator budget controls for paid X Activity subscriptions.

### Security

- Update DOMPurify and the documentation framework to patched releases covering the latest upstream security advisories.

### Changed

- Add FeedHive to the "best social media tools for solo founders" guide with its verified plan limits, agent access, and pricing source.
- Simplify the Ideate dialog with attachment previews, clearer topic-search controls, and grouped generation actions.

## [7.26.0] - 2026-10-22

### Added

- Export Analytics from the web app as CSV, Excel with charts, or JSON. Choose the timezone, group rows by post, day, week, month, platform, or account, filter platforms and metrics, and pick which table to download. Unmeasured provider metrics stay empty instead of becoming zero. The same export is available at `GET /analytics/export`.
- Select individual connected accounts using their avatar, platform, and handle. Every exported table respects the selection; missing measurements stay empty, and grouped reports exclude averages and reporting-period values that cannot be summed by publication date.
- Notify the people who can approve when a workflow parks a draft for approval, and notify them and the author when that wait expires. Both transitions were silent before: a draft could sit in the approval queue, and later disappear from it, without anyone being told. The notification links straight to the waiting run, which now opens on that run. The audience is the roles that satisfy the approve level — administrators and clients — derived from the access matrix rather than restated, so a client, who can decide an approval without being able to administer the workspace, is told about the wait that is theirs to resolve. The author is skipped when others can decide, and told when nobody else can.
- Remind the approvers three days before a wait expires. An expiry notice alone arrives thirty days after anyone last thought about the draft, which is too late to act on; the reminder is the only notice that arrives while the reader can still do something about it.
- Resolve the approval notices once the wait is decided. Approving or cancelling left every other approver holding an item that said "waiting for your approval" with a button that answered with an error; the row now keeps its place in the history but stops claiming something untrue.
- Russian interface language, selected from preferences or the browser language, including localized number and date formatting and offline recovery.

### Fixed

- Remove the impressions summary from web and mobile Analytics, and stop the web page from scrolling into empty space below its content.
- Emit approval notifications after the transaction that changes the run, not inside it. A failed notification write used to roll the park back: a recipient whose stored preferences would not decode, or a workspace lookup that found no row, left the run behind its lease, so the sweep re-enqueued it and the step replayed and failed again — a loop in which the run never parked. Notification failures are now logged and the run keeps its state.
- Expire stale approvals per run instead of per batch. `expireApprovals` returned on the first error, so one run that could not be expired stopped every other wait in the batch from expiring, once a minute.
- Restore the revision to the expiry compare-and-set. The guard had been narrowed to the state alone, which still yields one winner but no longer matches the contract that a writer only replaces the row it read.
- Carry the workspace in the notification link. The run inspector resolves a run against the workspace the viewer is in, so an approver arriving from another workspace landed on an empty inspector.
- Read the deep link reactively. The requested run was captured once at mount, so clicking a second approval notification while the page was already open did nothing.
- Persist approval notification intents with the run transition and retry delivery through database jobs. Recheck the current run and recipient permissions under the workspace fence, so delayed requests cannot reopen decided waits.
- Visit every eligible reminder batch, resolve notices for their original recipients after role changes, preserve read timestamps, and remove obsolete review actions from history. Post links open the post detail directly.
- Point the npm CLI installer to the current release so new installs receive the patched Go toolchain.
- A capability cache write failure no longer marks a verified destination as incompatible.
- Text-card projection no longer rewrites caller-owned segments, which would race when destinations resolve together.
- Keep images added to a post sharp. The composer tile showed the small library thumbnail stretched across the editor column; it now shows the original image and uses the thumbnail only as a fallback.
- Explain which stage of a social account connection failed and preserve safe provider error codes and trace IDs in Settings and server logs, without exposing tokens or raw provider responses. (#459)
- Accept a single wrapped Instagram direct-login profile and keep its professional account ID separate from the authorization subject. Preserve selected destination IDs when saving connections for every provider.
- Show the media library grid at the 400px thumbnail tier and the inspector and approval preview at the original image, so large previews are no longer stretched from a 150px square crop.
- Keep saved text-card images visible when a publication stores only sparse card settings, instead of losing them after a save.
- Clear the media picker grid when the workspace changes, so another workspace's media cannot be selected while the new list loads.
- Restore the Quick Cut cloud-conflict heading, so the notice is reachable by heading navigation again.
- Save edited attachment alt text on destination media rows that already exist in the native composer.
- Request the 400px tier for the native draft attachment thumbnails instead of each full original.
- Keep the media conversion limits out of the marketing tool route bundle, so tool pages no longer load the conversion engine before hydration.
- Render saved memes at 1080px so the composer and social feeds no longer upscale the 600px preview size; animated GIFs keep 600px to bound their size.
- Import the original Pixabay photo when available, then the 1920px full HD and 1280px large copies, and report the delivered file's dimensions and media type.
- Encode thumbnails as transparent PNG for uploads with alpha and serve the matching content type, so transparent images no longer get a black background.
- Stop stretching extension screenshots beyond their captured width.
- Show image tiles in the media picker at the 400px thumbnail tier instead of upscaling the 150px one.
- Update the Vitest mocker and URI parsing dependencies to their patched releases.
- Keep generated text card footers clear of the last line of body copy. Long posts no longer draw the page arrow into the text on full pages.

### Changed

- Collapse the two approval notification topics into one `workflow_approval` topic with three states. The preferences page offered two switches for one mechanism, and neither described what actually happened.
- Composer destination checks keep the previous readiness answer usable while a refresh runs. Readiness warnings and publish actions no longer disappear and reappear during ordinary typing, and submitting still resolves accuracy first.
- Required destination pickers for multiple accounts now load together instead of one account at a time, and one account's option request can no longer discard another account's result.
- Capability resolution no longer cancels the in-flight request immediately while typing, so completed provider work can populate the capability cache.
- Capability resolution sends per-account segment overrides only for accounts that actually customize text, media, alt text, a poll, or an AI attachment requirement.
- Destination capability resolution runs a bounded number of accounts in parallel, preserving response order and the first error in request order.
- One resolve request now shares provider-scoped readiness facts across destinations and operations, caches the capability catalog, and reuses certification digests for canonical capabilities.
- Provider capability cache keys follow the inputs each adapter declares, so unrelated destination settings no longer re-fetch provider state. Entries are bounded.
- Load camera, stock, and upload tools when the upload dialog opens, keeping Media browsing within its JavaScript budget.
- Remove the duplicate Send feedback entry from the profile menu; Help & feedback remains.

## [7.23.0] - 2026-10-20

### Added

- Connect Instagram Business and Creator accounts directly without a Facebook Page, or choose the existing Facebook Login connection. Instance administrators can configure both methods independently. The connection dialog explains their requirements and availability.
- Connect dev/null accounts with an SSH private key and publish commits, replies, and image posts from OpenPost. Publishing signs each commit with the key on your GitHub account, exactly like the official dev/null commit script. New dev/null accounts need approval before posts go public, and dev/null allows 10 commits a minute.
- Render account and workspace identity in the mobile app, including avatars and labels on drafts, the composer, analytics, and media previews.
- Show per-destination publishing readiness in the mobile composer before publishing.
- Publish the enforced media upload limits from the server and validate mobile attachments against them, with the limits guide generated from the same constants.

### Changed

- Give every account picker one shared row and one select-all header: account checkboxes are now named for the account (readiness issues stay linked as descriptions instead of changing the name), and partial destination selections show an indeterminate state. Selection contracts are unchanged.
- Load mobile media previews as thumbnails and show a placeholder when a preview cannot be loaded.
- Derive marketing tool limits and provider capability claims from the same catalogues the product enforces.

### Fixed

- Ellipsize long account names and handles on delivered Instagram and Pixelfed text cards instead of clipping them mid-word with no ellipsis, matching the preview. Existing cards re-render on the next save.
- Fixed a startup crash when publish-now jobs were pending at restart. Authorization recovery now compares timestamps with the original receipt at database precision, preserving retry dispatch times and interrupted provider operations. Jobs with invalid authorization are failed individually instead of blocking startup. No manual database edits are needed for valid pending jobs. (#455)
- Restore the desktop sidebar's compact spacing: the planner calendar, drafts, and footer navigation sit at their original 8px inset instead of the doubled paddings introduced with the sidebar planning change.
- Open a workflow step's inspector on the first node click instead of sometimes requiring a second click.
- Recover LinkedIn Organization Page lookups when the provider rejects optional profile projections.
- Save mobile posts whose destination account was disconnected.
- Show the planned time in the web publication detail header.
- Key text-card previews by account identity and retry failed avatars, and derive the avatar placeholder from the card colour.
- Name Google Business and fediverse software correctly, and align the mobile and web handle rules on one allowlist.
- Toggle both directions of the any-source checkbox in repost policies.
- Keep the calendar's all-accounts filter mode visible and show the account photo on calendar surfaces.
- Add referrer policy and lazy loading to preview avatars, and show the verified badge in the full-page preview.
- Render the Inbox counterpart avatar through the shared control and announce the selected account in the account filter label.
- Show the account photo in the workflow source-account picker.
- Accept videos up to the server limit on mobile and validate attachments by type.
- Derive the review fallback plan prices from the catalog.
- Honour reduced motion in every settings pending spinner.
- Keep destructive dialogs open while their action is pending.
- Show the account photo in consent and analytics account lists, and on delivery and history destination rows.
- Use content-shaped loading for media results and history.
- Bound provider response bodies through the shared read helper.
- Make the published SDK response types and the CLI's `--json` output match the served contract.
- Settle a mutation 401 in the API client instead of at each call site.
- Make the composer destination row match the control it renders.
- Derive the mobile analytics account filter from the authorized overview.

### Maintenance

- Prepare the Android package at 0.2.63 (65) for the mobile identity, readiness, and media-preview changes in this release.
- Consolidate shared web and native controls on one owner per concern, including the badge tone API, form field, section heading, overflow menu, empty state, inline notice, account row and select-all, async action button, clipboard helper, byte-size formatter, monogram rule, color picker and telemetry consent in `@openpost/ui`, and the editor media and audio primitives in `@openpost/editor-shared`.
- Route shared server behavior through one owner, including the Discord webhook sender, bounded avatar fetch, credentialed-redirect policy, settings-map coercion, server-side text counter, provider feature table, and text-card option values.
- Gate the hand-written SDK, CLI, and n8n surfaces against the served spec, and guard platform text limits and counting rules across TypeScript and Go.
- Restore README asset and screenshot refreshes, stabilize native gallery capture, and update the pinned Alpine image and GitHub Actions group.

## [7.22.9] - 2026-10-17

### Fixed

- Opening or editing generated mobile drafts no longer crashes when a destination segment has empty settings.
- Removed the duplicate Ideate shortcut from the mobile draft header. Ideate remains available beside quick capture.
- The bottom Ideate button opens the AI workspace even before you enter an idea, preserving the shortcut removed from the header.
- Drafts remain available in the desktop sidebar across Posts, Inbox, Analytics, Media, and other workspace pages. The list fills the available space and scrolls through all drafts.
- Changing pages or languages with sidebar drafts no longer causes background composer-import errors.

### Changed

- The sidebar calendar is visible by default, with workspace navigation below the drafts. Turn off Sidebar calendar in Preferences to use the compact layout. Existing saved choices are preserved.

## [7.22.4] - 2026-10-17

### Changed

- Keep Google provider authorization limited to the scopes OpenPost requests instead of merging unrelated grants from a reused OAuth client.

### Fixed

- Enforce verified Instagram collaborator and Trial Reel combinations before publishing, while preserving older Story drafts by omitting their unsupported collaborator values.
- Reject TikTok photo uploads whose shorter side exceeds 1080 pixels when stored dimensions are available.
- Recover from Instagram's exact media-container propagation delay without retrying the wider publication flow.
- Report actionable Instagram collaborator, first-comment, and video-limit failures without exposing provider response text.
- Collect regular Facebook video views through the supported metric without double-counting Reel plays.
- Explain YouTube thumbnail failures that require channel phone verification while preserving the already published video.

## [7.22.2] - 2026-10-16

### Fixed

- Publish video posts with a selected cover frame when MCP or API media settings are omitted, including existing posts with null settings.
- Record destination and post failures after publishing panics, preserving diagnostics and checking saved provider receipts before any retry.
- Allow deletion of failed posts when no delivery is active or unresolved.
- Handle null JSON objects in legacy messaging settings and legacy publication-job migration without panicking.
- Keep joined-source and inherited text-card attachment settings as objects when refreshing existing posts.
- Protect unsaved scheduled-post edits when navigating away from the composer.
- Connect and refresh LinkedIn Organization Pages when LinkedIn rejects optional profile projections.

### Maintenance

- Update compatible Expo SDK 57 patches and use the shared app icon for iOS validation.
- Refresh product screenshots and make automated screenshot and README asset refreshes more reliable.
- Document the sidebar-calendar browser preference and align navigation checks with the current post and workspace controls.
- Give the public-site determinism check enough time to build both sites twice and verify their complete outputs on CI.

### Added

- Browse posts in a masonry grid and use the draft gallery to search, select, and schedule drafts.
- Show or hide the sidebar calendar through personal preferences.

## [7.21.1] - 2026-10-14

### Added

- Italian interface translations, language selection, regional formatting, and offline recovery copy in the web app.

### Fixed

- Backup restore drills count the current Publication inventory and clean up their temporary database after failed restores.

### Maintenance

- Remove the README demo-maintenance note and the retired VitePress link-checking branch. Point the superseded composer proposal to the maintained Ideate and review contracts.
- Remove obsolete web dependency declarations after the shared UI extraction and keep theme-icon generator dependencies with repository tooling.

## [7.20.8] - 2026-10-14

### Fixed

- Facebook Reels and video Stories finish completed uploads before waiting for processing, and recognize already published videos from older checkpoints without sending finish again.
- Pending publications stay in progress without repeated failure events. Automatic provider reconciliation is bounded and retains unresolved receipts for manual checks.
- YouTube waits for confirmed processing before reporting a video published, and preserves provider schedules. X processing checks stop at media expiry and yield without repeating uploads.
- Preserve the first day's Analytics trend change when its previous measurement falls on the same UTC date as the selected range's start.
- Calendar week headers wrap long timezone names within their column, keeping the full name readable without overlapping the first day.
- Image Editor cancels exports and previews while document fonts are still loading. Multi-page exports continue when animation frames pause in a background tab, and export task yields remain cancellable.
- Curved text finishes reshaping after an intervening group edit and refreshes its stroke from the new glyphs, preserving the editing caret.
- Cancelling or closing the Image Editor reliably stops a pending magic scan. Cancelled previews cannot apply edits, and an older scan cannot hide a replacement scan's progress controls.
- Protect unsaved Quick Cut projects during failed downloads, offer a project backup before refreshing, and cancel pending imports and export continuations when leaving the editor.
- Keep late waveform results from a previous source out of the current Quick Cut timeline.
- Reject theme manifests with trailing JSON or malformed data so corrupt stored themes use the complete Workshop recovery theme.
- Imported video animation lanes are ordered at load time while retaining each keyframe's value, identity, easing, and preset attribution.
- Keep video upload editing actions visible on small screens. Cancel pending file reads and active edits cleanly, and prevent an older file's encoder check from changing the current file's crop controls.
- Refresh a workflow inspector when a newer run summary arrives before its first complete snapshot. Late list responses cannot make older run details appear current, including results recorded after cancellation.
- Restored Dependabot coverage for the server and Directus example Dockerfiles. Repository checks now reject stale automation paths and Docker dependency ignore rules.
- LinkedIn Organization Page connections no longer request member analytics permissions unless separately enabled with `OPENPOST_LINKEDIN_MEMBER_ANALYTICS_ENABLED=true` and approved by LinkedIn. Thanks to [@Heavyarms83](https://github.com/Heavyarms83) in [#335](https://github.com/getopenpost/openpost/pull/335).
- Updated native app dependencies to the compatible Expo 57.0.29 patch set while retaining the Swift compiler compatibility fix.
- Pending provider receipts continue reconciling when another destination has a longer rate-limit delay, without repeating an accepted write.
- Performance index migrations follow the already published security and client-review migrations, so upgrades and fresh installations apply without version collisions.

### Performance

- Read the latest stored Analytics measurements and pre-range trend baselines through a workspace-scoped rendition index, avoiding full-history transfers and repeated historical sorts. Preserve workspace and account filters, missing measurements, and insights across the complete filtered post inventory.
- Video Editor preview and export reuse the active sequence's item index when resolving transform parents, property links, and expressions. Large timelines no longer rebuild the complete lookup for each visible clip; paused edits continue to update immediately.
- Resolve built-in workspace themes from a catalogue validated once per server process. Requests copy only the selected theme, preserving independent manifests, custom-theme validation, and complete Workshop recovery.
- Calendar date ranges use an index on each post's actual calendar occurrence, avoiding scans and sorts over unrelated history. Authored schedules, published timestamps, workspace boundaries, and stable pagination retain their existing behavior.
- Calendar week view groups posts by their local hour once per data or timezone change, preserving daylight-saving transitions and existing post order while avoiding repeated time formatting for every grid cell.
- Filmstrip previews display decoded frames before JPEG cache encoding finishes. Replacing large filmstrips checks retained bitmaps once instead of repeatedly scanning every frame.
- Image Editor galleries render visible previews through the shared thumbnail queue instead of retaining a live editor canvas for every card. Recent local designs load cover-page media for browsing; opening a design still restores media for every page.
- Color adjustment gestures reuse layer lookups when checking nested group locks. Large grouped image selections update faster while keeping inherited locks and undo behavior.
- Video Editor history checks simple timeline settings, tracks, and markers before serializing clip and sequence data, avoiding that work when recording those edits. Full undo and redo snapshots remain intact.
- Accelerated the Image Editor's CPU color-grading fallback by reusing exact channel mappings and preparing color-wheel parameters once per render. Pixel rounding, effect order, alpha, and the GPU path are preserved.
- Image Editor keeps unchanged child artwork, masks, and stroke decorations when a group is hidden, locked, or renamed. Inherited visibility and editing controls still update immediately.
- Speed up Image Editor selection in deeply grouped artwork by indexing parent layers once per page update and stopping topmost selection at its first visible hit. Preserve group locking, inherited visibility, stacking order, and transparent-pixel selection.
- Video Editor reuses linked clip lookups and indexes occupied track boundaries when moving large selections, retaining synchronized audio, collision checks, locked tracks, and undo behavior.
- The Image Editor reads only the newest local designs needed for its recent-design list. Older document payloads stay in browser storage until needed, while load-more order and designs saved at the same time retain their existing behavior.
- Accelerated large Image Editor magic selections and fills with scanline traversal and worker execution that no longer pauses between progress updates. Scans use less temporary memory and retain the same pixel matching and connectivity rules.
- Media library usage summaries count distinct post references in the database instead of loading every matching post into the server. Reused media retains accurate usage and deletion protection with substantially less response processing and memory allocation.
- Video Editor playback prepares audio ownership, processing requirements, and transition handles when their inputs change. Frame updates reuse those bounds while keeping clip edits, mute changes, media readiness, and existing audio graphs responsive.
- Source audio waveforms reuse their sampled peaks and drawing during playback, redraw cleanly when the display scale changes, and discard results from previously selected sources.
- Reuse bounded color parsing results while validating theme contrast and editing palettes. Every manifest edit is still checked, including alpha compositing, focus visibility, and Dither texture contrast.
- Video Editor media and Color previews share thumbnail read and URL ownership. Pending reads survive clip moves without duplication, completed imports load their previews once, and removed or refreshed sources cannot publish outdated thumbnails.
- Video animation evaluation now finds scalar, vector, and color keyframe segments with binary search, improving playback and export evaluation for long or densely baked animation lanes.
- Video Editor, Quick Cut, and mobile project browsers now load lightweight Cloud Video Project summaries instead of complete timelines. Opening a project still loads its full document. Summary reads preserve Workspace permissions, Trash, editor-family filtering, and mutation refreshes; mobile clients retain compatibility with older self-hosted servers.
- Cloud Video Project, revision, and conflict reads validate and return stored documents directly, reducing response CPU time and temporary allocations while preserving the existing API schema. Stored numeric values no longer lose precision during response encoding.
- Load video inspection and editing code when a video is opened or edited, reducing the Media page's initial JavaScript download.
- Workflow validation discovers sample fields and branch-scoped variables once per edit, keeping larger sample payloads responsive while preserving variable visibility within each branch.

### Fixes

- Video Editor filmstrip eviction now releases decoded images and object URLs while preserving thumbnails still in use. Cache cleanup discards and releases pending thumbnail loads, preventing stale thumbnails from returning after cleanup.
- Source previews keep usable space in short panels and on phones. Audio waveforms remain visible while the source controls scroll, and the source name and touch-sized close button stay reachable.

### Improved

- Open image designs with many grouped layers faster by preparing group destinations when a layer menu opens.
- Open Quick Cut with less JavaScript by loading source inspection, waveforms, and export processing when needed.
- Load workflow history and connected accounts when their views need them, and pause hidden history polling. Keep navigation available during loading and offer retry controls for failed history requests.
- Build workflow diagram catalogues once per graph, and avoid validating run payloads for compact previews. Full editor and run canvases retain their validation warnings.
- Load workflow run cards without transferring every run's source data, inputs, and outputs. Opening a run retrieves its complete saved snapshot, with loading and retry feedback.

### Changed

- Existing installations using LinkedIn member analytics must set `OPENPOST_LINKEDIN_MEMBER_ANALYTICS_ENABLED=true` and restart OpenPost to retain collection after upgrading. The setting defaults to false, independently of Organization Page support. Reconnect accounts only if their existing authorization lacks `r_member_profileAnalytics` or `r_member_postAnalytics`. Stored metrics are preserved.

### Added

- Native clients can inspect submitted post versions and review history, then approve their assigned version or request changes. Review previews show destination accounts, segment titles, descriptions, provider settings, and first comments. Protected videos and audio play in the app; other attachments open through the device's file controls.
- Shared recovery pages give the app, public site, documentation, and native app a consistent route back to work, including offline recovery.
- Self-hosting documentation includes an UmbrelOS installation guide.

### Upgrade notes

- Android advances to version 0.2.59 (61). Database migrations 159 and 160 add analytics and calendar lookup indexes.

## [7.19.1] - 2026-10-13

### Added

- Invite clients to connect and reconnect social accounts and decide assigned approvals. Clients cannot author, publish, disconnect accounts, or administer the workspace.
- Workspace summaries expose `can_connect` and `can_approve` separately from editing rights, and the interface follows those capabilities.
- Client invitations open account connections after acceptance.
- Client-role support incorporates [PR #332](https://github.com/getopenpost/openpost/pull/332) by Digital Media Group.
- Create a source-backed series within Ideate, select concepts to generate, edit each post, and explicitly save selected drafts.
- Preview exact dates for selected drafts, then confirm them with safe partial retries and workspace-local timing.
- Send individual posts to a named client for required approval. Submitted versions and decisions remain inspectable, and content changes require another review.

### Changed

- Improved Ideate's four post alternatives to prioritize source-supported reader value, honest openings and payoffs, feasible media briefs, meaningful variety, and earned humor without inventing tutorial details or platform-performance claims.
- Web Ideate uses one resumable dialog from navigation and the composer. The old route opens that dialog. Ordinary solo-founder drafting and publishing remain unchanged.
- Scheduled usage is reserved atomically with delivery jobs across individual and batch scheduling.

### Upgrade notes

- Apply additive migration 158 and upgrade every publishing process before enabling `OPENPOST_CLIENT_REVIEWS_ENABLED`. Existing reviews remain enforced when new review admission is disabled. See `docs/development/client-reviews-and-series.md` for rollout and rollback instructions.

## [7.18.5] - 2026-10-13

### Fixed

- Upload production browser source maps for the app, website, and documentation so new error reports can show readable source locations.

## [7.18.4] - 2026-10-13

### Added

- Update the Privacy Policy to disclose separate native analytics consent.
- Add optional native app analytics with per-server consent, screen and device context, selected product actions, and sanitized JavaScript errors.
- Measure video project and export outcomes, documentation search and successful code copies, AI build outcomes, live Workflow successes and failures, hosted waitlist joins, and REST write responses.
- Create four complete posts from one idea, with native account previews, editable memes and screenshot templates, durable edits, reusable voice profiles, and explicit missing screenshot or demo requirements.
- Reuse configured Workflow decision models for bounded source and template checks, and route standalone meme suggestions through the complete semantic catalogue.
- Add native mobile Ideate with four compact options, context attachments, voice defaults, rendered visuals, resumable generation, and explicit draft selection.
- YouTube: per-post `publish_at` sets YouTube's public release time (`status.publishAt`) separately from OpenPost's upload schedule. It requires Private and an RFC 3339 timestamp with a timezone. Past times publish immediately.

### Fixed

- Preserve known public page paths on direct entry and reload, including mobile browsers, and keep unknown URLs and private route values out of analytics.
- Observe Huma server errors and terminal worker failures even when their status write fails. Count expired approvals and exhausted build jobs after their state change commits.
- Recover temporary analytics configuration and SDK download failures, prevent SDK faults from interrupting product actions, and discard queued events when consent or the signed-in user changes.
- Repair production PostHog reports, production URLs, internal/test exclusions, conversion goals, and Workspace-based activation measurement.
- Use the same author instructions, source evidence, voice profiles, and platform guidance throughout AI post planning, drafting, and review. Preserve explicitly requested post formats across destinations.
- Repair invalid AI output with the specific validation failure, and distinguish rejected reviews from generation timeouts in build diagnostics.
- Updated the browser extension pages for Feed Limiter and YouTube Localizer, added extension-specific privacy policies, and redirected the former X Timeline Blocker page to Feed Limiter.
- Keep public appearance controls disabled until the page is interactive so the first theme switch is not lost on a slow connection.
- YouTube: explicit No answers for "Made for kids" and "Synthetic media" are sent as `false`. Both controls distinguish Yes, No, and Not specified. Absent and null disclosures remain omitted, preserving YouTube's audience defaults.

## [7.17.5] - 2026-10-11

### Fixed

- Give the race-instrumented backend suites an explicit package time allowance so the expanded rendering integration tests can finish in CI.
- Preserve composer loading, legacy link cards, joined captions, and Social Set formats when a saved destination has empty settings.
- Keep idea discovery available when a Workspace has future scheduled posts, while still using those posts to avoid repetitive suggestions.
- Keep Image Editor save failures readable beside AI controls, with responsive feedback in both appearance modes.
- Allow the fal image-generation key to be saved securely in administrator settings and applied when the server restarts.
- Resolve Pixelfed runtime configuration by its instance, consistently with provider registration.

### Added

- Generate images, edit the selected image layer and fill selected areas in Image Editor through fal, with GPT Image 2.5 Flare as the default. Review results before applying them and undo any application.
- Save image requests and provider receipts across restarts, recover uploads without generating again, and record each user's fal costs in the existing AI usage ledger. No image-specific credit limits are enforced.
- Turn text posts into customizable Instagram and Pixelfed image cards, with account identity, Feed and Story layouts, and optional cards before carousel attachments.
- Reuse styles through Social Set defaults, preview cards in the composer or MCP, and retain exact publishing images separately from authored attachments.

### Self-hosting

- Configure `FAL_KEY` on the server and worker to enable AI images for signed-in users with Workspace edit access. Migration 155 adds durable image requests and provider attribution to AI usage.

## [7.16.5] - 2026-10-11

### Fixed

- Upload stored images and videos to X through the publisher's lazy media reader instead of failing before contacting X.

## [7.16.4] - 2026-10-10

### Added

- Add internal account labels and calendar filtering by individual connected accounts.

### Changed

- Schema migration 154 adds an optional internal label to connected accounts. Existing accounts keep their provider names and selectors.
- Collect X post analytics daily and account for estimated user and post read costs before provider calls, including unresolved exposure in the Hosted X budget.
- Schema migration 153 preserves existing delivery receipts while adding the user-action state for TikTok inbox drafts. Older binaries do not understand that state; a downgrade requires the pre-upgrade database backup.

### Fixed

- Prevent later events for an old billing subscription from replacing a newer checkout.
- Keep Instagram containers pending when Meta is still preparing them, and treat missing processing status as unknown. Explain Trial Reel limits.
- Preserve Facebook video upload IDs through interrupted transfers and processing. Confirm video publication after the finish acknowledgement.
- Keep TikTok inbox delivery separate from publication, retain its receipt for reconciliation, and use photo URLs for photo posts. Resolve public identities from provider receipts instead of captions. Preserve structured OAuth errors.
- Resume X media processing from its saved media ID and explain depleted X developer credits. Check Bluesky email verification before video uploads while keeping text and image posting available.
- Exclude provider-confirmed Facebook and TikTok identity aliases from native imports. Defer ambiguous import pages within a bounded 30-day identity window.
- MCP post validation and scheduling now use the configured public-media verifier, allowing reachable signed HTTPS media to pass validation while still rejecting inaccessible media.
- Simplified Analytics with one warnings and data-notes disclosure, compact insights, quieter chart controls, and table-style post results on smaller desktop windows.
- Check JSX and TSX formatting before commits and pushes, including mobile screens and documentation components.

## [7.15.7] - 2026-10-10

### Fixed

- Preserve video proportions in exports, frame captures, and nested compositions when clips and project canvases have different aspect ratios. Prevent extra black bars from being baked into decoded clips, including reversed clips.
- Fit the complete project into a differently proportioned export resolution without stretching video, text, or shapes, while keeping off-canvas content clipped.
- Preserve layer scaling, canvas clipping, and transparency when exporting resized PNG and WebP image sequences.
- Retain video transparency during export, preview proxy generation, cached seeking, and freeze-frame extraction.
- Scale clip and adjustment-layer blur, default text size, and text padding with the project when rendering at a different resolution.
- Apply animated clip effects in preview and animated adjustment-layer effects in both preview and export.
- Render simultaneous transitions on separate visible tracks, and prevent conflicting transition windows on the same track from hiding each other.
- Preserve nested audio reversal, fades, volume keyframes, speed ramps, and the frame rate retained by existing composition clips.
- Keep pixel-based GPU effects consistent across export resolutions and preview quality levels, including full-picture pixel sorting at reduced quality.
- Remove incomplete image-sequence files after failed writes and honor cancellation during encoding, finalization, and ZIP saving.
- Keep nested audio crossfades aligned through speed ramps, reverse playback, and trimmed exports.
- Preserve translucent edge colors through GPU blurs and effect chains without dark halos.
- Reuse one image decode across transition participants and release every decoded bitmap after export.
- Preserve GIF and Lottie animation timing through splits and start trims, including reversed clips and transition handles.
- Prepare transition windows once per timeline change to reduce playback and export work on long timelines.
- Publish the final playhead frame when pausing or reaching playback boundaries after delayed animation frames.
- Share pending media reads and cancel revoked reads before they can create stale preview URLs.
- Cancel queued decoder prewarming on teardown and release frames that arrive from an earlier preview session.
- Release pending media sources when closing the preview, including file reads that finish after teardown.
- Isolate proxy subscribers so cancellation, retry, and source relinking cannot return an older encode or cancel another caller.
- Refresh preview frames when a source or proxy changes, cancel obsolete source reads, and replace failed decoder workers. Reuse unchanged source bytes while prewarming successive frames.
- Preserve nested clip audio ownership through unlinking, movement, deletion, and dissolution. Upgrade existing projects without changing their current sound ownership.
- Keep trailing silence in audio exports so the output spans the complete selected range.
- Retain active animated-image frames during cache eviction so transitions and later exports cannot use closed bitmaps.
- Serialize overlapping frame renders and coalesce nested-preview requests to the latest frame. Refresh paused source timing edits and recover the latest preview after an obsolete source fails.
- Keep ordinary and nested audio preview connections alive through playback and volume edits, without recreating browser media sources.
- Preserve audio-effect connections when setting up the rack or changing EQ filters, apply effects in nested previews, and reuse audio-processing workers when only gain changes.
- Preserve every filtered sample across noise-reduction chunks, stop cancelled processing between chunks, and recover pending previews after worker failure or disposal.
- Apply noise reduction consistently to nested clips, composition overrides, and reverse shuttle playback, cancelling obsolete filtering work.
- Follow nested speed ramps and shuttle rates in preview audio. Preserve continuous processed playback across rate changes and update reversal direction even when the source position stays near the same point.
- Follow authored speed ramps during reverse shuttle, replace queued audio after direction changes, and recover at the current source position after scheduling delays. Play short source-boundary tails instead of dropping them.
- Keep authored-reverse audio synchronized during faster forward shuttle without repeatedly restarting its native source.
- Move playing audio onto its destination mixer track immediately, including authored-reverse and reverse-shuttle playback. Reuse prepared direct and nested audio when only the track changes.
- Keep reversed audio within the authored trim and preserve silence outside the file. Reuse covering reversed samples across trim edits, copy only the selected window, and cap the reversed sample cache at 32 MiB.
- Bound retained decoded preview audio to 64 MiB while sharing pending decodes and cached reversed windows. Oversized active audio is released when its callers finish.
- Stop queued exports from starting after the render runner shuts down, including jobs waiting on an active render to cancel.
- Handle late loading failures after cancellation, including work cancelled before the caller starts waiting.
- Video transitions and image or video color scopes fall back to CPU rendering when a graphics driver exposes WebGPU but cannot upload canvas images. Transitions also verify rendered pixels before enabling acceleration and recover from a lost GPU device, preventing blank output.
- Grid scopes keep drawing when graphics acceleration starts or falls back to CPU, including when the first image sample arrives after initialization.
- Disposed effect renderers release their native graphics contexts so repeated editing sessions cannot exhaust the browser's context limit and interrupt an active preview.
- Keep Image Editor chat drafts and history when closing the assistant or resizing the window.
- Keep chat shortcuts from changing canvas layers, and close nested menus before chat with Escape.
- Avoid sending assistant requests while confirming composed text.
- Ignore replies from a previous project, and keep the composer available while assistant preferences refresh.
- Make Image Editor curve controls readable with full channel names and editing instructions. Compact curve controls now expose full names to assistive technology, and selected labels use the theme's readable text color.
- Preserve minimum control widths in the Image Editor inspector, including touch targets.
- Changing a color adjustment while viewing Before now shows the edited result immediately, preserving the normal undo history.
- Page-wide Before and After comparisons keep the artwork visible and reuse loaded media instead of briefly clearing the canvas.
- Cancel layer renaming with Escape without saving the discarded name. Keep focus on the next control when a layer or page rename saves on blur.
- Keep layer names readable on phones and touch screens by placing reorder controls in the Layers header.
- Move layers past sibling groups in one step, without counting their children as neighboring layers.
- Preserve stacking when grouping or ungrouping layers, including selections across groups. Keep children inside their surviving ancestor when ungrouping nested selections.
- Keep Image Editor text color and alignment beside font and size controls, including on phones.
- Keep Fit to canvas accurate when the window changes size during text editing.
- Replace the previous layer targets when drawing a new pixel selection.
- Undo in-progress image and page color adjustments without removing earlier edits or losing redo.
- Cancel pending image and custom-font downloads when an export is cancelled or a render is replaced. Ignore late media responses after closing the editor instead of reporting missing files.
- Keep unused translations out of startup JavaScript by passing only the shared controls' seven localized messages to their provider.
- Update the server and CLI to Go 1.26.9 and the server's HTTP networking dependency to include the October security fixes. Production image builds and hosted database checks use digest-pinned Docker Official Images from their public ECR mirror to avoid Docker Hub's anonymous pull quota.

### Marketing

- Continue formatted posts, previews and thread parts into an editable OpenPost draft. Selected local files upload after sign-in; failed uploads can resume. Publishing remains a separate action.
- Clarify the free-tools directory and thread splitter, improve the ZimaOS setup snippet, and recover known documentation URLs missing the `/docs` prefix. Keep Markdown copies available to readers and agents while excluding them from search results.

### Improvements

- Extract shared Svelte controls, themes, icons and styles into a portable `@openpost/ui` package. OpenPost and marketing share its implementation; docs use its palette tokens and mobile derives native theme manifests from its catalogue.
- Keep YouTube Localizer as a standalone repository and migrate its interface to Svelte with the fixed orange Dither theme.

### Added

- Add YouTube Localizer and X Timeline Blocker to the free-tools directory, with extension pages, installation links and screenshot previews.
- Edit signed-in Image Editor designs through the in-app assistant. Hosted access requires an active paid plan; configured self-hosted assistants retain their existing access.

### Improved

- Image Editor color tools now open directly from Adjustments, Curves, Color Wheels, and Scopes. Before and After remain available while scrolling through controls.
- Color editing remembers the selected tool, layer or page scope, and curve channel when moving between editing workspaces or screen sizes. Short landscape screens place color controls beside the canvas.
- Only the visible color panel runs its scopes. Resizing keeps the selected scope layout and Before/After comparison without duplicate graphics work in a hidden panel.
- Recalculate nested group bounds in one children-first pass instead of repeatedly scanning every layer.

### Maintenance

- Browser component tests now use full Chromium by default, matching application browser tests. Mobile upload tests share one filesystem fixture so their results do not depend on test discovery order. The reverse-audio continuity fixture now uses its recording's actual nine-second duration.

## [7.14.4] - 2026-10-07

### Documentation

- Give README demos shorter drag sequences, readable pauses and unobstructed captions. Move the smaller editor demos beside their feature descriptions, recreate the RISC-V thumbnail with drag controls, and show a fuller video edit with title entrance and exit animations, music, a transition, effects, and color adjustments.
- Show publishing, thumbnail design, and video editing in three small, reproducible README demos, with stills for reduced motion.

### Fixed

- Keep the Video Editor playhead out of the fixed track labels when scrolling the timeline horizontally.
- Keep Video Editor track labels beneath the pinned time ruler when scrolling vertically, including its keyboard focus outline.
- Native mobile previews authenticate protected images against the selected OpenPost server.
- Mobile post destinations use compact rows, platform logos, and correct account labels. Android destination drawers keep their header and choices visible.
- The README mobile gallery shows Drafts, Post, Calendar, and Analytics in one transparent row.
- Wait for accounts and publishing capabilities before creating a poll, so opening the composer on a slow connection preserves each account's native poll choice.

### Added

- Native mobile analytics now includes impressions, reach, follower and engagement trends, and more post performance results.

### Security

- Update shell-quote to 1.11.0 and Sharp to 0.35.5 to include their upstream security fixes.

## [7.13.3] - 2026-10-06

### Fixed

- Request YouTube's comment permission during connection and show the missing permission for older connections. Reconnect existing YouTube accounts to enable comments, replies, and moderation.
- Align native Expo SDK patch versions, keep one copy of each native module, and preserve the iOS compiler workaround.
- Keep startup buttons consistent with Workshop's flat recovery controls in both schemes.

### Changed

- Mobile post lists and capture panels use tighter spacing and lighter post titles.
- Workshop recovery buttons use flat focal actions, matching the default Dither theme.
- The README includes labelled iOS phone mockups, regenerated by the weekly screenshot refresh workflow.

### Security

- Update postcss-selector-parser and source-map-js to patched releases, and constrain optional Vue resolution to a patched version.
- Document audit exceptions for unpatched native installer tooling and the incompatible legacy n8n development parser. These tools are excluded from OpenPost distributions.
- Require external apps to hold grants for every existing destination before editing a post or its variants, including idempotent requests. Credit: Santosh Kumar Puppala.

## [7.13.0] - 2026-10-05

### Changed

- Account previews start directly below the tabs. A linked/unlinked control, Preview, and More share the tab row; text status labels are removed and resetting to shared text lives in More.
- Unlink account text and media from shared content with one click, show its linked state, and restore shared inheritance without changing poll or link settings.
- Mobile Drafts, Calendar, Queue, Video, and the composer put content first with compact headers and shared dither styling.
- Native tabs and draft generation follow the workspace icon pack.

### Fixed

- Keep the selected account tab visible when preview actions appear, and stay on that account when resetting its text.
- Restore shared text from the account menu for joined video posts, while keeping caption-only resets separate.
- iOS display text remains readable at enlarged Dynamic Type sizes.
- Calendar rows show the post body when no title is authored, and composer attachments display their remote previews.

### Added

- Native Analytics with account filters, stored measurements, daily views, and destination results.

## [7.12.1] - 2026-10-05

### Fixed

- Generate Publication Builder drafts and review replacements within the selected destination's text and segment limits, repair invalid output once, and allow enough response space for complete reviews.
- Keep long diagnostic stack traces within Discord's field limit so accepted reports reach the maintainer channel.
- Report notification email failures as worker failures instead of failed social posts.
- Disable external diagnostics and product telemetry in application browser test servers, including when the parent environment enables reporting.
- Link cards follow each account's post URL while preserving custom URLs and older saved overrides. LinkedIn article metadata appears inside its card.
- Media previews follow the selected feed, carousel, multi-image, Story, Reel and video format, account covers, cover frames and image focal points. Joined previews keep delivery order without duplicate attachments.
- Video Editor disconnects a revoked local folder immediately and offers reconnect even when browser storage is unavailable.

### Improved

- Include known error types, HTTP methods, and bounded browser app stack locations in maintainer diagnostics without sending error messages, concrete project routes, or private content.

### Changed

- Account tabs now open an editable social preview with inline poll and link controls. All keeps the shared composer, and Full preview opens the platform page.
- Composer account controls share one compact row, with status, reset, Full preview and More.

## [7.11.3] - 2026-10-05

### Fixed

- Preserve locked outcomes, audiences and angles in AI post builds. OpenPost keeps authored choices and asks the model to generate only unlocked fields, including when a saved choice spans multiple lines. Constrain destination choices and claim references to selected accounts and supplied sources. Oversized direction inputs fail before making an AI request.

## [7.11.1] - 2026-10-05

### Fixed

- Collect every available conversation page on Threads and follow Facebook and Instagram comment and reply pages. Busy conversations no longer omit replies after the first page, and later-page failures retain their recovery status.

## [7.11.0] - 2026-10-04

### Documentation

- Browse visual guides and comparisons for publishing, image and video tools, with sourced product logos, free editor costs, and reasons to choose each alternative.

### Fixed

- Show provider reply dates instead of collection times when Meta returns timestamps with compact UTC offsets. Refreshing replies also restores dates on previously collected items.

## [7.10.4] - 2026-10-04

### Documentation

- Add sourced OpenPost comparisons with Buffer and Postiz, including costs, limits, self-hosting responsibilities, and reasons to choose either product. Share guide rendering and derive OpenPost pricing from the plan catalogue.

### Fixed

- Fix Grok MCP connection setup when its authorization request includes both MCP and REST scopes. Consent now shows and grants the MCP permissions through the MCP authorization flow.
- Report unavailable Bluesky posts in the Inbox collection state and back off instead of retrying them as hourly failures or showing a successful empty read.
- Deliver accepted diagnostics reports to the configured Discord webhook instead of losing its URL during initialization.
- Point assistant, automation, and self-hosting cross-links at their exact destination titles.
- Allow public client logos and share images through the agent-readable documentation checks.
- Fixed turning imported posts on for Bluesky and Mastodon accounts on PostgreSQL deployments, including turning imports back on after disabling them.
- Back off reply collection when Meta no longer exposes a post, preserving the provider error without treating missing visibility as a generic hourly failure.
- Retain unfinished import pages, count and persist provider requests before reads, exclude posts published through OpenPost, and stop in-flight imports after disabling or reactivating them.
- Show the server's reason when an import setting fails, allow turning imports off after read access is lost, and keep workspace viewers from changing the setting.
- Opened notifications leave the default unread inbox. Read history remains available, and failed read updates keep the notification available to retry.
- Keep large media downloads streaming beyond the storage operation timeout, while retaining caller cancellation and connection timeouts.
- Request Threads reply-reading access when connecting an account, and detect older connections that need to reconnect before collecting replies.

### Changed

- Keep composer polls compact, edit shared content in a focused dialog, and customize each account in its own tab. Unsupported accounts require an explicit text version or post without the poll. Text versions preserve the question and answers in their original language and clearly show that voting buttons are absent.
- Give every Workflows, Automate, and Image Editor guide its own icon and a consistent action-led title and description.
- Fold the scheduling guide into publishing and the Docker-run page into self-hosting setup, with redirects from the old addresses.

### Added

- Restore one setup page per AI assistant with its logo: ChatGPT, Claude web, Claude Desktop, Grok, Perplexity, Codex, Claude Code, Cursor, VS Code, GitHub Copilot, Gemini CLI, Devin, Antigravity, OpenCode, OpenClaw, and Hermes Agent.
- Add share images and link previews to the Quick Cut, Video Editor, and Image Editor start pages.
- Import new posts into a read-only account library for Threads, Instagram, Facebook, Pinterest, YouTube, eligible TikTok and LinkedIn accounts, Pixelfed, PeerTube, Lemmy, PieFed and Google Business Profile. Show missing read permissions and instance restrictions. X imports remain disabled.
- Open unread notifications from the bell in a compact panel, with a visible unread count on desktop and phones, mark-as-read controls, and access to the full history.

## [7.8.8] - 2026-10-03

### Fixed

- Theme thumbnails keep their button colors together when switching between light and dark mode, avoiding a brief low-contrast texture.
- Keep Undo responsive after pressing an arrow key at an Image Editor mask limit, without losing fractional authored values.
- Allow npm registry propagation to finish before marking an accepted SDK or CLI publication as failed, while preserving integrity checks and publishing each version only once.
- Point the npm CLI wrapper at the v7.8.8 release binaries and keep its package version in sync.

## [7.8.7] - 2026-10-03

### Fixed

- Messaging sync and sending use the saved account feature preference without requiring the obsolete capability-state opt-in flag. Enabled accounts can collect messages again; disabled choices, missing permissions and provider limits remain enforced (#311).
- Meta reply collection now recognizes Graph permission, expired-token and rate-limit errors, including errors returned inside HTTP 200 responses. Permission failures offer reconnect guidance instead of a generic automatic retry. Collection failures record safe provider codes and diagnostics in worker logs without response text or credentials. A completed collection job means its outcome and next collection time were saved, not that the provider read succeeded. Successful reads still clear only the recovered post's error.
- Keep Markdown redirects working when the combined public site has more than 100 rules.
- MCP results include their structured payload as JSON text so text-only clients can read IDs, schemas, and file metadata. Private upload credentials stay in `_meta`.
- MCP URL uploads use the configured media pipeline, including processing and public URL verification.
- Failed public media URL checks can recover after one minute during explicit validation, while preserving failure details between checks.
- Balanced dithered button texture across the app, marketing, documentation, and README. Pale buttons now show the pattern, darker buttons keep a restrained tint, and hover or focus changes density without increasing color contrast. Kept labels readable over both colors and darkened the Discord README button for white text. Custom Dither themes must meet the same texture contrast range on import, save, and publication. Older palettes remain editable.
- Restored solid gradient endpoints with dithering between them. README buttons fade from a darker top to a lighter bottom; all shared button renderers retain their endpoints during hover and press.
- Restored local iOS builds on Swift 6.2 by updating the Expo compatibility patches to the installed module versions.
- Fixed the native gesture root so swipe controls can open without crashing.
- Video Editor favourite hearts appear on the hovered or keyboard-focused library item. Text and effect cards fill their grid cells so hearts stay inside each card. Touch devices retain visible favourite buttons.
- Thread post actions stay visible when keyboard focus moves back to an earlier post. Adding media remains reachable by keyboard and after selecting a post with a pointer or touch.
- The schedule dialog now groups the selected day, publish time, and existing posts in one panel. Past days show history without a stale time or confirmation, and saved time slots stay available from a compact picker.
- Workspace media opens in Quick Cut and Video Editor with its saved original filename instead of an opaque media ID (F007).
- The Video project start page shows bundle import and its local-folder prerequisite before a folder is connected (L003).
- Track grouping explains when merging replaces existing group names, and disables grouping that would recreate the same group (TGE001).
- Audio clips now choose Volume for the timeline's default Add key and auto-key controls. Changing clips keeps a supported property or selects a valid default, so new audio keys remain visible in the dope sheet and inspector. The timeline toolbar and keyboard Add key commands reject properties absent from the selected clip's catalog. (AKG001)
- Analytics metric choices wrap when their labels need more space and retain full touch targets on small screens.
- Keep the audio EQ panel open and keyboard controls reachable after preset and band edits (A001).
- Beat detection distinguishes clips with no detected beats from beats already marked on the timeline.
- Label the Video Editor EQ graph as gain in dB and align Flat, band handles and the filter-response curve with zero. Keep the gain and frequency axes readable at narrow widths. Audio processing, presets and authored gain limits are unchanged. (A003)
- Reset the Video Editor's Add audio effect picker after each choice so the same effect can be added again after Remove or Undo without selecting the placeholder first. (A004)
- Video Editor keeps animation application mode, duration, intensity, and stagger settings when switching inspector tabs. These choices last for the open project session without changing the project or its Undo history (AC001).
- API reference property link buttons now announce the property they copy, so keyboard and screen reader users can identify them.
- Keep the accepted audio effect value when an empty numeric edit is left. Clearing Chorus rate no longer silently saves its factory default; Reset still restores defaults. (ACF001)
- Setting audio ducking to 0 dB turns it off instead of leaving the previous amount active. Undo restores the prior settings.
- Match audio inspector fade controls to the selected clips' timeline duration instead of capping them at five seconds (AFR001).
- Keep video, overlays, and adjustment layers visible when an audio track is soloed, preventing black video exports. Solo continues to isolate audio (AM001).
- Audio mixer faders announce vertical orientation and decibel values. Arrow keys adjust volume consistently, and Home/End select the minimum/maximum.
- Long account menus stay inside the screen and scroll to every choice, including All accounts, after an account is selected (ANF001).
- The audio rack labels removal of the whole rack Clear effects. Individual Reset controls keep the effect and its enabled state while restoring default parameters. Both actions remain undoable (ARR001).
- Audio effect handles support pointer dragging and keyboard ordering. Moves preview locally until drop, Escape cancels, and a completed move creates one undo step (AGR001).
- Audio rack keyboard moves keep focus on the same effect. At either end, focus moves to its enabled ordering control. A later focus change or a different selected clip is respected (ARF001).
- Editing a transcript word preserves the caption's authored line breaks and spacing. Word timing changes leave the caption text unchanged. (CA001)
- Caption timing edits reject times outside their clip or before their start, restore the accepted field value, and explain the valid range (CTE001, CA002). Valid retiming still preserves word identity, supports one-frame cues, and uses the correct frame range for generated and imported captions.
- Delete and Backspace on protected color-curve endpoints no longer delete selected video clips or image layers. Interior curve points remain removable with either key.
- Empty YouTube settings now explain how to attach a video through shared or customized content before entering its title and video options. Resolved account settings and existing editing choices remain authoritative.
- Disabled engagement collection now offers account settings recovery instead of promising an automatic retry or offering Refresh. Enabled accounts retain retry recovery.
- Editor shortcuts preserve native disclosure and button activation, including Quick Cut transcript words, instead of starting playback or timeline commands. SVG slider targets retain their local keys. Project undo, redo, save and export remain available from focused controls. Audit QC001.
- Video project search now explains when no projects match and offers Clear search with keyboard focus recovery. An empty search result no longer claims the workspace has no saved projects. (ELD001)
- Quick Cut’s compact Export button keeps its accessible name when the visible label is hidden on phones.
- Image Editor More actions group commands into File, Edit, Layer, Select, Tools, View and Help. Categories open in the same menu, with Back restoring keyboard focus. The project title, version history and panel shortcuts remain directly reachable (ER002).
- Undo also closes the Image menu when it consumes the last history entry.
- Escape cancels a shortcut change before closing Editor settings. A second Escape outside capture still closes settings.
- Open Video Editor export settings from the export shortcut and More menu, preserving format, range, resolution and render controls before starting an export.
- Opening a saved recording explicitly shows its recorded timeline in Edit, even when Motion was remembered. Ordinary project opens still retain the chosen editor view. (F008)
- Recorder shows Saving during normal and recovery handoffs. Download, removal and new recording actions appear after the handoff settles, with the storage failure shown when recovery is needed. Scratch recordings remain recoverable until saving succeeds. (F009)
- Brand font uploads identify unreadable files and explain the supported formats. The file chooser resets after each selection so the same file can be retried after correcting the form (FUP001).
- Keep custom Gradient Map stop numbers visible in narrow Video Editor property panels.
- Image Editor canvas typing continues from inspector text changes without restoring old contents. Active text selections stay within the updated text, including Unicode characters.
- Image Editor text selections now explain that font family and size affect the whole text layer. Both controls expose that guidance to screen readers. Collapsing the inspector text selection clears its range indicator and returns style edits to the whole layer.
- Compare Image Editor checkpoints using the same document defaults as the editor, so omitted saved defaults do not appear as new layer or page edits (ICD001).
- Let editors remove a named Image Editor checkpoint from version history, with confirmation and preserved current designs, other versions and their media references (ICM001).
- Preserve the pending local title with Image Editor conflict recovery copies, alongside their local page content (ICN001).
- Preserve Arabic joining, bidirectional text, emoji, and grapheme styles in curved Image Editor text. Preview and export use the same shaped text path and asset-specific project font, while text stays editable (ICU001).
- Flat Image Editor text retains explicit line breaks when changing fonts or other text properties, matching its saved and exported layout.
- Scale text glyphs with nested Image Editor groups and mixed selections, preserving their proportions through Undo, reload and export (IGS001).
- Image Editor guide positions show the selected page axis’s valid range. Empty and out-of-range values stay available for correction and cannot add a guide; valid fractional positions are preserved (IGV001).
- Image Editor ruler drags add guides while Select is active, without starting object selection (IGV002).
- The Zoom tool enlarges the view around a canvas click. Alt-click reduces it, with the same zoom limits as the existing controls. Zoom remains view state and creates no document history entry (IGV003).
- Saved workspace Image Editor templates appear on the ordinary start page. Their creation action explicitly saves a new design to OpenPost, while local storage remains available for blank designs and public starters (IHT001).
- Disable locked Image Editor text and shape properties and reject authored edits on locked layers or children of locked groups, while preserving layer management and Undo (F006, IMG-001).
- Image Editor rounded-mask keyboard steps stay within the displayed whole-pixel limit. Mask edits respect the geometric radius limit without rounding valid authored fractions, preserving Undo and saved values (IMR001).
- Invalid or missing 3D LUT data now leaves source pixels unchanged in preview and export, instead of applying a quantized fallback cube. Valid LUTs and zero-intensity grading retain their existing behavior.
- Magic eraser removes only the selected contiguous paint region, including resized layers. Erase masks now use the saved paint source dimensions and exclude Fabric padding.
- Image selection toolbars use the available canvas width and wrap controls, keeping Cancel, Delete selected pixels, and Deselect visible without hidden horizontal scrolling. Toolbar buttons have 44px touch targets. Enter and Space activate the focused toolbar action instead of committing the pending selection first or starting canvas pan mode. Delete uses the themed destructive control. (IP002)
- Keep Image Editor page thumbnail drags in page reordering instead of importing the preview as an image layer (IPP001).
- Floating pixel-selection resize handles now keep the opposite corner fixed and follow the pointer. The viewport no longer starts a second selection-move gesture when a canvas control receives the drag. (IPR001)
- Paint pixels now follow the resized selection bounds instead of retaining their original render size, and solid fills stay seamless during fractional resizing.
- Inbox platform filters announce the selected platform to assistive technology instead of continuing to announce All platforms.
- Locked Image Editor groups now protect descendant deletion, grouping, ordering, keyboard movement, pixel edits, color gestures and batch property changes. Layer controls reflect inherited locks, and unlocking retains normal Undo and Redo behavior. (IT001)
- Cloud Image Editor designs can be restored from Trash on the ordinary start page. Recovery preserves the saved design and its history as an independent design, without replacing the active edit opened through Media (ITRASH001).
- Keyframe segment easing controls accept pointer clicks without starting timeline selection or clearing selected keys.
- Adding generated voice linked to a text clip now selects both clips when linked selection is enabled, so an immediate keyboard nudge keeps them aligned. Disabled linked selection and unlinked audio retain individual selection (LC001).
- Keep imported Image Editor fonts distinct when projects share the same family, weight and style, using asset identity for preview, export and reopening (LFI001).
- Import valid fonts from portable local Image Editor projects through font validation and storage, restore their saved faces on reopen, and preserve font validation when moving the project to OpenPost (LFI001).
- Logo icon variants with matching display names use their distinct Lucide names in accessible labels and hover hints.
- Logo Maker keeps keyboard focus on PNG export and copy buttons while encoding, and ignores repeated requests until encoding finishes.
- Preserve Japanese, Arabic and emoji captions in meme preview and exported images with shaped text and bundled font fallbacks (M001).
- Meme preview errors now state the existing image limits and explain how to recover by resizing or choosing a smaller image. Invalid images remain rejected separately from oversized images.
- Render previews for edited meme copies without sending export-only metadata to the preview endpoint (M003, MA001).
- Meme exports saved to Media use the authored design name, matching browser downloads and filename search. API callers may supply a validated output filename; omitted names retain the existing template-based default.
- Dissolving a compound clip retains its published instance overrides in the independent layers, including edited title text (MD001).
- Device uploads selected in the media picker now show the same Add media and Cancel actions as Library, so attaching a file does not require switching sources (MDU001).
- Media filters keep reversed dimension and date ranges available for correction, explain the conflicting bounds, and prevent applying them. A maximum dimension of 0 still means no maximum.
- Audio mixer Master labels, lock icons and active controls use the editor theme colors so their state stays readable in both schemes.
- Media summaries distinguish the matching asset count from total workspace storage, including when one asset matches a filter.
- Give published Motion text override fields their property names for screen readers and keyboard navigation (MN001).
- Controller size changes scale parented text visually while preserving its local font, line wrapping, and text styles in preview and export. Audit MSC001.
- Motion Solid and Gradient create editable vector layers that render without a media source. Audit MOT-001.
- Existing Motion Solid and Gradient layers recover their authored vector fills when opening older projects. Local projects keep a pre-upgrade backup; Cloud projects save the upgrade through normal sync and retain the edit if offline or conflicted. Missing-source media clips remain unchanged. Audit MOT-001.
- Motion layers protected by a track or group lock can no longer acquire or remove a transform parent. Unlocked children remain editable when only their controller is locked (MOTL001).
- Locked layer and controller transform fields, resets, flips, aspect ratio and blend controls now show their disabled state instead of accepting input that cannot be saved. Inspector disclosures remain available (MLC001).
- Creating a Motion clip preserves a title's transparent canvas over underlying layers. Transparent frame backgrounds clear previous pixels so moving titles leave no trails. Existing saved composition backgrounds remain unchanged. Audit VG-002.
- Video upload preparation now shows the accepted trim value when a number edit is committed. Out-of-range entries no longer remain beside a different preview range, while typing decimals and valid fractional positions remains supported.
- Video upload preparation labels the selected trim range and current source position separately, so the playback time no longer looks like the selected duration.
- Trimming a compound clip preserves its surviving source frames instead of restarting the composition at the new start. Compound trim extensions also respect the source window (MT001).
- Media deletion confirmations now explain the recoverable move to Trash rather than claiming immediate permanent deletion, including batch selections (MTR001).
- Media deletion confirmations stay above the inspector and accept pointer actions. Cancel returns to the inspector; a successful move to Trash closes its stale details and returns focus to the library (MTR002).
- Ordinary Media duplicates now show Copies provenance for images, videos and audio, preserving the original media reference instead of claiming an Image Editor edit (MTR003).
- Media image uploads now require valid decoded pixels before becoming ready or being reused. Corrupt images show an upload error and cannot become editable library assets; image decoding is bounded to 64 million pixels (MUV001).
- Supported AVIF, BMP, TIFF and ICO uploads remain accepted after pixel validation. ICO images now retain decoded dimensions and thumbnails.
- Calendar explains when selected filters leave no matching posts in Month and Week views, with a Clear filters action that keeps the selected dates and view.
- Image palette selections identify their source instead of retaining the previous pixel label and marker. Sampling an image pixel restores its coordinates; screen colors use their own source label.
- Image comparison sliders now announce the visible original and result percentages correctly to screen readers.
- Image Editor, Video Editor and Quick Cut describe browser downloads as started rather than completed. Video frame capture still reports verified project media storage separately, and Quick Cut keeps its confirmed folder-save feedback.
- Image Converter and Logo Maker announce that a download has started rather than claiming the browser has saved the file.
- The posting planner explains empty, fractional and out-of-range post counts. Invalid counts disable CSV actions until a whole number from 1 to 14 restores the schedule.
- Escape closes mobile marketing navigation and the documentation sidebar, returning keyboard focus to the opening control.
- Public post previews reject damaged local images with recovery guidance and preserve the current media. Later selections and preview-format changes cancel stale image checks.
- Keep Publications, Inbox, Analytics and Media visible in desktop navigation. Name the editor creation dropdown Editors.
- Keep the desktop planner scrollable on short windows so Drafts remains reachable while navigation stays visible.
- The handle checker guide explains automatic format detection instead of asking you to use a nonexistent platform selector.
- Empty local images now ask for a fresh export or another file. The smaller-file guidance remains for uploads that exceed the size limit.
- Explicit Light and Dark appearance choices now control social post cards and full-page previews independently of the surrounding theme in production builds.
- Pixel Sort explains when reversed thresholds match no pixels. ASCII explains when a custom character set has no visible characters. The guidance follows the values at the playhead and describes the relevant controls, while keeping intentional values, keyframes and Undo intact. (PXS001, ASC001)
- Quick Cut explains when transcription finishes without speech and keeps that result visible when the saved transcript is reopened. Language and source audio can be changed before retrying. (QC003)
- Quick Cut explains why transcription is disabled when source audio is deselected and points to the audio track controls needed to enable it again. (QC004)
- Quick Cut keeps the saved transcript’s audio track while it remains enabled, so retaining another audio track no longer hides cached words or redirects transcription (QCM001). Turning off that track still selects another enabled track without deleting the cached transcript.
- Reordered Quick Cut previews play the final short part instead of stopping at its start. Segment-end checks wait for the next source seek and playback to settle, while cancelled previews remain fenced. (QCR001)
- Quick Cut says “Remove word” when one transcript word is selected and keeps the counted plural for other selections (QCS001).
- Quick Cut explains how to restore removed transcript words after reopening a saved project. The Transcript panel shows their source times and opens the kept-range editor, so phrases can be recovered without Undo or resetting earlier cuts (QSP001).
- Quick Cut Back returns to the project library without reopening the project from its old URL. Failed saves keep the project open and show an error when Back cannot complete. Audit QCB001.
- Quick Cut estimates export storage from the output and temporary working files instead of requiring an extra 50 MB for every export. Small exports can proceed when they fit, while exports exceeding the remaining browser quota stay blocked. Audit F005.
- Quick Cut keeps keyboard focus on the moved part when a boundary reorder disables its button. Removing a part focuses a surviving neighbor, or the empty list after the last removal. Audit QKF001.
- Quick Cut opens Transcript safely for video-only sources and explains why transcription and Cleanup are unavailable without audio. Audit F003 and F004.
- Quick Cut cleanup now analyzes explicitly selected audio streams instead of failing to clone their reactive selection into a worker. Multiple selected streams still protect audible material in any retained stream. Failed dispatch also releases the worker (QMC001).
- The speed ramp explains when Add point reaches an existing point and tells you to move the playhead. The rejected action does not create a history entry or dirty the project. (R001)
- Speed ramp points can be moved by dragging, arrow keys or source-frame fields. Points stay within the source and cannot cross their neighbors. Drag previews stay local until drop, and Escape cancels without changing history. Linked media, timing and keyframes update together through the existing speed action. (R002)
- Audio-only exports show only relevant settings. Video quality, resolution, subtitles and sequence pixel dimensions return when switching back to a video format. (R003)
- Active Video Editor exports show their render progress without the conflicting Ready to render summary. Cancelling restores the idle export checks. (R004)
- Reopening Video Editor export for the same project preserves the chosen resolution alongside quality, so Draft preview stays at 854 × 480. New projects and sequence changes retain their sequence-size default. (R005)
- Export resolution distinguishes the selected sequence size from fixed dimensions, including when both are currently 1920 × 1080. The choices keep their existing output behavior. (R006)
- Editor panel resize handles stay below popovers, so pointer clicks on timeline marker Clear reach the visible button. Uncovered handles retain pointer and keyboard resizing (RMQ001).
- Incomplete invitation and device authorization links explain how to get a new link and offer a return to OpenPost. Invalid previews offer an Open composer action.
- Incomplete ownership-transfer links keep their explanation and offer a return to OpenPost instead of retrying a missing ID. Transfer links with an ID retain retry recovery.
- Email verification shows incomplete-link recovery guidance once, without repeating the same paragraph above its alert.
- Checkout stops showing opening progress when Paddle confirms the payment window has loaded. Payment confirmation and retry states remain separate.
- Adding a weekly posting time that already exists for every selected day now explains that nothing was added. Adding missing weekdays still reports success.
- Developer access now shows authorized workspace names beside API tokens and recent MCP activity. Unknown workspace identities remain visible as IDs, and unrestricted tokens remain labeled All workspaces.
- Instance AI prompts now use the same platform names as social accounts, including Pixelfed, PeerTube, Lemmy, and PieFed, in navigation and selected prompt details.
- Organizations without SSO domains or identity events load their settings correctly. Empty lists return arrays, and failed initial reads show recovery without claiming the configuration is empty.
- Composer time choices now follow the saved interval across hour boundaries, including ninety-minute intervals, instead of restarting at each hour.
- Scheduling settings explain inverted composer time ranges and prevent saving them. The API also rejects ranges whose end precedes their start, including updates to only one bound.
- Source position and in/out sliders respond to keyboard arrows, Home and End. Source shortcuts no longer block focused controls during event capture (SKM001).
- Opening Source on a phone reveals its monitor and moves focus into it, so users can inspect media without discovering a separate panel switch (SPN001).
- Removing a weekly posting time now deletes all its weekdays in one transaction. Reloading during removal can no longer leave a partially deleted row. Retries safely accept already removed slots and preserve other times and workspaces.
- Cloud Video Projects can generate, reuse and delete source transcripts without picking a local folder. Transcripts persist in browser storage scoped to the signed-in account and Workspace. Cancelled jobs and editor changes cannot redirect their saves. Local projects keep transcripts in their selected folder. (STC001)
- Stock videos can be previewed before import (SVD001). Preview loads the provider's playable source on demand, stops when closed or the search changes, and keeps a link to the specific provider page.
- Testing a theme from a lower catalog card now brings its dashboard sample into view on desktop as well as phones. Reduced-motion preferences remain respected.
- Transcript cuts report the selected word count captured before the edit, instead of zero after those words disappear (CA003).
- Cutting editable source words explains when locked captions were kept and how to update them. Locked tracks remain unchanged (CLF001).
- Status screenshot templates show a separator only between filled stage and update fields. Blank titles, timestamps and wholly empty rows stay editable without exporting empty placeholders (TT001).
- Preserve partial decimal and negative text in audio and other editor numeric fields, and nudge from the current value when a draft is incomplete (VC-001).
- Preserve partial numeric text while typing in editor fields, so decimal and negative values can be entered without being replaced by a range limit (VC-001).
- Cloud Video history lets you inspect saved titles, canvas settings, timeline changes and authored track, clip and sequence names before restoring. Comparisons use the latest saved version, leave the open edit untouched and omit device view state.
- Cloud Video conflict history shows the authored project name, saved revision and whether an edit came from this browser or another browser or device. Full stored device IDs and read-only change details remain available; missing origins are not guessed.
- Conflict copies retain their source media through independent project references. Shared media status updates reach each project; unfinished source uploads keep the local edit available for retry.
- Conflict copies open immediately without retrying the old conflicting save.
- Corner-pin rows leave room for their touch-sized inputs, preventing adjacent controls from overlapping on touch screens.
- Locked tracks and groups protect text, caption styling and corner-pin edits, including span and text-effect actions. Their inspector edit controls stay disabled while browsing and disclosure controls remain usable. Audit F001 and CLB001.
- Explain Source and Program shuttle scope in the Playback shortcut list, including why focused sliders, buttons and text fields keep their own keys. (VKP001)
- Keep the selected Source destination track name visible when the track is locked. Its disabled menu entry and existing unlock guidance identify the track blocking an edit. (VLT001)
- Paused video previews repaint when a shape mask's inversion, opacity, feather or mask type changes, including Undo and Redo.
- Path and mask editing controls stay within the preview instead of rotating with the shape or covering the canvas tools. Secondary path actions use More, and touch controls have 44px targets.
- Mask guidance names the Edit mask control shown in the canvas toolbar.
- Keep saved feedback clear of editor workspace tabs at narrow widths, with touch controls remaining reachable.
- Source marks limit playback while paused seeking remains available across the full source, allowing users to find a later out point (VS001).
- Moving a rotated, scaled or flipped Video Editor anchor keeps the clip in place. The direct preview uses the authored pivot, matching composited frames.
- Workflow output now marks changes to the current node configuration or captured test data while preserving its completed state, stored result, and workflow revision. Run history retains its immutable snapshot without draft warnings (W001).
- Selecting a variable in an empty workflow JSON field now replaces its empty list or object default with a typed reference, rather than creating invalid concatenated JSON (W002).
- Newly added workflow steps and their next-step controls stay in the canvas viewport without requiring Fit canvas.
- An untested Wait node now points to Run preview for simulated sample output, rather than offering an individual node test that Wait does not support (W004).
- Active workflows explain empty run history, including the wait for the first scheduled interval and background check. Draft changes do not replace the published timing shown to users.
- Failed workflow Builder steps retain their native build identity and safe error, with authorized read-only build inspection in the run output even when AI is unavailable.
- Workflow Builder destinations show required guidance before a live run, while ordinary draft steps keep optional destinations.
- Cancelled workflow runs explain that child-step states show the last recorded state. Historical Waiting and Completed results remain intact instead of implying that a cancelled run is still active. (WC002)
- Workflow run reads reconcile the selected run with its history cards. Older in-flight list or detail responses no longer replace a newer run revision, and newer server revisions remain authoritative across approval and completion transitions. (WC003)
- Empty workflow variable searches describe variables instead of nodes.
- Workflow Preview, Live, and node tests report malformed sample JSON in Test data before checking node variables. The sample field keeps its text and receives focus; corrected JSON can run without an empty-object fallback. Full runs still require an object, while node tests preserve valid JSON values and literal field names, including nested prototype-named data keys. (WFA-001)
- Testing a workflow node explains invalid inputs using their visible labels and returns focus to the field that needs correction.
- Workflow canvas positions now survive reopening in the same browser, scoped to the Workspace and workflow. The canvas distinguishes browser-saved positions from session-only positions when storage is blocked (WFG003).
- Failed workflow HTTP JSON parsing retains the response status and bounded, redacted Content-Type for inspection, and explains how to correct the response format. Malformed response bodies are not retained in diagnostics, and failed requests are not retried automatically.
- HTTP workflow nodes explain that Test node sends the configured request, while Preview does not.
- Workflow node keyboard instructions describe selection, movement, and the owning step actions without advertising deletion from the canvas wrapper. Read-only results have separate inspection guidance.
- Keyboard workflow node moves now share pointer placement history, Undo, Redo, and device-local retention without changing workflow execution order or saved revisions (WKP001).
- Saved workflow destinations finish loading when Social Sets and capability responses arrive in either order.
- Post-created workflow events expose the post’s creation time as `created_at` and omit `published_at` for unscheduled drafts. Source examples and the variable picker use the same fields.
- Feed workflow sources explain malformed URLs and embedded credentials before activation, with the same warning in the field and canvas.
- Schedule workflow sources show interval guidance once while retaining range validation.
- List and Calendar show the same authored time for scheduled posts, including posts with randomized dispatch delays. Published posts retain their actual run time. Existing schedules and queued jobs are unchanged.
- Empty replies explain that no text or attachments are available. Attachment-only replies and explicit deletion notices keep their existing meaning and actions.
- Random shows the selected writing idea and example before opening the composer. Choose New post to start a draft; choosing another category or Workspace clears the selection.
- Today reveals the current date in the Calendar agenda and resets a later empty-date choice to today. Keyboard focus stays on Today, including when the current month finishes loading.
- Calendar's compact week agenda is labelled as weekly. Its empty-date guidance and picker name use the displayed week range, including weeks spanning two months.
- Public profile activity keeps the recent dates visible when the page narrows. Older dates remain keyboard reachable, and deliberate scrolling is preserved across resizing.
- Public profile headers direct signed-in viewers to their own profile settings instead of offering registration. Anonymous visitors retain the registration link.
- Video Editor cleanup reports the number of reviewed source sections it removed, rather than counting linked clips and ripple pieces separately (CCT001). Locked sources and sections outside the selected source window do not inflate the count.
- Draft saves keep destination segments and new first comments bound to their canonical source after server IDs are assigned, instead of rejecting the save.
- Customized thread versions that combine into one post retain each source text and media choice after reopening, without duplicating the continuation.
- Shared media changes also refresh combined versions while preserving their independent source attachments.
- Reusing an image across combined source posts keeps one output attachment instead of failing the save.
- Adding media to a later thread post no longer makes an earlier text post's native poll unavailable. Each preserved post keeps its own poll eligibility; media on the poll's own post and joined destination outputs still respect provider restrictions.
- Post destinations retain their authored order across saves, reloads and inventory return. Existing destinations receive a stable order on upgrade. Composer tab labels include the platform to distinguish accounts with the same username.
- Post history reports the authored fields that actually changed. Unchanged full saves no longer claim changes to destinations, media, schedules or automation, and inherited joined output does not appear as a changed custom variant.
- Video Editor keeps the playhead and playback clock on a valid frame when cleanup, speed changes or other committed edits shorten the timeline. Undo and Redo apply the same boundary while preserving valid navigation and cancelled gestures (CPL001).
- Preserve the control you focus while a dialog opens, so a quick keyboard confirmation cannot activate Cancel instead.
- Focus the first control when opening a dialog from an editor menu, while preserving a control already chosen inside the dialog.
- Documentation Ask AI links keep the `/docs` path when sharing a guide with an assistant.
- Dropdown opening focus no longer resets a keyboard choice made while the menu is appearing.
- Use singular wording for one affected post in Inbox collection recovery, with localized recovery guidance in every supported language.
- Video Editor project summaries use labeled clip, media and issue counts in every language, including zero and one (F002).
- Reduce the cookie notice footprint and add a small cookie icon, while keeping consent choices and privacy details accessible.
- Include the shared button texture opacity in the initial light and dark theme tokens.
- Keep spaces around the separator between a status update's stage and message in the template preview and exported image.
- Follow the selected icon theme in the cookie preferences disclosure.
- Font uploads show visible keyboard focus on the file selection control.
- Image conversion thumbnail labels fit inside their artwork at desktop and phone sizes.
- Keep marketing heading circles clear of long phrases after responsive resizing.
- Keep image publication and promotion from failing when digest extraction closes the inspection output early.
- Fail marketing browser CI when a test passes only after a retry, matching the application suite.
- Grouping the same Motion layers again keeps their existing group and Undo history, without leaving an empty group.
- Preserve Media search, filters, sort, layout, and page when returning with browser Back or Forward. Keep unfinished search text separate from submitted results, and discard saved discovery state when the signed-in person or Workspace changes.
- Explain when Messages filters or Archived have no matches, with a Clear filters action to return to the inbox. The unfiltered setup state now links to account details. Account feature restrictions keep their existing guidance.
- Motion explains how composition FPS changes affect frame-based duration and new instances. Existing clips keep their inserted frame rate (MT002). Saved timing and preview/export behavior are unchanged.
- Music generation shows the selected starting point instead of always showing Cinematic pulse (MU001). The brief remains editable.
- Unread notifications no longer appear read while the counter reports unread items. The API omits an unset read timestamp, so notification labels, filters and counts agree before and after marking read or reloading.
- Custom writing prompts can be edited without replacing them or starting a post. Corrections retain the prompt’s identity and respect creator, Workspace role and credential permissions.
- Returning from a published post keeps the Published list selected, including browser Back and reload. Detail-return coverage now verifies the existing tab-history repair instead of adding a second navigation fix.
- Popovers preserve a control chosen during opening, so a saved schedule time is not replaced by the first slot.
- Documentation copy buttons report denied clipboard access, offer the original text for manual copying, and let readers retry. Code, heading links and page Markdown show success only after a completed copy. (PostHog 01a0a965-b673-7d82-b332-5da07e8d4a7d)
- HTTP failures report once when request logging and Echo handle the same error. Interrupted response streams retain their actual HTTP status and a separate failure diagnostic; request cancellation is distinguished from independent storage and server timeouts.
- Keep the Publications List tab and address in agreement when switching back to Scheduled. Reload and browser history now retain the selected tab, with explicit tab links taking precedence over the remembered view.
- Rejected Quick Cut overlapping edits and segment imports now explain how to adjust or remove an existing range before retrying. They no longer suggest normalizing a candidate that was never added. QCI001.
- Quick Cut time fields now show the accepted range after rejected edits and Undo. Escape cancels an unfinished time edit, and invalid timecodes explain the accepted format. QCT001.
- Keep Quick Cut source transcripts in the captured local folder or account-scoped browser cache. Cloud project saves exclude these derived words, and replacing a source invalidates its cached transcript.
- Package validation accepts local Turbo caches while retaining the published-file allowlist.
- Editor assistant readiness and preferences use the shared Query cache and central authenticated transport. Read failures retain their HTTP status for retry and recovery, and cancelled editor panels cannot apply a stale readiness result.
- Dependency patch verification reports rejected artifacts directly on standard error, even when the runtime suppresses uncaught exception output.
- Prevent dependency security checks from following linked workspaces while retaining verification of linked package installations.
- Video Editor closes the actions menu after Undo or Redo, including when the selected command becomes disabled.
- Keyboard navigation keeps timeline controls and their focus outline visible on narrow screens. Scrolling waits for the toolbar layout and leaves later focus alone.
- Workflow variable pickers and schema rows distinguish literal dotted keys from nested fields. Either choice resolves its own value without crashing the picker.
- Workflow field errors distinguish explicit null values from absent fields and explain how to correct null values. Existing null guards and literal null values remain unchanged.
- Workflow JSON previews preserve quotes, backslashes, newlines, and Unicode in substituted values. Invalid JSON and embedded values that cannot execute no longer show a resolved JSON preview.
- Workflow run history keeps each saved graph intact while switching runs or returning to the list, without crashing the canvas.
- Merge data explains list order, second-input precedence and replacement of entire nested values before execution.
- Rejected workflow loop connections now explain how to correct the connection and never appear as accepted edges (WFG-001).
- Workflow ports now identify their node, direction and Yes or No branch for assistive technology (WFG-004).
- Opening a pending approval from Workflows run history loads destination accounts so the review opens and shows account names correctly.
- Opening a workflow inspector no longer steals focus from a field after typing begins. Keyboard entry and focus return remain available.
- Adding a workflow step keeps the new step selected and opens its fields instead of returning to the trigger.
- Workflow input ports remain above their node cards so the visible port center accepts pointer connections.
- Workflow post reviews show account and platform names instead of internal destination keys. Identical title and body text appears once; distinct fields remain labelled.
- Post review conflicts now explain that the post changed, instead of asking users to save the workflow. Refresh reloads the post for review without approving it.
- Returning from workspace run details restores keyboard focus to the run card that opened them.
- Newly created workspaces remain in the switcher when returning to an earlier workspace. Updating the signed-in user's profile no longer marks an old workspace inventory as fresh.
- Workflow Sort items rejects mixed text and numeric fields with guidance to use one type throughout the list. Numeric and text sorting keep their own order and preserve equal-item order.

### Changed

- Simplified cookie banners across the app, website, and docs with clearer copy, direct Accept and Decline actions, and cookie-free analytics under More options.
- Split Workflows documentation into a dedicated section with focused guides and template walkthroughs. Keep external automation separate, redirect old guide URLs, and remove Workflows from the landing page Resources menu.
- Simplified public documentation around complete tasks, merged duplicate setup pages, removed unhelpful screenshots, and kept retired links working.
- Shortened Workflow guides and linked repost setup from run management.
- Refreshed the native mobile app with flatter content sections, shared gradient buttons, and a month calendar with a time-ordered daily agenda. Quick capture now scrolls with drafts.
- Posts now brings List and Calendar together with a consistent view switch. On phones, Calendar shows a compact month or week picker and the selected day's posts, including history. Filters stay behind one control, and Publication wording has been replaced with post throughout the app.
- Redesigned social sharing images across the landing page, free tools, platform pages, and documentation with original landing artwork, larger titles, and prominent topic symbols.
- Image Editor guidance distinguishes formatting selected characters from changing the whole layer's font family and size.
- The Meme API filename documentation specifies `.jpg` for both `jpg` and `jpeg` output formats. Existing strict extension validation is unchanged.
- Workflows using Post created with `source.published_at` must change that binding to `source.created_at`. Existing workflow definitions and historical run snapshots are not rewritten. Publication timestamps for feeds, releases and published variants remain unchanged.
- Free tool thumbnails show format changes and tool-specific previews, using the marketing palette and shared icons.
- Advance the Android app to 0.2.49 (51) and update the npm CLI wrapper to install the v7.8.7 release.
- Release the SDK media-copy source type in version 0.3.2.

### Added

- MCP clients can upload local files with `upload_media_base64` when a file picker or public URL is unavailable. Files use the shared media pipeline, with an 8 MiB decoded limit and a 12 MiB request limit.
- Edit open Image and Video projects through MCP or the built-in Assistant, with live canvas updates, source evidence, composed previews, exports and safe undo.
- Reuse favorites and templates, save explicit editing rules and versioned styles, and control suggestions from manual library choices.
- Added durable AI clip suggestions from recording transcripts, with up to three distinct moments, source-word timing, and cancellation and retry. Suggestions remain separate from posts until reviewed.
- Theme testing now offers a temporary color-scheme control for paired themes. Comparing light and dark previews does not change saved appearance or theme assignments; stopping testing restores the saved appearance.
- Free browser tools for video container and codec conversion, audio conversion, soundtrack extraction, silent videos, compression, and media file inspection. Each has a guide, searchable directory entry, and social preview.
- Choose a source video frame, edit it in Image Editor, and return it to the original destination as a cover. Sampled frames help navigation; timestamp-only destinations keep their frame selection. Edited covers never replace the video attachment, and returns reject a post changed during editing.
- New cover text starts with a readable light title on a dark highlight, editable with the existing text controls.
- Review pauses, filler words and possible repeated starts through Clean up recording in Video Editor. Add captions from the review, keep individual suggestions, and apply optional noise reduction and compression with the cuts in one undoable step.
- Find up to three clips from a Quick Cut transcript, preview the selected audio, adjust word-aligned times, and create independent editable clip projects. Reviews and completed links resume on this device; original cuts and source media stay intact.

### Operators

- The built-in editor Assistant uses the configured OpenRouter provider and `OPENPOST_EDITOR_AGENT_MODEL`. Hosted requires a signed-in editor on an active paid plan and records each AI call. External MCP retains ordinary workspace access. Keep the browser project open for editing and rendering.

### Improved

- Scheduling uses a compact calendar with post markers and a daily agenda for scheduled and published posts. Browse past dates, enter an exact time, or pick a saved time slot without scrolling through a full-height time list.
- Filtered Video Editor Library results explain that no items match and offer Clear filters. Recipe management buttons identify their action separately from insertion.
- Workflow history cards show Preview, Live or Test node and the recorded workflow revision before opening a run.

### Security

- Apply the upstream Braces nesting-limit fix to web tooling and mobile dependencies. Security audits verify the installed patch before admitting the advisory for its unchanged upstream version.
- Update DOMPurify, Axios, devalue, and Next.js to patched compatible releases for newly reported sanitization, request handling, serialization, and image-generation vulnerabilities.

## [7.6.2] - 2026-09-30

### Fixed

- Bluesky hashtags are detected the way Bluesky detects them: tags in any script (`#café`, `#日本語`, `#São_Paulo`) are linked whole instead of being cut at the first non-ASCII letter or skipped, a tag must follow a space, number-only tags stay plain text, and a tag longer than 64 characters is left unlinked instead of producing a facet the post record does not allow.
- Bluesky link facets cover the whole URL: links with commas, semicolons or `!` (map coordinates, Wikipedia titles such as `Washington,_D.C.`) are no longer cut at that character, and links on top-level domains longer than six letters (`.digital`, `.network`, `.software`) are linked instead of left as plain text.
- Bluesky direct messages no longer bring in empty messages: entries that `chat.bsky.convo.getMessages` returns for a message the account deleted for itself (`deletedMessageView`) or for a group event such as a member joining (`systemMessageView`) are skipped instead of being stored as blank inbound messages that raise the unread count and send a new-message notification.
- Prevent an older open composer from silently overwriting a newer draft and deleting its thread replies. Saves now use the revision of the content shown in the editor, so concurrent changes open the existing conflict dialog.
- Preserve revision-conflict details in publication API responses so the composer can offer reload, save-as-copy, and overwrite recovery.
- Mastodon posts are measured the way Mastodon measures them: every HTTP(S) link counts as 23 characters and a remote mention such as `@alice@example.social` counts as `@alice`, in publishing validation and in the composer counter. A post with a long link no longer shows as over the 500-character limit while Mastodon would accept it.
- TikTok file uploads larger than 64 MiB follow TikTok's chunk rules: `total_chunk_count` is `video_size / chunk_size` rounded down and the final chunk carries the trailing bytes, instead of an extra small chunk of leftover bytes that the declared count does not allow.

## [7.6.1] - 2026-09-30

### Security

- Update locked brace-expansion build dependencies to versions that fix the reported denial-of-service flaws.

### Improved

- Add polls from an icon beside the composer media button, keeping the writing area clear.

## [7.5.2] - 2026-09-29

### Fixed

- Updated the Android app's Expo dependencies to the supported SDK patch versions.
- Prevent blank Video Editor preview frames at cuts by preparing adjacent clips before playback reaches them.
- Resume preview audio when playback starts, preventing silent or stalled video after the browser suspends its audio context.
- Show timeline fade handles only on selected, editable clips.
- Place new auto-captions and imported subtitles above video, with compact caption tracks.
- Separating or unlinking audio no longer restores a second copy of the video's sound. Linked audio from a different recording source no longer silences embedded screen audio.
- Clip context menus stay inside narrow phone screens when opened with the keyboard.
- Video Editor property diamonds now add or remove a keyframe at the playhead, with a filled diamond at a saved key. Moving the playhead and changing an animated property creates the next key.
- Adding a first keyframe preserves the current value, including text size, crop, audio gain, shape paths, and effect controls. Text, shape, and background inspectors follow and edit animated values at the playhead.
- Scale and anchor keys preserve existing clip geometry and can be copied and pasted with both axes.
- Modal backdrops stay dark when an older custom theme contains a light scrim color.

### Added

- Drag Video Editor track names to reorder layers. Escape cancels the drag, and Undo restores the previous order.
- Detach audio from a video clip's context menu, then link or unlink the clips to edit them together or separately. Detaching preserves source timing, speed, volume automation, and audio processing, with Undo.

### Improved

- AI text accepts general system and user messages. AI decisions use Jev with recorded probability and usage. Shared text, image caption, and meme generation defaults now use Luna 6; explicit model settings stay unchanged.
- Organize workflow canvases, rename steps in their header, and use node context menus to add, duplicate, or delete with undo.
- Write values and insert searchable variable chips in one field editor. Recipes add editable groups of steps for drafts, review, digests, and data preparation.
- Workflow drafts use the composer's Social Set picker and provider settings. Each run creates posts with the selected set's current accounts and defaults.
- Workflow scheduling preserves native validation messages and destination outcomes.
- Workflow keyboard shortcuts support undo, redo, save, node duplication and deletion. Canvas moves and organization can be undone without interfering with text fields or nested dialogs.
- Node names and save status stay readable on narrow screens.
- Workflow previews stay centered as cards resize. Node categories use distinct theme colors and clearer symbols across the canvas, templates, runs, and node picker.
- The landing-page workflow tour shows a release branching into an announcement or a short update, each with a draft and review step.

### Changed

- Recorder microphone audio stays with the camera, or with the screen when the camera is off. Screen-only recordings mix system sound and microphone audio. Microphone-only recordings remain audio files.

## [7.4.2] - 2026-09-29

### Fixed

- Keep generated captions aligned in preview and export when their source clip starts later in the timeline. Trim exported captions to the retained clip.
- Fix Motion ruler seeking and preserve authored composition duration in full and partial exports.
- Keep transcript cuts tied to the correct source instance and retained caption range.
- Explain silent recordings before downloading a transcription model and show the model download size before transcription starts.
- Keep playback controls and project duration consistent with the active Motion composition.
- Prevent accidental fades when grabbing an unselected clip near its corner. Insert new recordings above existing visuals with distinct, short track names.
- Cameras, screen sharing, and microphone monitoring stop before the recording finishes saving. Capture duration no longer includes storage delays.
- Saving a new recording no longer briefly displays recovery warnings. Preparing previews no longer counts as a media issue.
- Kept Video Editor asset panels, transcript controls, timeline tracks, and the overview within the window at small sizes. Phone Assets now uses the available panel space, and long controls scroll within their own panel.
- Prevented the audio mixer, beat controls, and marker details from pushing timeline navigation below the window.
- Kept transcript words clickable in short panels by letting search and word actions scroll with the text when there is not enough room to pin them.
- Kept the selected Video Editor asset panel open when choosing it again from More.
- Kept Video Editor clips selectable on touch screens by moving track-height resizing into the track menu. The mouse resize handle stays on the track edge.
- Preserved source timing when trimming reversed clips and speed ramps, including ramps with implicit boundary points and very slow reversed clips.
- Modal backdrops now darken the page in dark mode instead of washing it out with white.

### Changed

- Read and edit video transcripts as flowing text. Click words to seek, drag or Shift-click to select, correct captions, add selected text to the timeline, or cut the matching footage with undo. Search, playback following, pause markers, and detailed caption controls stay within the same panel.
- Simplify the Video Editor asset rail and Motion layer rows. Show placement guidance, rejected drop feedback, the active Motion composition, and skim time. Remember the selected panel, playhead, zoom, and scroll position on this device.
- Video recording prefers native H.264 when supported and appends capture data in a storage worker, reducing encoding and disk work while preserving recovery files.
- The Video Editor recorder separates source setup, recording controls, and saving progress, with fewer controls visible during capture.
- Hosted registration temporarily collects emails for the launch waitlist while the remaining social platform approvals are completed. Signups need no password or verification email. Existing accounts can still sign in, and self-hosted registration is unchanged.
- Waitlist emails are saved once and sent to the configured billing Discord channel through the job queue. Set `OPENPOST_HOSTED_WAITLIST_ENABLED=false` to reopen Hosted registration.
- Updated the Android package to 0.2.47 (49) for the shared API and built-in theme changes in this release.
- The landing-page tour now shows a small release-to-draft workflow. Workflows has a dedicated feature section, matching artwork, share previews, and links from the documentation home and README.

### Improved

- Simplified Video Editor properties with expandable crop, playback, appearance, anchor, pitch, and advanced audio controls. Modified crop, playback, and appearance settings stay marked when closed.
- Reduced preview toolbar clutter while keeping frame capture and in/out actions in its menu. Scene detection is available from clip actions.
- Made transcript setup start with language and Auto-captions, with model settings under Advanced and download size visible. Existing transcripts keep generation setup collapsed so the words stay in view.

### Added

- Canvas format presets for landscape, vertical, square, and feed videos. Applying a format preserves frame rate and clip placement and can be undone in one step.
- Trim a selected Video Editor clip's start or end to the playhead from Properties. Linked audio and attached captions follow the trim, later clips stay in place, and Undo restores the whole edit.
- Add media at the playhead or at the end of the sequence from its menu. The source monitor can also append a marked range.
- Illustrated Workflows guide and examples for feed digests, AI decisions, custom API data, and scheduling after review.

### Security

- Updated the Undici build-tool dependency to 7.29.1 to fix GHSA-3wwx-pv8p-q78v.
- Updated the fast-uri build-tool dependency to 3.1.7 to fix URI authority parsing vulnerabilities.

## [7.3.1] - 2026-09-28

### Fixes

- Automatically display Arabic and Hebrew post text right to left in the composer and social previews, including mixed English words and paragraphs.
- Show the provider, account identity, and avatar when choosing workflow destinations.
- Preserve publishing failures through retries and keep external requests from repeating after an uncertain outcome. Cancellation fences new external effects and response snapshots redact saved credentials.
- Retry temporary Threads carousel assembly failures and Instagram media-not-ready rejections with bounded backoff, reusing the prepared media containers.
- Limit Meta propagation retries to confirmed readiness rejections so uncertain network or server failures cannot repeat a publish.
- Give the JavaScript engine a separate startup budget so cold compilation does not cause valid code to time out. User code keeps its two-second execution limit.
- Keep JSON intact when inserting variables, validate against the current source data, and accept nested field outputs. Canvas attention matches field errors, and invalid AI responses retain usage with a failed outcome.
- Keep graph previews readable, expose undo and redo on phones, and reopen node settings on the configuration tab.

### Fixed

- Preserve fades, linked audio, captions, overlapping audio, imported subtitles, gaps and locked tracks through splits and transcript cuts. Prevent the production-only preview crash during timeline edits.
- Keep the viewing position when undoing edits, support timeline Select All and cancelable marquee selection, and update paused text previews.
- Restore cloud media playback and prepared audio/Lottie metadata when reopening projects, including multiple project assets that share uploaded media.
- Restore Kokoro pronunciation data and compatible Parakeet model loading, and keep transcription failures visible.
- Keep Color and Source controls reachable, align Motion keyframes and layer rows, place new titles above video, and improve recorder storage and export feedback.
- Accept frame-rounding differences at verified audio EOF without hiding genuinely truncated sources.
- Keep Motion marquee selection after releasing the pointer, restore selection when canceled, and accept valid binary audio that contains SVG-like bytes.
- Split long auto-captions into timed cues instead of discarding spoken words behind an ellipsis.
- Cloud autosave and preview-thumbnail updates preserve the Image Editor text cursor so typing can continue without reselecting the text.
- Image Editor crop controls now apply, cancel, reset, change aspect ratio, and resize by dragging without losing the active crop session.
- Crop aspect presets keep their ratio while resizing with the pointer or keyboard, and the first choice keeps its correct label.
- On phones, the Color workspace keeps space for the live canvas when the page strip is expanded. Short windows compact the strip while keeping grading controls reachable.
- The Image Editor library no longer describes saved designs as video projects while loading.
- Video Editor splits selected clips and their linked media without cutting unrelated tracks. With no selection, split still cuts all unlocked clips at the playhead.
- Video Editor remembers the active sequence and the Edit return destination from Motion on this device when reopening a project.
- Motion labels empty-composition creation as "New composition", distinct from "Create from selection". Transition feedback now explains that one clip must be selected.
- Motion timeline and creation dialogs use editor theme surfaces and readable text in light and dark modes.
- Timer previews retain their authored size and keep counting after scrubbing, using the same preview renderer during hover and playback.
- Video Editor playback menus stay within the viewport and scroll internally, including expanded voiceover settings.
- Read a link card's Open Graph title and description whole when they contain an apostrophe, such as "The world's best", which was cut at the apostrophe, and decode HTML entities in them and in the page title, so a LinkedIn article card no longer shows "Tom &amp; Jerry" or "Don&#39;t". A `data-content` attribute is no longer read as the value, and an unquoted `content=` value is read.
- Detect a link card URL that contains parentheses, such as a Wikipedia article link, whole. Detection stopped at the first ")", so "https://en.wikipedia.org/wiki/Go_(programming_language)" became a broken link missing its closing parenthesis; a ")" is now dropped only when it closes text around the link.
- Link an imported Bluesky post through the account's DID when Bluesky reports its handle as `handle.invalid`, which it does when a custom-domain handle stops verifying. The post's link was built from that handle and did not open.
- Keep the paragraph and line breaks of imported Mastodon posts. Only the HTML tags were removed, so every paragraph and line of a status ran together into one line with no space between them.
- Reset the post-import read budget at the start of the UTC day, when an account whose budget ran out is retried. The budget rolled over 24 hours after its first read instead, so it was still spent at that midnight retry and the import waited another full day.

### Features

- Rebuild Workflows as a full-screen editor with a compact toolbar, searchable node picker, drag-to-add connections, required-field attention, variable chips, a large node-inspection modal with input/output panels, and graph previews for templates and runs.
- Add scheduled, new-post, and failed-publication triggers; AI text and decisions; HTTP requests with cURL import; isolated JavaScript; and content/data transformations. Add digest, relevance-review, API-to-post, and weekly draft templates.
- Manage encrypted GitHub and custom API credentials on a Connections page. Restrict custom credentials to a selected HTTPS host and replace secrets without rebuilding workflows.
- Test individual data, HTTP, feed, and AI nodes without running later publishing steps. Record AI token usage and provider-reported costs without imposing a spending cap.

### Operations

- Migration 146 adds credential metadata, external-effect receipts, and workflow AI usage. Existing repost policies, grants, executions, and per-post overrides retain their native owners and IDs. Pause workflows and finish or cancel their runs before rolling back to a version without these node types.

## [7.2.4] - 2026-09-28

### Added

- Native workflows with GitHub releases, RSS/Atom, manual runs, and published-post sources. Build content flows with drafts, AI writing, review, scheduling, conditions, waits, metrics, and prepared replies.
- A visual workflow editor, starting templates, previews without publishing effects, and run inspection with revision-bound approval. Runs persist across worker restarts and use OpenPost's native publishing rules.
- Move existing repost rules, grants, templates, and run history into Workflows without restarting deliveries. Preserve rule identity on edits, reject stale changes, and recover workflow drafts after Social Set changes.

### Fixed

- Saving a paused repost rule no longer enables it through the database default.
- GitHub sources fetch smaller release pages to handle repositories with large asset histories. Source errors no longer block editor autosave or offer unrelated save recovery actions.

### Changed

- Put common editing tools first in the Image and Video Editor toolbars, keep related tools together, and move specialized tools later in the list.
- Made the website Resources menu more compact, with clearer link groups and icons.

## [7.1.0] - 2026-09-27

### Added

- Create a shared poll in the composer and choose a native poll, custom poll, text version, or post without a poll for each destination. Drafts preserve unfinished choices; publishing requires resolving them.
- Video Editor library with favorites, collections, recent items, saved text styles, effects, animations, transitions, timers and reusable blocks. Saved source files stay available on this device and are copied into the destination project when reused.
- Native countdowns, count-up timers, rings, progress bars, bomb and tomato timers, with editable styling, completion holds and attached countdown sounds.
- Reusable blocks expose text, color and supported hold durations without changing other instances. Repeat places a previewed batch with count, gap and an optional end boundary, with one Undo.
- Open the composed current video frame in Image Editor from the preview controls. Export includes editable chapters generated from named markers and the selected render range.

### Fixed

- Preserve commas in poll answers and show each thread segment's own poll in previews.
- Send LinkedIn poll questions separately from post commentary and use its supported seven-day and fourteen-day duration values.
- Keep poll choices and independent account polls through saving, reopening, copying, and canonical API edits.
- Transitions between text or shapes keep both source images instead of replacing the outgoing image with the incoming one.
- Nested sequences retain their duration in seconds when inserted into a project with a different frame rate.
- Keep saved cloud video assets available after reopening a project instead of asking for local files.
- Prevent the timeline menu from scrolling the editor into an accidental command, and keep short clip bodies available for dragging.
- Refresh paused color comparisons immediately and show caption job progress for the selected clip.
- Show progress and cancellation for cloud project bundle exports, including cancellation of original-media downloads.
- Duplicate Motion layers at their original timing on new tracks and select the copies.
- Open the effect inspector after applying an effect and treat a double-click as one insertion.
- Refresh an imported LUT when its dimensions change, so stale colors cannot survive a dimension mismatch.
- Prevent concurrent welcome confirmations with different keys from creating multiple first Workspaces for one user.
- Published TypeScript SDK 0.3.1 with the stalled-response timeout fix.

### Changed

- Image and Video Editor eyedroppers show a larger pixel grid with a center crosshair and exact color value before selection. The preview stays inside the window near its edges.
- The free image color picker uses the same magnifier for hover and keyboard sampling without changing the selected color on hover.
- Video exports reuse unchanged title, caption, and shape pixels while preserving animation, karaoke timing, and font updates.
- Reuse the Video Editor composition lookup index until the composition registry changes.
- Reduce repeated GPU texture uploads when video and image edits use multiple Curves, LUT, gradient-map, or ASCII effects. Keep texture reuse bounded by count and memory.
- Reuse color-effect buffers during preview and export to reduce per-frame allocations.

### Improved

- Favorites sit in the corner of Video Editor catalog cards, with keyboard access and full-size touch targets.
- Bomb and tomato timers have dimensional shading, detailed materials, animated sparks and completion particles.
- Timer appearance controls include independent colors, progress thickness, segments, rounded ends, ring angle, number visibility and completion effects. Existing font, position, timing and saved-library controls remain available.

### Security

- Stop serving original media, thumbnails, and video posters after access is denied. Previously, error responses could include private file bytes when the media ID was known, even without valid credentials.
- Reject HTML and XML media uploads, including generic MIME declarations and duplicate uploads. Serve existing active documents and unknown file types as downloads with restrictive browser headers. Thanks to Hamza for privately reporting the stored XSS.

## [7.0.1] - 2026-09-27

### Fixed

- MCP publication variants accept explicit output formats and format locks.
- The composer preserves saved publication alt text and destination-specific media descriptions.
- Composer capability checks include each destination's effective text and attachments.
- Media editing reopens an existing image design, and workspace designs can be deleted from the editor library.
- Source associations are recorded for new editing designs. Older designs remain available and removable; the first Edit after upgrading may create one new design.
- Published records can be removed from OpenPost without deleting posts on social networks.
- Facebook and Instagram image posts no longer inherit Reel settings or reject inline links as unsupported native link settings.
- Failed video encodes release the submitted frame instead of keeping its native video memory open.
- Audio exports no longer reject complete clips or shift their start by one sample when timeline boundaries accumulate floating-point rounding errors.
- Preview sidebars and mobile navigation now follow the selected preview width. Media keeps its natural proportions, attachment collections remain visible, and warnings, polls, thread settings, events, and offers reflect the authored content.
- Composer previews preserve the selected destination format, joined segments, and cleared attachments.
- Guest Image Editor releases local media URLs when their last open view closes, while keeping images available across overlapping views.
- Canceling an Image Editor export also stops archive creation before a download starts. Multi-page previews retain only the previewed page, and export memory checks account for encoded pages and archive buffers.
- Workspace brand controls become available when their data finishes loading after a newly created design opens.
- Meme drafts save before the composer picker closes. Animated memes can return to a publication, and saved meme recipes retain their image slots and source media.
- Self-hosting backup instructions now distinguish the guide's bind mount from the named volume used by the repository Compose file and platform recipes.
- Free text tools now use the same platform character limits and counting rules as the composer. Long drafts also split faster.
- Mobile Video Project uploads now stop when the server rejects the asset upload start, and malformed capture queues remain on-device instead of being treated as empty and overwritten.
- PeerTube video posts now read stored media in bounded chunks during resumable uploads, so publishing works without loading the whole video into memory.
- Provider certification now requires fresh evidence when the required approval tier changes.
- Retrying a publication keeps its original date. A failed finalization returns an error so the job can retry without sending an already published variant again.
- Keep replies typed while an earlier message or engagement reply is sending.
- Clear the selected conversation when message filters change, and stop pending engagement searches from carrying into another Workspace.
- Worker recovery checks the lease again before failing a stale job or marking its provider writes ambiguous. A renewed worker lease keeps the job active.
- The CLI streams media files through upload sessions instead of buffering the full multipart request in memory.
- Documentation link checks now catch links to folders that have no page, while allowing indexless navigation groups.
- Instagram Inbox now checks all permissions Meta requires to read conversations, so accounts missing `pages_manage_metadata` ask to reconnect before message sync.
- Meta publishing failures now report the specific cause and recovery action: expired tokens reconnect, lost Page roles and checkpointed accounts ask for reconnection, policy blocks stay terminal, and transient outages keep retrying. Raw provider error bodies are never retained.
- Keep transform values readable in narrow inspectors and show playback position and total duration in matching frame timecodes.
- Explain canceled or blocked screen sharing without falsely reporting denied camera or microphone access, consistently in the editor and standalone recorder.
- Make Shift-click toggle timeline selection and plain clicks narrow it without breaking group drags. Preserve Motion group spacing and linked source boundaries across repeated drag and trim updates, and keep locked layers selectable.
- Keep Undo, Redo, Save, and Export available after focusing editor controls, while preserving native text editing and local keyboard controls in Video Editor and Quick Cut.
- Recover metadata and binary reads invalidated by concurrent file replacement. Serialize JSON reads with saves, while preserving real permission, corruption, and persistent read errors.
- Free social preview pages keep one page heading while preserving the headings shown inside platform previews.
- Public site builds stay within Cloudflare Pages' header-rule limit while preserving Markdown content types for marketing and documentation.
- The homepage screenshot tour keeps its controls in the initial page layout, avoiding a shift when JavaScript starts.
- Documentation navigation has readable active-link contrast and an accessible GitHub icon.
- Older documentation URLs redirect again after consolidating rules within Cloudflare's limit.
- Sanitize provider transport errors in the X, LinkedIn, PeerTube, Pinterest, and connector HTTP helpers so failing requests no longer leak signed upload or connector URLs into errors and logs.
- SDK request timeouts now include reading response bodies, so a server that sends headers but stalls its body cannot leave calls pending indefinitely.
- TikTok accounts connect with the publishing scopes alone. The profile falls back to the Login Kit identity fields when the Display API username scope is missing, completed Direct Post videos keep the provider publish ID when `video.list` reconciliation is unavailable, and analytics explain the missing Display API scopes instead of blocking the connection.
- Correct the default X Post video limits to 20 minutes / 8 GiB standard and 125 minutes / 16 GiB subscribed, matching X's documented `tweet_video` caps. The previous 512 MiB / 140-second defaults describe Direct Message video, which OpenPost never uploads.

### Changed

- Image Editor pencil strokes process only the affected area, reducing work on large canvases while preserving pressure, texture, selection clipping, and undo.
- Page and template thumbnails grade images at the resolution needed for their crop and size. Interactive editing and exports retain full-resolution pixels.
- Moving, resizing, or changing an image layer's opacity reuses its color grade and blur when their inputs are unchanged.
- Editor operations expose opt-in local Performance traces. Development builds also offer a Svelte DOM update scanner through `renderScan=1`.
- Video exports and composited previews reuse sequential decoding instead of decoding from the previous keyframe for every frame. Reversed clips use bounded frame windows, and finished clips and nested compositions release their decoders.
- Forward video rendering transforms only requested source frames and passes native frames to the compositor, avoiding canvas work for frames skipped by the timeline frame rate or playback speed.
- Reversed clips cache the source frames the timeline will actually display, including speed ramps, reducing repeated decoding within the same memory limit.
- Preview proxies include seek points every quarter second while preserving source frames and timing.
- Full-resolution exports, previews, guides, selections, and page tools use each page's own size. Existing designs keep their current page sizes.
- Page actions remain reachable on narrow phones. Dropping an image onto another page clears the previous selection and fits the new page.
- Image Editor exports package pages and project media without blocking the editor on large ZIP compression or recompressing encoded images and video.
- Image Editor selection moves, paint erasing, and selected-layer color sampling use the affected pixels instead of scanning or reading the full canvas.
- Reworded user-facing copy from Publication to Post and from Rendition to Variant across MCP docs, product copy, marketing, the launch kit, and surface-parity prose. Code identifiers, routes, and API shapes are unchanged. MCP guides now reference the `create_post`, `list_posts`, `get_post`, `update_post`, `set_post_variants`, `reply_to_variant`, `validate_post`, `schedule_post`, `cancel_post`, `publish_post_now`, `list_post_events`, and `list_variant_comments` tools with the `adapt_post_variants` prompt and the `post_id`, `variant_id`, and `variants[]` arguments. Launch-kit samples moved from `docs/launch-kit/renditions/` to `docs/launch-kit/variants/`.
- MCP assistant-facing operations now use post/variant naming: `create_post`, `list_posts`, `get_post`, `update_post`, `set_post_variants`, `reply_to_variant`, `validate_post`, `schedule_post`, `cancel_post`, `publish_post_now`, `list_post_events`, and `list_variant_comments`, plus the `adapt_post_variants` prompt. Argument keys are renamed to match (`post_id`, `variant_id`, `variants`, `failed_variant_count`), and every tool descriptor carries an `idempotentHint` annotation alongside the existing safety hints. The scheduler widget accepts a `variants` view alias.
- Retired `publication_*`/`rendition_*` operation names, the `adapt_platform_renditions` prompt, and the old argument keys remain callable as permanent back-compat aliases (new key wins when both are sent), but are no longer advertised. Structured output keeps the top-level `publication` and `publications` keys. REST paths and bodies, OpenAPI, CLI nouns, database columns, and internal identifiers are unchanged.
- MCP marks every state-changing operation `destructiveHint=true`, keeps `openWorldHint` for operations that reach external provider systems only, and requires a machine-enforceable `confirm=true` second call for `delete_post`, `publish_post_now`, `delete_media`, and `delete_comment`.
- MCP `list_posts` constrains `status` and `content_profile` to enums so typos fail with `-32602`, and `create_post` documents that `scheduled_at` only stores a desired time while `schedule_post` validates and enqueues.
- MCP `render_local_media_upload` is read-only end to end: it needs only workspace read access and stays visible to `mcp:read` connections, while the upload-ticket tool remains `mcp:full` only.
- MCP read paging is now consistent: `list_posts` and `list_media` default to 20 and cap at 100, while `list_post_events` is explicitly 100/200.
- MCP provider catalog, social account, and readiness descriptions name each other as next steps; `list_posts` and `validate_post` failure text names `get_post` for delivery detail and `retry_failed_variants` for safe retries.
- MCP clarifies widget renderer scope: both render tools are read-only and visible to `mcp:read`, while the upload ticket tool stays app-only and requires `mcp:full`.
- MCP OAuth has no per-client allow-listing: any standards-compliant OAuth client can connect, and the recorded client name is attribution only.
- Marketing feature screenshots load sizes suited to the visitor's screen.
- Documentation search loads when opened, reducing the JavaScript needed for an initial page view.

### Added

- Pinterest, Reddit, and Google Business Profile post previews, plus dedicated page layouts for every preview platform.
- Free platform-specific post preview tools with card and full-page views, phone, tablet, and desktop widths, and light and dark appearances.
- Live compact previews in the publication composer, with a full-page preview that follows edits.
- Image Editor pages can have different canvas sizes within one design. Resize the active page with Fit, Fill, Keep size, or Stretch, and see each page's size in the page strip.
- Save workspace layer-effect presets with blend modes, shadows, and outlines. Apply a preset with one undo step, update it from a layer, or delete it without changing layers that already use it.
- Select part of a text layer in the Image Editor canvas or Text field to set its weight, italic style, underline, or color without changing the rest of the layer. Emphasis survives text edits, undo, saved designs, portable projects, and image export.
- Screenshot templates for messages, group chats, receipts, and status pages. Edit structured fields with a live preview, undo and redo, light or dark artwork, and automatic image height or fixed social shapes.
- Workspace designs with automatic saving and conflict protection. Download PNGs, save editable exports to Media, or return them to a publication without losing the composer draft.
- Image messages and profile photos for every chat participant. Choose, replace, or remove photos from Media, preserve them in saved designs and PNGs, and retain source images for editable exports.
- Memes now appear in Templates and use the same saved workspace drafts, undo and redo, image picker, and export controls as chats, receipts, and status pages. Existing memes can be reopened as editable copies from Media.
- Instagram and YouTube posts can now publish a first comment as a child operation of the same publish flow.
- Facebook link posts retry without the link-card attachment when the provider rejects the scrape, and LinkedIn link posts resolve their preview the same way, so link shares degrade to text posts instead of failing.
- Add a gated Google Business Profile provider (`googlebusiness`) for controlled development and certification: OAuth connection with location selection, STANDARD/EVENT/OFFER local post validation, and create-then-reconcile publishing. Delivery stays disabled until Google API access and live certification are complete.
- MCP `list_publications` now pages with an opaque `cursor` input and `has_more`, `next_cursor`, and `total_count` outputs, defaulting to 20 items per response and capping at 100. Assistants review large queues by following `next_cursor` over narrow windows instead of requesting wide unbounded windows.
- MCP `list_publications` items now include a safe failure summary: `failed_rendition_count` plus the curated `error_kind`, `error_action`, and `error_message` of the first failed destination. Raw provider response bodies are never exposed.
- MCP execute-mode mutations accept an optional `idempotency_key` routed into the existing REST idempotency path, so retried `create_post`, `update_post`, `set_post_variants`, `schedule_post`, `cancel_post`, `publish_post_now`, `reply_to_variant`, comment actions, `upload_media_from_url`, and upload-ticket calls replay the stored result instead of running twice.
- MCP can now delete posts through `delete_post` (post ID plus expected revision with a `confirm=true` second call), manage media through `get_media`, `update_media` (favorite, alt text), and `delete_media` (with `confirm=true`), and retry delivery through `retry_failed_variants` and `retry_variant` using the post-action shape.
- MCP `schedule_post` and `publish_post_now` accept `dry_run` to validate readiness without enqueueing, and post results accept `detail: summary|full` to choose between the unified summary plus job ID shape and the complete post.
- MCP comment mutations now report `job_id` instead of `id`, and every post mutation returns the unified summary plus job ID shape.
- MCP `list_media` and `list_post_events` now page with an opaque `cursor` input and `has_more`, `next_cursor`, and `total_count` outputs, using the same shape as `list_posts`. Events default to 100 items per response and cap at 200.
- MCP `list_variant_comments` accepts a `limit` input (1-100, default 50); results beyond the limit are truncated in provider order and the response text notes the truncation.
- MCP `get_post_metrics` returns stored analytics per variant (normalized `views`, `reactions`, `engagements`, `impressions`, and `reach`) plus post totals, reading stored snapshots without provider calls.
- MCP `get_dashboard_link` builds an app-origin dashboard URL for `post`, `media`, `account`, and `calendar` views so agents can hand users a link to the visualization.
- MCP `search_docs` searches a curated offline registry of documentation and assistant skill pages, returning titles, `/docs` paths, and snippets.
- MCP documents recommended toolsets per client (direct `/mcp` for full-catalog clients, compact `/mcp/code` for constrained ones) and records the accepted gaps: no account connect/disconnect, no bulk operations, and no webhook tools.
- Native post imports as a separate opt-in library, independent of Analytics. Enabling imports on a Bluesky or Mastodon account stores its native posts (published after opt-in only, never backfilled) in a read-only imported-posts library with per-account checkpoints, daily read budgets, and loop protection against posts published through OpenPost. X native reads stay disabled by the read-cost policy; Threads, Instagram, Facebook, LinkedIn, TikTok, YouTube, and Pinterest are explicit TODOs.
- TikTok authorization is now capability-driven: the login request asks for the publishing scopes (`user.info.basic`, `video.publish`, `video.upload`) plus the optional Display API scopes (`user.info.profile`, `user.info.stats`, `video.list`). Set `OPENPOST_DISABLE_TIKTOK_DISPLAY_API=true` when the TikTok app has no Display API approval so the request asks only for what TikTok can grant.

### Improved

- Browse free tools in a searchable grid with editor screenshots, image examples, network icons, and compact phone layouts.
- Devenv shell entry no longer waits for another worktree's active Turbo task before starting commands. Explicit `cache-prune` still waits to enforce the cache limit.

## [6.3.0] - 2026-09-26

### Changed

- Image Editor pencil strokes process only the affected area, reducing work on large canvases while preserving pressure, texture, selection clipping, and undo.
- Page and template thumbnails grade images at the resolution needed for their crop and size. Interactive editing and exports retain full-resolution pixels.
- Moving, resizing, or changing an image layer's opacity reuses its color grade and blur when their inputs are unchanged.
- Reworded user-facing copy from Publication to Post and from Rendition to Variant across MCP docs, product copy, marketing, the launch kit, and surface-parity prose. Code identifiers, routes, and API shapes are unchanged. MCP guides now reference the `create_post`, `list_posts`, `get_post`, `update_post`, `set_post_variants`, `reply_to_variant`, `validate_post`, `schedule_post`, `cancel_post`, `publish_post_now`, `list_post_events`, and `list_variant_comments` tools with the `adapt_post_variants` prompt and the `post_id`, `variant_id`, and `variants[]` arguments. Launch-kit samples moved from `docs/launch-kit/renditions/` to `docs/launch-kit/variants/`.
- MCP assistant-facing operations now use post/variant naming: `create_post`, `list_posts`, `get_post`, `update_post`, `set_post_variants`, `reply_to_variant`, `validate_post`, `schedule_post`, `cancel_post`, `publish_post_now`, `list_post_events`, and `list_variant_comments`, plus the `adapt_post_variants` prompt. Argument keys are renamed to match (`post_id`, `variant_id`, `variants`, `failed_variant_count`), and every tool descriptor carries an `idempotentHint` annotation alongside the existing safety hints. The scheduler widget accepts a `variants` view alias.
- Retired `publication_*`/`rendition_*` operation names, the `adapt_platform_renditions` prompt, and the old argument keys remain callable as permanent back-compat aliases (new key wins when both are sent), but are no longer advertised. Structured output keeps the top-level `publication` and `publications` keys. REST paths and bodies, OpenAPI, CLI nouns, database columns, and internal identifiers are unchanged.
- MCP marks every state-changing operation `destructiveHint=true`, keeps `openWorldHint` for operations that reach external provider systems only, and requires a machine-enforceable `confirm=true` second call for `delete_post`, `publish_post_now`, `delete_media`, and `delete_comment`.
- MCP `list_posts` constrains `status` and `content_profile` to enums so typos fail with `-32602`, and `create_post` documents that `scheduled_at` only stores a desired time while `schedule_post` validates and enqueues.
- MCP `render_local_media_upload` is read-only end to end: it needs only workspace read access and stays visible to `mcp:read` connections, while the upload-ticket tool remains `mcp:full` only.
- MCP read paging is now consistent: `list_posts` and `list_media` default to 20 and cap at 100, while `list_post_events` is explicitly 100/200.
- MCP provider catalog, social account, and readiness descriptions name each other as next steps; `list_posts` and `validate_post` failure text names `get_post` for delivery detail and `retry_failed_variants` for safe retries.
- MCP clarifies widget renderer scope: both render tools are read-only and visible to `mcp:read`, while the upload ticket tool stays app-only and requires `mcp:full`.
- MCP OAuth has no per-client allow-listing: any standards-compliant OAuth client can connect, and the recorded client name is attribution only.
- Marketing feature screenshots load sizes suited to the visitor's screen.
- Documentation search loads when opened, reducing the JavaScript needed for an initial page view.

### Fixed

- Exposed the Video Editor background browser as a named group so its accessible label reaches assistive technology instead of being silently ignored.
- Exposed the Video Editor bento layout preset picker as a named group so its accessible label reaches assistive technology instead of being silently ignored.
- Count Bluesky post text in grapheme clusters, the unit of its 300-character limit, in both publishing validation and the composer counter. Emoji with skin tones, flags and ZWJ sequences were counted as two to seven characters each, so posts Bluesky accepts were rejected as over the limit.
- Month-grid publication buttons now include the destination account count in their accessible name (for example "Launch week post · 2 accounts") instead of only the post title. The avatar stack inside the button is decorative and hidden from assistive technology.
- Day-drawer publication rows now expose the account count as screen-reader text instead of an `aria-label` on a role-less span, which assistive technology silently ignored.
- Expose the Video Editor caption preset picker as a named group so its accessible label reaches assistive technology.
- Exposed the Video Editor clip properties container as a named group so its accessible label reaches assistive technology instead of being silently ignored.
- Gave the timeline clip volume slider PageUp/PageDown keyboard support: PageUp raises and PageDown lowers the clip volume by six decibels, matching the audio mixer fader large-step convention alongside the existing arrow, Home, and End keys.
- Exposed the Video Editor color presets picker as a named group so its accessible label reaches assistive technology.
- Gave the editor color wheel slider full WAI-ARIA keyboard support: PageUp and PageDown now move the value in large steps (ten times the arrow-key step), completing the Home/End support it already had and matching the shared knob control.
- Restored the composer's "Workspace changed" confirmation after discard-and-switch: the notice now survives the app-shell reload that workspace switches trigger, so scheduling/attachment resets are announced instead of silently dropped.
- Re-enabled the skipped `an in-flight autosave cannot attach an old-workspace draft after switching` E2E, which proves the notice appears, the late first-workspace save never attaches to the URL, and follow-up typing saves into the new workspace.
- Video Editor composition control override fields now expose the control name as an explicit accessible name, instead of relying on the default-value placeholder alone so screen-reader users keep the label while typing.
- Exposed the Video Editor composition work-area lane as a named group so its timeline-range label reaches assistive technology instead of being silently ignored.
- Exposed the Video Editor composition layer sidebar as a named group so its layers label reaches assistive technology instead of being silently ignored.
- Exposed the Video Editor composition dimensions strip as a named group so its "Composition dimensions" label reaches assistive technology instead of being silently ignored.
- Gave the Video Editor composition timeline layer-tools container an explicit `toolbar` role so its "Layer tools" label is exposed to assistive technology instead of being silently ignored on a role-less `div`.
- Video Editor on-canvas crop handles now support PageUp/PageDown large steps and Home/End bound jumps, completing their WAI-ARIA slider keyboard contract alongside the existing arrow and shift-arrow nudges.
- Gave Video Editor curves points full WAI-ARIA slider keyboard support: PageUp and PageDown move the output in large steps, Home jumps to minimum output, and End jumps to maximum output, matching the shared knob and color wheel controls.
- Expose the workspace and organization delete dialog loading indicators as live statuses so their "Loading..." label reaches assistive technology instead of being silently ignored on a role-less container.
- Video Editor scene browser and keyboard shortcut search fields now expose an explicit accessible name, instead of relying on the placeholder alone so screen-reader users keep the label while typing.
- Exposed the Video Editor effect browser as a named group so its Effects label reaches assistive technology instead of being silently ignored on a role-less container.
- The Video Editor effects panel "Modified from defaults" indicator now exposes its label through `role="img"`. The label was previously set on a role-less wrapper around an aria-hidden dot, so assistive technology silently ignored it and a tweaked effect was announced without its modified state.
- Exposed the Video Editor expression dimensions strip as a named group so its accessible label reaches assistive technology.
- Video Editor fade handles and audio fade curve dots now support PageUp and PageDown: fade durations jump one second, curve dots move ten arrow steps, matching the knob, color wheel, curves, ruler, and mini-timeline sliders.
- Expose the Grow profile card follower counts and reason chips as named groups so their accessible labels reach assistive technology.
- Gave the Video Editor qualifier hue-band slider full WAI-ARIA keyboard support: PageUp/PageDown now move the key hue in large steps, alongside the existing arrow small steps and Home/End jumps.
- Inbox reply composers in messages and engagement now expose an explicit accessible name, instead of relying on the placeholder alone so screen-reader users keep the label while typing.
- Instagram Inbox now checks all permissions Meta requires to read conversations, so accounts missing `pages_manage_metadata` ask to reconnect before message sync.
- Exposed the instance configuration section switcher as a named "Configuration sections" group so assistive technology announces the section buttons together instead of silently ignoring the label.
- The Video Editor keyframe graph's bezier easing handles and playhead scrub line no longer claim the keyboard-operable `slider` role. They are pointer-only affordances (`tabindex="-1"`, no keyboard handler) that keyboard users could never reach or adjust, so screen readers announced phantom sliders. They now expose `role="img"` with their existing labels. Easing stays keyboard-adjustable through the focusable segment easing buttons and preset menu, and playhead position stays available through the timeline ruler and mini-timeline sliders.
- The editor knob slider now supports Home, End, PageUp, and PageDown keys per the WAI-ARIA slider pattern: Home jumps to the minimum, End jumps to the maximum, and PageUp/PageDown move in large ten-step increments. Arrow keys, double-click reset, and the disabled state are unchanged.
- Gave the Video Editor layer type badge `role="img"` so its full type name reaches assistive technology. The single-letter badge (T/S/C/…) now exposes the item type (e.g. "text") instead of being silently ignored on a role-less `span`.
- Exposed the Video Editor linked A/V drift badge as a labeled image so its "Linked clips are out of sync by ..." description reaches assistive technology instead of being silently ignored on a role-less span.
- Exposed loading indicators as live statuses so assistive technology announces them: meme generator candidate and template skeleton grids, sidebar drafts loading skeletons, and theme preview loading state.
- The login verification code button now stays disabled until a full six-digit authenticator code is entered, instead of letting incomplete codes be submitted for a round-trip that always fails.
- Exposed the Video Editor Lottie browser as a named group so its LottieFiles label reaches assistive technology instead of being silently ignored on a role-less container.
- The landing-page screenshot zoom now shows the dark variant when the site is in dark mode. The enlarged clone lives outside the `<picture>` element, so the composer screenshot (the only tour view with responsive variants) fell back to its light `srcset` while enlarged.
- Accept `.ogg`, `.oga`, `.opus` and `.m4a` uploads again. The content sniffer names Ogg `application/ogg` and every ISO BMFF brand `video/mp4`, so files browsers declare as `audio/ogg`, `video/ogg` or `audio/x-m4a` were rejected as not matching their declared MIME type.
- Store an Ogg upload with the `audio/ogg` or `video/ogg` type the browser declared instead of the sniffer's `application/ogg`, so it is presented as audio or analysed as video rather than filed as an unknown file.
- Store an M4A upload with the `audio/x-m4a`, `audio/m4a` or `audio/mp4` type the browser declared instead of the sniffer's `video/mp4`, so it is presented as audio rather than analysed as video.
- The media library video-processing indicator is now exposed as a named progress bar with its current percent value, so assistive technology users get programmatic progress semantics (previously a plain visual bar) alongside the existing polite live-region status text.
- Media search fields in the library page and the media picker now expose an explicit accessible name, instead of relying on the placeholder alone so screen-reader users keep the label while typing.
- Exposed the media picker source switcher (Library, Device, Camera, and creation actions) as a named group so assistive technology announces its "Source" label instead of silently ignoring it.
- Named the media picker source tablist (Library, Device, Camera) with its "Source" label so assistive technology announces the tab container as well as the surrounding group.
- Gave the media tag filter button group an explicit `group` role so screen readers announce the "Filter media by tag" label that was previously attached to a role-less container and ignored by assistive technology.
- Exposed the media picker type filter ("All", "Images", "Videos") as a named group so assistive technology announces the filter purpose instead of silently dropping its label.
- Exposed the media upload dialog source switcher as a named group so its "Source" label reaches assistive technology instead of being silently ignored on a role-less container.
- Exposed the media upload "Uploaded" success badge to assistive technology as a labeled image instead of a silently ignored label on a role-less element.
- Give media library video poster thumbnails the same accessible name as image thumbnails (`alt_text`, falling back to the file name), so video posters are announced to assistive technology instead of being silently decorative.
- Meta publishing failures now report the specific cause and recovery action: expired tokens reconnect, lost Page roles and checkpointed accounts ask for reconnection, policy blocks stay terminal, and transient outages keep retrying. Raw provider error bodies are never retained.
- Gave the Video Editor Color mini-timeline slider full WAI-ARIA keyboard support: PageUp and PageDown now jump one second of frames, alongside the existing arrow (1/10 frames) and Home/End behavior.
- The Video Editor on-canvas position motion path now exposes its "Position motion path" label through `role="group"`. The label was previously set on the wrapping `<svg>` without a role, so assistive technology silently ignored it and the motion keyframe controls were announced without their path context.
- Named the Video Editor keyframe view switcher (Dope Sheet / Graph) and the speech cleanup mode switcher (filler words / silent sections) tablists so assistive technology announces each tab container instead of presenting unnamed tabs.
- Hid the sidebar notification unread-count badge from assistive technology instead of giving it an ignored label: the badge sits inside an already-named Notifications link whose label announces the count, matching the compact bell pattern.
- Keep transform values readable in narrow inspectors and show playback position and total duration in matching frame timecodes.
- Explain canceled or blocked screen sharing without falsely reporting denied camera or microphone access, consistently in the editor and standalone recorder.
- Make Shift-click toggle timeline selection and plain clicks narrow it without breaking group drags. Preserve Motion group spacing and linked source boundaries across repeated drag and trim updates, and keep locked layers selectable.
- Keep Undo, Redo, Save, and Export available after focusing editor controls, while preserving native text editing and local keyboard controls in Video Editor and Quick Cut.
- Recover metadata and binary reads invalidated by concurrent file replacement. Serialize JSON reads with saves, while preserving real permission, corruption, and persistent read errors.
- Repaired the `lint:oxlint` gate, which was failing on 24 anti-slop errors across 11 browser regression test files. Every `as` assertion now carries a `SAFETY:` comment stating the checked invariant, the four render-helper `Record<string, unknown>` props are typed as owner-derived `Partial<ComponentProps<typeof ...>>`, and the curves `middleOutput` helper takes the typed mock-call tuple instead of `unknown`.
- Exposed the paused-connection indicator dot on inactive social accounts as a labeled image so its "Connection paused" description reaches assistive technology instead of being silently ignored on a role-less span.
- The homepage screenshot tour keeps its controls in the initial page layout, avoiding a shift when JavaScript starts.
- Documentation navigation has readable active-link contrast and an accessible GitHub icon.
- Older documentation URLs redirect again after consolidating rules within Cloudflare's limit.
- The Quick Cut editor header back button now announces "Back" instead of the application title, so assistive technology describes the control's action (return to the project start screen, confirming first when unsaved local work would be discarded) instead of mislabeling it. This matches the image-editor back button pattern.
- Closing a local Quick Cut project without a workspace folder now asks for confirmation through the themed in-app destructive dialog instead of the browser-native `window.confirm` prompt, matching the source-removal flow on the same page.
- Exposed the failed-posts recovery queue on Publications as a named group so its "Publication recovery queue" label reaches assistive technology instead of being silently ignored.
- Token refresh jobs now fail loudly with a recorded error when the token manager is not configured, instead of being marked completed without attempting a refresh. Expired credentials now surface in job history and telemetry rather than only as downstream publishing auth errors.
- Sanitize provider transport errors in the X, LinkedIn, PeerTube, Pinterest, and connector HTTP helpers so failing requests no longer leak signed upload or connector URLs into errors and logs.
- Exposed the Video Editor scene browser library-color swatches as a named group so the "Library colors" label reaches assistive technology instead of being silently ignored.
- Exposed the Video Editor scene match signals as a named group so their label reaches assistive technology instead of being silently ignored.
- Exposed the Video Editor scope view-mode switcher (RGB/R/G/B/Y) as a named group so its "Live color scope" label reaches assistive technology instead of being silently ignored.
- Exposed the Video Editor shape browser as a named group so its accessible label reaches assistive technology instead of being silently ignored.
- Removed the overriding accessible name on the shape mask path hint so screen readers announce its visible "Mask type" label instead of replacing it with the tooltip text. The editing hint remains available as a hover tooltip.
- Gave the keyboard shortcut filter bar its own "Filter shortcuts" accessible name and group role instead of reusing the "All" filter label, so screen-reader users hear what the control filters rather than a duplicate of the first option.
- The Video Editor track-height resize sliders now announce e.g. "96 pixels" instead of a bare number, and the Color before/after split slider announces e.g. "50%" instead of a bare number. These were the last two editor sliders with unit-less screen-reader announcements.
- Gave the Video Editor source audio waveform slider PageUp/PageDown keyboard support for ten-second seeks, matching the arrow-key small steps and Home/End jumps.
- Announced the source audio waveform slider position as formatted time (for example `0:50.0`, or `1:02:05.5` past an hour) through `aria-valuetext`, instead of exposing only raw seconds to assistive technology. The text comes from a new `formatSourceWaveformTime` helper beside the existing waveform seek math and updates as the playhead moves.
- Video Editor Color before/after split slider now supports PageUp and PageDown ten-percent jumps, completing its WAI-ARIA keyboard contract alongside the existing arrow, shift-arrow, Home, and End gestures.
- Exposed the Video Editor sticker browser as a named group so its Stickers label reaches assistive technology instead of being silently ignored on a role-less container.
- Exposed the Video Editor stock browser as a named group so its Stock label reaches assistive technology instead of being silently ignored.
- Repaired the `svelte-check` gate: fixed five type errors in browser regression tests (missing default test-fixture argument, Playwright `Locator` has no `.locator()` method so scope with `getByTestId`, and the spied OpenAPI `GET` options parameter resolving to `never`).
- Gave the media tag picker's new-tag field and the destination/effect option search fields explicit accessible names matching their visible placeholder text, so screen-reader users keep the label while typing.
- Exposed the Video Editor text style presets and text effects pickers as named groups so their labels reach assistive technology instead of being silently ignored.
- Exposed the Video Editor text template browser as a named group so its Templates label reaches assistive technology instead of being silently ignored.
- Re-enabled the skipped theme color-randomization regression test now that the randomizer only commits contrast-safe palettes, and extended it with notebook seeds that fail without the guard, so Randomize can no longer produce a draft the validator rejects.
- Announced theme validation issues as an alert so assistive technology reports the named "Validation issues" error list instead of silently ignoring it.
- TikTok accounts connect with the publishing scopes alone. The profile falls back to the Login Kit identity fields when the Display API username scope is missing, completed Direct Post videos keep the provider publish ID when `video.list` reconciliation is unavailable, and analytics explain the missing Display API scopes instead of blocking the connection.
- Gave the Video Editor timeline ruler (the playhead `slider`) full WAI-ARIA keyboard support: `PageUp`/`PageDown` now jump one second of frames forward/back, matching the large-step keys added to the knob, color wheel, and curves-point sliders. Arrow keys (one frame, ten with shift) and Home/End behavior are unchanged.
- Announced the Video Editor timeline ruler playhead position as a timecode (for example `00:00:03:00`) through `aria-valuetext`, instead of exposing only the raw frame number to assistive technology. The text follows the same `formatTimelinePreviewTimecode` helper already used by the Color mini-timeline playhead and marker labels, and updates live while seeking.
- The shared editor toolbar group only claims the `toolbar` landmark role when it is given an accessible name. The two unnamed groups (Quick Cut timeline controls and the keyframe sheet clipboard buttons) previously announced themselves as a bare "toolbar" with no way for screen-reader users to tell them apart from sibling toolbars; they now render as plain containers while their individually labeled buttons are unchanged.
- The Video Editor timeline track-height resize handles now support PageUp and PageDown for large 24px height jumps, matching the large-step convention of the other editor sliders. Arrow keys, shift-modified arrows, Home, and End behavior is unchanged.
- Exposed the Video Editor transition browser as a named group so its accessible label reaches assistive technology instead of being silently ignored.
- Exposed the Video Editor transport timecode readout as a labeled image so its "timecode / total frames" label reaches assistive technology instead of being silently ignored.
- Re-enabled the skipped workspace-switcher race test proving a slow previous-workspace accounts response cannot replace the newly selected workspace's account data. It passes with no code changes: the earlier workspace-selection fixes plus per-workspace query keys already isolate the late response.
- Fixed workspace creation silently keeping the old workspace when the create dialog remounts mid-flight. Selection of the just-created workspace now survives dialog unmount instead of aborting with no error.
- Deleting the active workspace from workspace settings now navigates back to the home page as intended. Previously the deletion succeeded and the store switched to another workspace, but the page stayed on the settings URL of the deleted workspace: shrinking the workspace list flips the layout's workspace access key, which remounts the settings page through its onboarding loading gate mid-flight and invalidates the delete handler's still-current guard, so the post-delete navigation never ran. The handler now also navigates when the (possibly remounted) page still shows the deleted workspace.
- Fixed workspace creation silently keeping the old workspace when a background refresh (such as the layout onboarding check) resolves after the new selection is applied. Implicit refreshes no longer move a selection that is newer than their own intent; they refresh the workspace inventory and keep the current workspace.
- Correct the default X Post video limits to 20 minutes / 8 GiB standard and 125 minutes / 16 GiB subscribed, matching X's documented `tweet_video` caps. The previous 512 MiB / 140-second defaults describe Direct Message video, which OpenPost never uploads.

### Added

- Instagram, YouTube, LinkedIn, and Facebook posts can now publish a first comment as a child operation of the same publish flow.
- Facebook link posts retry without the link-card attachment when the provider rejects the scrape, and LinkedIn link posts resolve their preview the same way, so link shares degrade to text posts instead of failing.
- Add a gated Google Business Profile provider (`googlebusiness`) for controlled development and certification: OAuth connection with location selection, STANDARD/EVENT/OFFER local post validation, and create-then-reconcile publishing. Delivery stays disabled until Google API access and live certification are complete.
- MCP `list_posts` now pages with an opaque `cursor` input and `has_more`, `next_cursor`, and `total_count` outputs, defaulting to 20 items per response and capping at 100. Assistants review large queues by following `next_cursor` over narrow windows instead of requesting wide unbounded windows.
- MCP `list_posts` items now include a safe failure summary: `failed_variant_count` plus the curated `error_kind`, `error_action`, and `error_message` of the first failed destination. Raw provider response bodies are never exposed.
- MCP execute-mode mutations accept an optional `idempotency_key` routed into the existing REST idempotency path, so retried `create_post`, `update_post`, `set_post_variants`, `schedule_post`, `cancel_post`, `publish_post_now`, `reply_to_variant`, comment actions, `upload_media_from_url`, and upload-ticket calls replay the stored result instead of running twice.
- MCP can now delete posts through `delete_post` (post ID plus expected revision with a `confirm=true` second call), manage media through `get_media`, `update_media` (favorite, alt text), and `delete_media` (with `confirm=true`), and retry delivery through `retry_failed_variants` and `retry_variant` using the post-action shape.
- MCP `schedule_post` and `publish_post_now` accept `dry_run` to validate readiness without enqueueing, and post results accept `detail: summary|full` to choose between the unified summary plus job ID shape and the complete post.
- MCP comment mutations now report `job_id` instead of `id`, and every post mutation returns the unified summary plus job ID shape.
- MCP `list_media` and `list_post_events` now page with an opaque `cursor` input and `has_more`, `next_cursor`, and `total_count` outputs, using the same shape as `list_posts`. Events default to 100 items per response and cap at 200.
- MCP `list_variant_comments` accepts a `limit` input (1-100, default 50); results beyond the limit are truncated in provider order and the response text notes the truncation.
- MCP `get_post_metrics` returns stored analytics per variant (normalized `views`, `reactions`, `engagements`, `impressions`, and `reach`) plus post totals, reading stored snapshots without provider calls.
- MCP `get_dashboard_link` builds an app-origin dashboard URL for `post`, `media`, `account`, and `calendar` views so agents can hand users a link to the visualization.
- MCP `search_docs` searches a curated offline registry of documentation and assistant skill pages, returning titles, `/docs` paths, and snippets.
- MCP documents recommended toolsets per client (direct `/mcp` for full-catalog clients, compact `/mcp/code` for constrained ones) and records the accepted gaps: no account connect/disconnect, no bulk operations, and no webhook tools.
- Native post imports as a separate opt-in library, independent of Analytics. Enabling imports on a Bluesky or Mastodon account stores its native posts (published after opt-in only, never backfilled) in a read-only imported-posts library with per-account checkpoints, daily read budgets, and loop protection against posts published through OpenPost. X native reads stay disabled by the read-cost policy; Threads, Instagram, Facebook, LinkedIn, TikTok, YouTube, and Pinterest are explicit TODOs.
- TikTok authorization is now capability-driven: the login request asks for the publishing scopes (`user.info.basic`, `video.publish`, `video.upload`) plus the optional Display API scopes (`user.info.profile`, `user.info.stats`, `video.list`). Set `OPENPOST_DISABLE_TIKTOK_DISPLAY_API=true` when the TikTok app has no Display API approval so the request asks only for what TikTok can grant.

## [6.2.0] - 2026-09-25

### Added

- Composer destination tabs now mark accounts that carry their own custom content with a small dot, so unsynced tabs stand apart from tabs sharing the common draft. The marker keeps its own accessible label and sits beside the existing issue count.

### Removed

- Removed the standalone Editors catalog page (`/editors`). Image and video work now starts from the Media library and the editor start pages, and every editor header leads back into OpenPost: the shared editor headers return to OpenPost home, and the Image Editor returns to Media. The Editors entry is gone from workspace navigation.

## [6.1.8] - 2026-09-25

### Fixed

- Workspace-scoped `api:read` tokens can now call the stored analytics overview (`GET /api/v1/analytics`). The operation was missing from the read automation catalogue, so valid read-only tokens received `403`.
- Admitted the same class of stored-data workspace reads to the `api:read` catalogue: job listing, notification inbox, engagement and conversation lists, growth recommendations, repost automation settings, account feature reads, voice profiles (including the read-only effective-profile resolver), and writing prompts. Each remains workspace-scoped and read-only at the handler layer; mutations stay excluded.
- Hardened the notification inbox for workspace-bound credentials: account-wide rows (for example invitations from other workspaces) are now excluded when the calling token is bound to a workspace. Browser sessions and unscoped credentials keep the existing combined inbox.
- Timeline clip corners no longer steal trim and move grabs for fades. Fade handles are smaller, sit inside the clip edge when no fade exists, use a distinct pointer cursor, and ignore presses that never travel.
- Timeline snapping stays bounded when zoomed out, so clips no longer magnetize from seconds away.
- Wait at least one second between X video and GIF STATUS polls when the provider omits `check_after_secs` or sends 0, so uploads do not busy-loop the media endpoint and fail as rate-limited.

### Changed

- Releases no longer need a changelog preparation commit. Tag CI builds the draft notes from `CHANGELOG.md` plus `changes/` fragments, and a post-publish bot commit records the shipped section and consumes exactly the tagged fragments.

## [6.1.3] - 2026-09-24

### Fixed

- Cloud Video Editor media can be deleted from the project media pool after its timeline references are removed.
- Video Editor exports retry WebCodecs source decoding with software acceleration when a browser decoder reports a decoding error. This recovers affected high-frame-rate VP9 recordings without changing the selected export format or codec.

## [6.1.1] - 2026-09-23

### Fixed

- Publish the TypeScript SDK feature set as `@getopenpost/sdk` `0.3.0` instead of reusing the existing `0.2.0` package version.

## [6.1.0] - 2026-09-23

### Added

- Webhook intake results expose `body_authenticated`, reporting whether verification covered the raw request body. Header-only shared secrets report false; the flag describes the current request only.
- `openpost doctor` checks local CLI configuration without contacting any instance: version, platform, profile, instance, token presence and source, workspace, and config paths. Token material never prints. It exits non-zero with guidance when the instance or token is missing.
- TypeScript SDK: structured retry dispositions on every error (`never`, `after-delay`, `after-reconnect`, `reconcile-first`), JSON serialization, and a new `ambiguous` code for requests that may have executed. Drive retry buttons and automation from `disposition`, not the boolean alone.
- TypeScript SDK: per-rendition outcome helpers. `describeRendition` requires the provider native id before reporting `published` and maps unprovable rows to `unknown`; `summarizePublication` reports `pending`, `complete`, or `partial`.
- TypeScript SDK: a deterministic `@getopenpost/sdk/testing` mock with scenario-driven publish behavior (`immediate-success`, `processing-then-success`, `mixed-success-failure`, `rate-limited`, `reconnect-required`, `ambiguous-accept`), an `advance()` latch, operation history, and reset. The subpath is separate from the root import so production bundles never carry it.
- TypeScript SDK: a bounded `iterateOffsetPages` helper for offset-paged lists with `maxPages` and `maxItems` guards.

### Fixed

- Controlled sliders no longer turn internal step normalization into edits, so Image Editor export previews no longer restart repeatedly because of a small quality rounding difference.
- Old self-hosting guide links now open the corresponding documentation pages.
- Media uploads with an empty filename or a malformed MIME declaration now fail before any byte is stored, at session reserve and every validation entry point.
- Uploads whose bytes sniff as a specific contradicting type (for example declared images containing HTML, or declared video containing JPEG bytes) are rejected instead of silently adopted. Generic fallbacks stay allowed for device captures.
- Saving an Image Editor design with a group layer no longer fails with a server error.
- Keep automatically recovered marketing JavaScript import failures out of error tracking. Report failures that cannot reload and still need the visitor to retry.
- Stop periodic Video Editor autosave when its local project file has disappeared. Keep the unsaved edit and the existing save error visible so the user can restore the workspace file and retry without repeated background failures.
- Local Video Editor project creation now falls back to a direct file write when a browser rejects an atomic move from a stale handle.
- YouTube uploads reject titles containing `<>` and descriptions over 5000 bytes before a resumable session is created.
- LinkedIn rejects malformed post ids in publish responses instead of storing ids that can never be reconciled; a missing id stays accepted for reconciliation.
- TikTok media URLs must parse as HTTPS with a host, no credentials, and no fragment. Custom ports stay allowed for self-hosted instances.
- X posts containing characters the X API never accepts (U+FFFE, U+FEFF, U+FFFF) now fail validation before any upload or post is dispatched.
- Bluesky posts trim trailing punctuation from link facets, drop overlapping facets instead of sending provider-rejected records, skip mentions with malformed DIDs, and enforce the 300-character and 3000-byte limits before the record is built.
- A provider acceptance without a native post id or a reference to reconcile with no longer reports published. It stays pending with reconcile-only safety so it reconciles instead of retrying. Acceptances carrying a reconciliation reference (for example Instagram container flows) are unchanged.

## [6.0.4] - 2026-09-23

### Fixed

- Capability checks no longer report a stale native URL setting after a post changes away from a link-share format.

## [6.0.3] - 2026-09-23

### Fixed

- Removing a URL from a post also removes its hidden link settings from destination checks, so Threads does not keep reporting a link that is no longer in the post. Old validation responses no longer restore warnings after an edit.

## [6.0.2] - 2026-09-23

### Changed

- Show saved OpenPost and local projects together in Image Editor, Video Editor, and Quick Cut, with compact storage and sync status. The storage choice now controls where new projects are saved.
- Give Quick Cut a shared editor start page, clear guidance after marking a selection, and compact kept-part rows with optional settings behind a disclosure.
- Start background removal as soon as an image is chosen or pasted, download pasted images automatically, and add an accessible draggable before-and-after preview.

### Fixed

- Newly connected instance-based social accounts now resolve their provider adapters immediately across composer options, capability checks, publication validation, comments, and MCP instead of waiting for a server restart. This covers Lemmy, PeerTube, PieFed, Bluesky PDS, Mastodon, and Pixelfed accounts.
- Instagram connection failures now explain when Meta returns no Business or Creator account linked to a Facebook Page the connecting person can manage.
- Treat an Instagram professional account's own comments as ours when collecting engagement, so they are not stored as incoming inbox items.
- Keep Quick Cut timeline scrubbing responsive by coalescing decoder seeks while moving the playhead immediately.
- Preserve local Quick Cut project links across reloads and keep valid projects visible when another local project is unreadable.
- Keep cloud image designs accessible when the local library cannot load.
- Allow n8n package releases and recovery through the trusted publishing workflow without rebuilding or redeploying the app.
- Video Editor browser checks now follow the explicit Quick Cut or full editor choice, so the new start flow can pass release validation.

### Removed

- Analytics and the engagement inbox only cover content published through OpenPost. Native provider history reads, the account-content discovery sweep, external analytics sources, and the analytics source filter are gone, along with their coverage warnings and provider read usage.

## [6.0.1] - 2026-09-21

### Fixed

- Keep Image Editor workspace storage and device media import verification aligned with the current editor flow.

## [5.2.2] - 2026-09-20

### Changed

- Moved the public documentation to `openpo.st/docs` and kept old documentation links working through direct redirects.
- Replace the marketing Free tools card's decorative icons with direct links to the image editor, video editor, thread splitter, and character counter.
- The free-tools directory now has search and categories for images, video, converters, and writing and planning.
- Background removal preserves original image dimensions by applying the estimated mask to the original pixels. Device memory limits still apply.
- Aligned the Image Editor, Video Editor, and Quick Cut headers, save status, history controls, and Export placement.
- Made Quick Cut projects reload from their project URL and moved its editing and timeline controls into a compact toolbar.
- Numeric multi-layer transforms preserve the arrangement of the selection instead of assigning identical coordinates to each layer.
- Keep only the newest pending thumbnail render for each preview, without interrupting running work or mixing different preview instances.
- Refine Image Editor pixel selections by growing, shrinking, or inverting them, load a layer's visible alpha as a binary selection, and draw precise click-by-click polygonal selections.
- Put alignment controls in Transform and basic color adjustments before advanced controls, with selected images as the initial Color target.
- Add page naming and named exports, clear eyedropper scope, brush-opacity reset, direct media sources, and Added/Done feedback.
- Separate searchable workspace templates from starters and return cloud designs to the project browser.
- Preserve proportions when resizing with Fit or Fill, with Keep size and explicit Stretch options.
- The logo maker offers the full installed Lucide collection, loaded in batches as you scroll. Search matches Lucide names, aliases, tags, categories, and minor spelling mistakes.
- Logo colors include opacity controls for outlines, fills, solid backgrounds, and gradient stops. PNG and SVG exports preserve transparency.

### Added

- Publish native `linux/amd64` and `linux/arm64` container images under one multi-architecture OpenPost tag.
- Free browser tools for background removal, image colors and palettes, clipboard-image downloads, icon-based logos, and PNG/JPEG/WebP conversion. Image processing stays on the device, with no account or watermark. Supported conversion pairs have their own searchable pages and format guidance.
- Quick Cut has its own free-tool page, separate from the full Video Editor.
- Rasterize a layer or group, merge adjacent layers, or flatten a page into an image with one undo step. These commands bake the pixels inside the page and keep source media unchanged.
- Prevent merges that would change backdrop-dependent blending, and reject completed renders when the design has changed.
- Preview the encoded PNG, JPEG, or WebP output and exact byte count before exporting an Image Editor design.

### Fixed

- Prevented frontend CI health reports from fetching the repository's historical blobs.
- Prevent duplicate Markdown response headers when serving documentation alongside the public website.
- Keep dialog close buttons in their intended position when using the Dither theme, and fit the free-tools heading on narrow phones.
- Link directly to canonical documentation Markdown files from the public agent guide.
- Use the same ordered dither gradients across marketing, application controls, and documentation. Button hover and keyboard focus now lift pixel density, and chart fills keep square pixels at every height without changing values or series colors.
- Saved URL imports, stock media, stickers, Lottie animations, captured frames, freeze frames, generated audio, and processed video to Cloud Video Projects without asking for a local workspace folder.
- Kept preview menus usable in fullscreen, placed backgrounds below visual overlays, and exposed keyframe and Pen controls in compact workspaces.
- Distinguished real shortcut conflicts from intentional per-surface bindings and showed every active Split shortcut consistently.
- Waited for Kokoro pronunciation data before loading the speech model so its English voices initialize reliably.
- Keep Export as the rightmost Video Editor header action, after the export queue, with a matching accessible label.
- Fixed Video Editor render queue submissions from live projects and kept the Export dialog open with a recovery step when a render cannot be queued.
- Keep the Video Editor timeline, preview, and selection synchronized when switching sequences or opening compounds.
- Preserve Stock search state and in-progress Create audio work when moving between editor tools.
- Collect nested Facebook Page comment replies into the engagement inbox, threaded under the comment they answer.
- Explain when Facebook returns no manageable Pages instead of showing a generic provider setup error.
- Reuse the previewed bytes for downloads, Media, and composer attachments, and stop full-resolution exports when source media is missing or unreadable.
- Keep multi-layer alignment previews, crop rotation, curved text, lines, and centered page gradients in sync with saved Image Editor designs.
- Render Diamond page backgrounds as diamond gradients in the canvas and exported images.
- Image Editor layer outlines now follow text glyphs instead of the text box, update while typing, and disappear at zero width. Alpha-based outlines keep layer opacity separate from edge coverage.
- Make Image Editor trackpad pinch zoom 2.5 times more responsive.
- Keep imported Image Editor projects isolated from the previously open design, update the browser title after renaming, and open workspace templates without reloading.
- Isolate guide keyboard actions from selected layers, open the background image picker directly, and keep unsaved-work warnings visible when cloud and local recovery fail.
- Use readable background-removal progress and correct image-upload wording.
- Collect Instagram comment replies into the engagement inbox, threaded under the comment they answer.
- Collect nested LinkedIn comment replies into the engagement inbox, threaded under the comment they answer.
- Reject release container artifacts with invalid digests or mismatched version and revision labels on either supported architecture.
- Collect every YouTube comment-thread reply into the engagement inbox, not only the subset returned on commentThreads.list.

## [5.1.2] - 2026-09-19

### Fixed

- Server-only releases no longer wait for an Android package that their candidate CI intentionally skips.

## [5.1.0] - 2026-09-19

### Added

- Quick Cut now has a large preview, waveform timeline, focused editing panels, markers, and undo/redo. Choose Quick Cut or Video Editor when starting a video from the composer.
- Edit Quick Cut videos by selecting transcript words to remove. Transcripts and markers save with the project without adding subtitles.
- Both video editors can detect speech locally with Silero or find silence from audio levels without an AI model. Review suggested cuts and adjust pause length and padding before applying them.

### Fixed

- Videos sent from the composer now import into the selected editor. Silence analysis retains audible stereo channels and all selected Quick Cut audio tracks.
- Exact merged exports trim encoded audio padding at each cut, preventing overlapping timestamps from stopping the export.

## [5.0.0] - 2026-09-19

### Improved

- Video Color now focuses on one grading palette at a time, keeps the viewer usable on laptops, and lets you toggle scopes.
- Video and Motion inspectors put selected content first and disclose advanced settings. Text styles can apply to existing text from the browser.
- Image Editor tool variants are easier to find, expanded pages use the thumbnail strip, and tool options stay in one compact row instead of wrapping over the artwork. More actions keeps desktop commands available on narrow screens.

### Fixed

- Color edits respect locked tracks and keep their original targets when selection changes during a drag.
- Hidden Color scopes stop sampling frames, while Auto Balance and color picking remain available.
- Sequence grading opens its controls in an empty timeline and preserves the separate clip selection.
- Image Editor tool families use one aligned button with an attached variant menu. Text controls appear before layer metadata, and phone Color controls keep the live canvas visible.
- Image Editor header actions have clearer spacing around save status and Export.
- Editor scope icons are centered, scope labels render once, and curve handles retain their shape as panels resize. Video Color palettes name the tool they add, and compact Video and Motion layouts preserve preview space, clip navigation, and transport actions.
- Text, audio generation, export, and settings controls fit their panels without clipped labels or unreadably small editable values.
- Documentation code samples keep complete syntax highlighting when builds run under load.

### Changed

- Reorganized the public docs into Guides, Self-hosting, AI assistants, Automate, Video Editor, Image Editor, and a separate generated API reference, with focused SDK, HTTP API, CLI, MCP, skills, and n8n guides.

## [4.36.3] - 2026-09-19

### Changed

- Prepared Android 0.2.37 for the current OpenPost API contract.

## [4.36.2] - 2026-09-19

### Changed

- Prepared Android 0.2.36 for the current OpenPost API contract.

## [4.36.1] - 2026-09-19

### Fixed

- Fixed release validation for the new Meta analytics and TikTok reconciliation paths.

## [4.36.0] - 2026-09-19

### Fixed

- Updated the archive reader used by local AI models to remove a decompression denial-of-service vulnerability.
- Lemmy, PieFed, and PeerTube accounts with more than 250 posts or videos in the last 90 days finish their initial content discovery. The last page before the 250-item limit was rejected as oversized, so discovery failed on the same page every hour and never reached routine cycles.
- New comments on busy Facebook posts reach the engagement inbox. Comments were read oldest first from a single page, so once a post had more comments than fit on one page, every later comment was left out.
- Fixed Facebook and Instagram connect failing with `Invalid Scopes: pages_read_user_content`. Facebook and Instagram OAuth now request Meta's dependency permissions `pages_read_user_content` and `pages_manage_metadata` alongside comment and messaging scopes, and the Meta app setup guides list them.
- PeerTube accounts with more than 15 channels can connect and publish to every channel; the channel list now reads every page instead of stopping at PeerTube's default page of 15.
- PeerTube videos with more than 100 comment threads bring every thread into the inbox; older threads, and new replies on them, are no longer dropped after the first page.
- PeerTube account content discovery finishes its cycle and picks up new videos again. It used to get stuck repeating the same page once a channel had a video older than the discovery window, spending the daily read budget on that page and never finding newer uploads.
- Fixed Facebook video Stories and Reels failing when Meta had not finished fetching the video. OpenPost now uses Meta's hosted-file upload session, validates the credential-bearing upload host, keeps polling the accepted upload through temporary failures, and finishes only after the upload completes.
- Fixed provider network errors retaining credential-bearing request URLs in stored or logged error text.
- Fixed Threads posts with accents, curly punctuation, or emoji passing OpenPost's character check and then exceeding Meta's UTF-8 byte limit.
- Fixed Facebook analytics using feed-post fields for Stories, Reels, and video posts. OpenPost now requests the metric family supported by each Graph object type.
- Replies to replies on Threads posts reach the engagement inbox, threaded under the reply they answer. Only top-level replies were collected before, so a follower answering the account's own reply never showed up.
- Reconcile public TikTok videos when publishing completes without a public post ID, while keeping ambiguous matches pending instead of republishing or saving a broken link.

### Changed

- Photo and video editors use compact workstation-density controls: smaller inspector rows, icon-first toolbars with tooltips, tighter browsers, pickers, dialogs, and canvas handles. Theme colors and behavior are unchanged.
- Video inspector sections collapse with value summaries; the audio mixer no longer duplicates the clip EQ panel.
- Transition and effect catalogs open as picker popovers instead of inline scrolling grids.
- Image editor canvas bars collapse into one tool-options strip with a zoom and position status readout.
- Timeline scrolling skips recompute and subscription churn when scroll geometry is unchanged.
- Slider rows land the thumb where clicked with anchor-pixel scrub math behind one commit model.
- Transcript cue list collapses into a value-reporting disclosure with a selected-cue editor.
- Asset panel and page strip gain overlay and status modes for follow-up shell wiring.
- MCP lists every operation as its own tool by default; set `OPENPOST_MCP_MODE=search` to keep the previous search-first flow (`both` combines them, search tool names unchanged).

### Added

- The image and video editor guides are now illustrated with captured product screenshots that refresh automatically when the UI drifts.
- Added a full default MCP endpoint, a compact code-mode endpoint, secure local-file uploads, and RFC 9207 OAuth issuer metadata.
- Track whether each Publication was created through the web app, API, TypeScript SDK, MCP, CLI, or an automatic posting flow.

## [4.35.3] - 2026-09-18

### Fixed

- Made release promotion tolerant of the parallel Android job uploading the APK early: the core asset check now only rejects files outside the full expected set.

## [4.35.2] - 2026-09-18

### Fixed

- Pinned `devalue` to 5.9.2 to clear the Security audit advisory and aligned Expo mobile packages with the installed SDK, fixing the Android candidate check.
- Pointed the npm CLI wrapper at the current release tag so first-time installs download checksum-verified binaries.

## [4.35.1] - 2026-09-18

### Added

- Added the official TypeScript SDK (`@getopenpost/sdk`): token-auth publications with per-account renditions, media session uploads, accounts and Social Sets reads, and job plus publication waiters with typed errors.
- Added the npm CLI wrapper (`@getopenpost/cli`): the `openpost` and `openpost-mcp` commands install verified prebuilt binaries from the GitHub release with SHA-256 checksum enforcement.
- Release binaries for the CLI and MCP proxy now ship detached `.sha256` checksums alongside every platform asset.

### Fixed

- The PeerTube category and licence pickers in the composer list the instance's catalogs again instead of coming back empty.
- PieFed replies now show whether the connected account already liked them, so the inbox offers Unlike instead of Like on replies the account upvoted.

## [4.35.0] - 2026-09-17

### Fixed

- The instance Discord bot now rotates its presence through all four activities every few seconds instead of sitting on one for half an hour.
- Searching for a PieFed community when choosing a post destination now returns communities that match the search, instead of the same list of active communities whatever was typed.
- Analytics for PieFed posts no longer fails when reading a post's votes and comment count: the post is now requested by the `id` parameter PieFed expects.
- The inbox now collects replies to comments on PieFed posts, not only the comments made directly on the post.
- Replies that a moderator removed from a PieFed post no longer show up in the inbox as blank comments or trigger new-engagement notifications.
- Deleting your own reply to a PieFed post no longer fails: the request now tells PieFed to delete the reply, which it requires.

### Added

- Connect Telegram channels and groups through an instance-owned bot: post a one-time command inside the chat, then schedule text and media messages from OpenPost.
- Drag video-editor sidebar content straight onto the timeline: backgrounds, stickers, stock assets, and Lottie animations now land on the hovered track at the drop frame with a live placement preview, and saved AI voice and music previews drag out as audio clips.

## [4.34.2] - 2026-09-16

### Fixed

- Release announcements now fire on publication itself, so a skipped or retried pipeline step can no longer drop the Discord announcement.
- Server-only releases publish without waiting on the skipped Android packaging job.

## [4.34.1] - 2026-09-16

### Changed

- Show the live OpenPost GitHub star count beside the wordmark on the public landing navigation.

### Fixed

- Analytics for Lemmy and PieFed accounts now lists only posts the connected account wrote, instead of other people's posts from the instance feed.
- Lemmy and PieFed image posts no longer fail at the image upload step: Lemmy uploads go to the instance's image endpoint, and PieFed uploads send the image under the field name PieFed expects.
- Discover only the connected account's own Lemmy and PieFed posts, and upload their images where each server accepts them.
- Accept maximum-lifetime API tokens within five minutes of client clock skew instead of rejecting them at creation.
- Coalesce editor ResizeObserver callbacks into one frame and skip unchanged sizes to stop layout loops.
- Treat blocked OPFS storage as unavailable before the video editor loads, with actionable export errors.
- Recover video-editor handle-database reads from stale IndexedDB transactions instead of filing errors.
- Drop benign ResizeObserver and contentless script-error noise from telemetry while preserving console output.
- Keep the GitHub star link out of the authenticated application sidebar and allow the hosted marketing site to read the cached public count.
- Release candidates now prove the full core product on their own tag instead of inheriting proof from a path-filtered main run.
- Server-only releases keep the released Android identity and publish without waiting for Android packaging; mobile releases still require a monotonic identity advance.
- Release preparation validates changelog and contract inputs before touching files, stages only the changelog and its fragments, and no longer captures screenshots, runs broad browser suites, or waits for main CI.
- A broken production no longer blocks shipping its fix; readiness gates deployment health instead.
- Generated-contract checks restore the working tree before reporting, and provider-claim derivation survives import and variable renames.

## [4.34.0] - 2026-09-15

### Fixed

- API token copying now falls back when browser clipboard permission is denied and leaves a selectable token with clear recovery instructions.
- Workspace image settings now open device upload first, confirm a completed upload, and keep the final workspace save explicit.
- Prevent the video editor from opening in browsers that lack its required filesystem, storage, or media APIs, and explain how to recover from blocked Brave filesystem access.
- Keep project creation working when a browser exposes Web Crypto without `crypto.randomUUID`.
- Keep the composer publishing warning hidden while pasted media is uploading, and align a lone required destination selector with its label.
- Keep URLs in post text when publishing media to X, Threads, Mastodon, and LinkedIn.
- Remove stale native link settings from existing media publications during readiness checks and publishing.
- Verify that ordinary URLs in body text remain supported alongside media, using the provider's text-plus-media APIs for [X](https://docs.x.com/x-api/posts/create-post), [Threads](https://www.postman.com/meta/threads/documentation/dht3nzz/threads-api), [Mastodon](https://docs.joinmastodon.org/methods/statuses/), and [LinkedIn](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/multiimage-post-api?view=li-lms-2026-08). Native link cards and articles remain format-specific.
- Keep the MCP authorization action locked until its callback redirect starts, so repeated clicks cannot consume a second one-time authorization code or show a failure after the connection already succeeded.

### Added

- Keep configured Discord bot accounts connected and online through the worker Gateway.
- Rotate a truthful bot presence, with optional Twitch or YouTube streaming mode.
- Add the live OpenPost GitHub star count beside the authenticated app logo, linking to the repository.

### Changed

- Move Publications and Media into the sidebar's More menu, keeping the primary navigation focused on Inbox and Analytics.

## [4.33.0] - 2026-09-15

### Fixed

- Lemmy replies keep their posted and edited times and show whether the connected account already liked them, and Lemmy account content discovery no longer drops every post.
- Lemmy community search now lists communities, and published Lemmy posts keep the community's host in their destination reference.
- PeerTube engagement now collects each comment's text, author, and replies instead of storing empty comments.

### Added

- Send Paddle customer, subscription, trial, cancellation, payment, and payment-failure events to a configured Discord webhook as embeds with user identity, email, plan, status, amount, and profile avatar when available.

## [4.32.1] - 2026-09-15

### Fixed

- MCP OAuth responses preserve both `mcp:read` and `mcp:full` when a client requests both, while the issued token keeps full-access enforcement.
- Discord bot analytics no longer inherits the publishing certification gate, so configured bot accounts can reach normal analytics readiness.
- Mobile browser pairing now continues into the app after approval instead of starting a replacement pairing code when the authenticated session refreshes the navigation tree.
- Video Editor preview frames no longer dispose a media input while an asynchronous decoder read is still using it.
- Discord bot readiness follows the configured account and evidence policy instead of adding a production-only certification blocker.
- A single required destination field sits in the right column on wide composer layouts, while mobile keeps the field full width.
- The changed-file commit and push gate now runs on macOS's system Bash as well as newer Bash releases.

## [4.32.0] - 2026-09-14

### Added

- Connect Pixelfed instances over per-instance OAuth and publish photo posts and albums with captions, per-image alt text, content warnings, and visibility controls.
- Connect PeerTube accounts with instance credentials, pick a channel, and publish videos with titles, descriptions, privacy, captions, and thumbnails. Uploads resume after interruptions and delivery waits for transcoding.
- Connect Lemmy accounts with instance credentials and post discussions, links, and images to communities, each with its own title, body, validation, and reply inbox.
- Connect PieFed accounts with instance credentials and publish to communities through its native API, sharing the Lemmy authoring experience.
- Connected Fediverse accounts now name their detected server software (Pixelfed, PeerTube, Lemmy, PieFed, GoToSocial, Akkoma, Pleroma, or Friendica) instead of showing a generic provider name.
- New `/platforms` guides for Pixelfed, PeerTube, Lemmy, and PieFed, plus self-hosting integration guides for each.
- Maintainer diagnostic reports are on by default for self-hosted instances. Upgrading activates an external reporting channel where previous versions sent nothing: instances send privacy-limited failure reports (normalized error codes, build, sanitized stack frames, occurrence counts) to the official OpenPost receiver through a bounded queue that never blocks application work and never touches the application database. Set `OPENPOST_DIAGNOSTICS_ENABLED=false` to opt out; the environment disable always wins and clears pending reports. Browser reports additionally stop on Do Not Track or Global Privacy Control.
- The official receiver (`POST /api/v1/diagnostics/ingest`, enabled with `OPENPOST_DIAGNOSTICS_INGEST_ENABLED` plus the server-only `OPENPOST_DIAGNOSTICS_DISCORD_WEBHOOK_URL`) validates, quota-limits, and forwards accepted cross-instance reports to the maintainer Discord channel.
- Uncaught browser exceptions and unhandled promise rejections now report through the viewer's own instance as normalized codes with app-relative locations, never message text. Chunk-load deployment skew stays excluded.
- Send feedback is now one click away in the app sidebar, the mobile More menu, and the Video and Image Editor headers, and onboarding invites new workspaces to report anything missing or broken.

### Fixed

- Background edits update the existing Image Editor canvas without rebuilding its layers. Selection outlines use bounded temporary buffers, and failed export setup releases its renderer.
- Maintainer diagnostics now accept reports from every supported provider, preserve build and storage context through the official receiver, and keep the installation identity stable across release-container recreation.
- Scene Browser caches analysis and thumbnails in browser storage, so Cloud projects no longer require a picked local folder.
- Reversed, processed, and nested-sequence audio previews handle unsupported media without an uncaught decode failure and clears the previous source's audio while a new source loads.
- Local file-handle storage reopens closed IndexedDB connections before starting a transaction.
- A Facebook post's first comment, which the Page publishes itself, no longer shows up in the engagement inbox as a new comment or sends an "engagement received" notification.
- LinkedIn "root plus comments" publications with more than one comment no longer fail at the second comment; later comments are now published as replies under the previous comment.
- Fixed marketing navigation losing clicks before the page was ready, decorative channel icons exposed as unnamed images, and long changelog entries overflowing phone screens.
- MCP connections now accept requests for both `mcp:read` and `mcp:full`, including repeated scopes. Read-only requests retain read-only access, and unsupported or unregistered scopes remain rejected.
- Removed excess space from the right side of README action buttons.
- Adding new changelog sections during release preparation no longer splits existing release-note bullets.
- Restored distinct social preview images for every marketing and documentation page.
- Prevent SQLite account registration from failing when another connection writes while the first-user and identity checks are running.
- Follow-up posts in a published Threads thread no longer show up in the engagement inbox as new replies or send an "engagement received" notification.
- YouTube videos with comments turned off, or collection runs that hit the daily YouTube API quota, no longer tell you to reconnect the account in the engagement inbox.
- The feedback dialog category options (Bug, Idea, Question) are truly centered: the radio input no longer occupies flex layout.
- The dialog overlay no longer applies a full-screen backdrop blur, removing a suspected source of the intermittent horizontal white line and lowering compositing cost.

### Changed

- Image Editor color previews and ordinary document edits now preserve unchanged pages and layers, reducing work during sliders and transforms. Page-strip thumbnails render as queued images after color gestures finish.
- Console error reports preserve original exceptions and stack traces. Marketing telemetry includes the Cloudflare deployment revision.
- Publication Builder job reports retain safe failure categories, including invalid director, rendition, or reviewer output, without exposing private model text.
- Application, marketing, and documentation builds receive the server-only source-map upload credential through Turbo without putting it in frontend bundles or build hashes.

### Improved

- Made the landing page load faster with inline styles, responsive product screenshots, and lower-priority decorative images.
- Release preparation checks generated files, types, lint, tests, and browser flows before pushing. Local commits can be verified together and sent in one push.
- Frontend tests run alongside the canonical build in CI, the application browser suite is split across two required runners, and Android builds can reuse cached Gradle task outputs.

## [4.31.2] - 2026-09-14

### Fixed

- Bluesky comment collection no longer creates blank, author-less comments for replies that are blocked or deleted in the thread.
- Deleting or deselecting a text item while its on-canvas editor is focused no longer throws `Cannot read properties of undefined (reading 'text')`. The removal blur now ends the editing session without committing, since there is nothing to commit to.
- Listing, replying to, hiding, and deleting comments through the API and MCP tools now works for Mastodon accounts and Bluesky accounts on a self-hosted PDS, instead of failing with "comments are not supported".
- Scheduled account checks and account content discovery now use the account's own adapter for Bluesky accounts on a self-hosted PDS and for Discord bot connections, instead of the default Bluesky server or the Discord webhook adapter.
- Nested replies collected from Bluesky and Mastodon now appear under the comment they answer in the engagement inbox, instead of as separate top-level comments.
- Stale import recovery no longer reloads blindly. The app and marketing site share one bounded controller: one decision per failure, persisted per-asset and overall attempt budgets with no time-window reset, and automatic reloads only with evidence. URL-less import failures consult SvelteKit's own deployment check, reloading once per running build on a confirmed newer deployment.
- Editors never lose unsaved work to an automatic import reload. While the layout reports unsaved changes, chunk failures fall back to the error boundary's explicit retry action.
- Safari below 16.4 no longer hits an unclassified theme startup failure on `/video-editor`. The pinned `@asamuzakjp/css-color` no longer uses regex lookbehind in its calc/var/relative-color detectors, and unsupported-engine failures are reported under `theme_unsupported_browser` with the CSS fallback.
- Telemetry keeps deployment context across identity resets and attaches surface, environment, edition, version, and revision to every exception capture, including buffered ones. Import failures retain the first-party asset pathname.
- Console-logged failures now reach error tracking. `console.error` output is bridged into PostHog with a `console_error` boundary while preserving console output.
- Official production builds fail loudly when `POSTHOG_UI_HOST` is missing while source-map upload is enabled, instead of silently uploading symbols to the wrong region.
- The Video Editor animated-image subscription no longer feeds its own effect: cache callbacks run untracked so a warm-cache mount cannot invalidate the subscribing effect.

### Changed

- Documented the browser baseline (Safari 16.4 and equivalents) in `docs/development/frontend.md`.

### Added

- Self-hosting guides and deployment files for ZimaOS, CasaOS, Coolify, Dokploy, Portainer, Dockge, and NixOS.
- Binary, Docker run, and reverse-proxy installation guides.

## [4.31.1] - 2026-09-13

### Fixed

- Keep saved Discord channels valid when reopening a draft, and show the same publishing readiness as the saved Publication.
- Keep inline error notices readable in dark Dither themes by using the shared destructive action foreground and surface roles.

## [4.31.0] - 2026-09-13

### Added

- Social Sets can save per-account formats and reusable provider settings as defaults for new publications. Choose a format before setting presets; the available fields work across the media that format accepts. Drafts copy those defaults and keep any settings changed for that post. Settings tied to attached media stay on the post.

### Fixed

- Keep Settings navigation and its Refresh action usable when a panel download fails.
- Mobile navigation keeps the selected menu item focused when the menu finishes opening. Keyboard navigation and Back preserve that selection.
- Hide the previous Video Editor project while its pending save finishes, then open the next project. If the save fails, retry it without losing edits.
- Video Editor save errors use wording that applies to both local and Cloud Video Projects.
- Discord bots check Attach Files permission before sending media. If permission is missing, the error explains how to allow attachments or remove them from the post.
- Quick Cut can reopen legacy single-source projects and keep their cuts while it refreshes media details.
- Video Editor can reset all transition parameters to their defaults.
- Image Editor first-edit guidance selects the largest editable text layer by its font size.
- Theme revision requests include the selected organization, so revision details load under the correct library.
- Video Editor Composition Timeline zoom responds to the shared slider, and legacy keyframes remain draggable.
- Video Editor agent reports the requested tool name when a plan contains an unknown tool.
- Quick Cut re-encodes mid-stream cuts without keyframe metadata instead of labeling them lossless.
- Quick Cut rejects saved projects with unsupported media rotations.
- Billing recovery refreshes the correct organization's data after returning from the payment portal.
- Video Editor shows a label while local scene captions are being generated.
- Video Editor agent applies the transition style it reports when adding a transition.
- Publications shows the connected account avatar beside each destination when one is available.
- Video Editor selects the complete keyframe after pasting it into the value graph, so its controls can show the new value and easing.
- Quick Cut's preview can be focused and toggled with a button, while retaining its context menu.
- Image Editor color grading renders raw image data through the canvas fallback when GPU rendering is unavailable.
- Video Editor skips motion channels it cannot render when baking keyframes.
- Discord bot destinations require a channel before publishing or scheduling, even when account options cannot be refreshed. Incoming webhook connections keep their fixed destination.
- Discord settings show channel-dependent mention controls and clearer embed guidance.
- Telegram content compatibility no longer carries a permanent testing block. Account readiness remains responsible for publishing authorization.
- Destination settings keep required choices open for correction and show a top-right error when Done is pressed without them.
- Phone notifications fit within the screen and leave the dialog title and close button accessible.
- Discord embeds use named fields, and mentions can include more than one person or role.
- TikTok photo covers use attached-photo choices. Bluesky content labels use the allowed choices.
- Settings without provider choices explain why there is no usable control.
- Unsupported settings stay out of the main form unless they carry a saved value; their reasons remain available under Unavailable.
- Telegram chat choices come from the account's verified bot installation, with only that connected chat selectable.
- Telegram messages and attachments have a channel preview in the composer.
- Account-specific settings take precedence over general provider options, including webhook accounts with no editable destination settings.
- The API reference documents session-cookie auth for provider-readiness admin evidence; API tokens remain rejected.
- Dither shows readable publishing errors in dark mode and visible hover feedback in the sidebar. Destructive buttons retain readable text in every state.
- The profile menu now labels app preferences as Settings.
- Marketing pages recover automatically when a page-module download fails during initial load, instead of remaining on an error page.
- The landing page meme screenshot no longer shows blurred strips beside the editor.

### Documentation

- Added separate illustrated self-hosting guides for all 12 social networks, with provider-specific setup, callback URLs, permissions, connection checks, and troubleshooting.
- Rewrote customer, self-hosting, and AI assistant guides; reorganized navigation and added distinct page icons. Screenshots can be enlarged, and OpenPost connection screenshots follow the reader's light or dark theme.
- Corrected LinkedIn first-connection permissions, Telegram self-hosting instructions, Pinterest approval requirements, Calendar views, and AI client setup. Older integration URLs redirect to the new guides.

## [4.30.3] - 2026-09-12

### Fixed

- Accept Bluesky MP4 videos up to 300,000,000 bytes and 10 minutes. Apply the same limits to thread authoring and provider validation, and continue rejecting MOV files.
- Retain safe provider error codes, subcodes, trace IDs, and HTTP status in terminal background-job reports. Intermediate retries remain unreported, and provider-returned prose is excluded from logs.
- Accept TikTok WebM videos consistently during authoring and publishing.
- Reject mixed video attachments and multiple videos within an X or Bluesky thread segment before scheduling.
- Ask again for declined Facebook and Instagram permissions when connecting or reconnecting an account.
- Keep the remote post link when a later thread reply or YouTube thumbnail step fails. Retrying resumes from the saved provider result without publishing the completed prefix again.
- Preserve Mastodon's returned post URL through the API and background publishing worker.
- Preserve public JavaScript asset paths in browser error reports so PostHog can resolve source maps. Private URLs and query parameters remain redacted.

### Changed

- Use the landing page's transparent logo in the desktop and mobile documentation headers, with matching light and dark variants.

### Added

- Add a generated media-limits guide with exact catalogue limits, provider references, and account-specific exceptions.

## [4.30.2] - 2026-09-11

### Changed

- Public feature icons now use larger, simpler shapes without the surrounding logo tiles. Small transparent pixel cuts add dithering, with green, orange, yellow, and blue colors drawn from the README badges.

### Fixed

- Updated the mobile app's Expo SDK 57 packages and native plugins together to keep Android release builds compatible.
- Video Editor background and effect galleries use still previews while browsing and animate the active preview on hover or keyboard focus. This avoids compiling the shader catalog when a panel opens or scrolls.
- Video Editor clips can move between visual tracks. New projects label these tracks Visual 1 and Visual 2; existing project names remain intact. Track moves support undo, cancellation, linked audio, and saved projects, and reject locked or occupied destinations.
- When `post create --schedule` creates a draft but scheduling fails, the CLI reports the publication ID and a command to retry scheduling without creating another draft. Add `post schedule <id> --at <time>` as an alias for `publication schedule`.
- If scheduling succeeds but the status lookup fails, the CLI reports that scheduling was accepted and provides a command to check the existing publication.
- Public logos and the README wordmark use burnt orange on light backgrounds and peach on dark backgrounds. The landing page logo follows the visitor's theme switch.
- Sign-in pages no longer download the authenticated workspace navigation and dialogs. The workspace shell loads once after sign-in and remains mounted during navigation.

## [4.30.1] - 2026-09-11

### Fixed

- Use the Dither palette's accent for focus rings and editor selections, removing the unexpected purple highlights from the orange and green themes.
- Load pinned translation plugins from installed dependencies so builds continue when the plugin CDN is unavailable.

### Changed

- Preserve the exact outlined wordmark and Converge geometry in the README lockups. The bottom-left orange module dissolves outward and down-left through sparse square transparent gaps, while the other three modules remain solid.
- Recolor standalone transparent orange marks to the exact peach-orange `#FD975D`; reversed and background-backed artwork keeps its existing treatment.
- Keep the authenticated app logo on the active theme's focal action color instead of forcing the public peach mark.

## [4.30.0] - 2026-09-10

### Fixed

- Document the saved Publications status tab in the browser-storage privacy inventory.
- Read historical release manifests reliably when the local runtime drops captured Git output.
- Keep Video Editor property, playback, audio, and effect panels neutral while preserving the active theme on controls.
- Restore the original landing layout, typography, colors, and buttons while retaining sparse Dither effects. Refresh product screenshots across the app, marketing, and documentation assets.

### Added

- Give the README download, release, build, and star badges readable Dither textures in light and dark. GitHub Actions refreshes their actual values after CI and releases, every six hours, or on demand.

### Changed

- Give the README star-history chart a transparent background, crisp line, and Dither area fill. Scheduled updates preserve the same style in light and dark.
- Keep the plot focused on the data by removing its repeated title, logo, and repository legend.

## [4.29.0] - 2026-09-10

### Fixed

- Preserve contextual alt text, roles, and thumbnail timestamps when publication media is created or replaced through MCP or the API.
- Reject Bluesky images larger than 2,000,000 bytes during validation, scheduling, and immediate publishing.
- Restore the viewer's workspace theme when opening a public profile directly, and use Dither for anonymous visitors.
- Render multiple delivery targets for the same account without breaking the publication list.
- Apply the selected theme’s tab shape and active indicator consistently.
- Align the New post button with its adjacent menu button.
- Keep the calendar's date range visible and preserve its scroll area beneath the shared page header.

### Changed

- Use restrained orange-brown Dither colors by default across the app and mobile theme catalog. Saved theme choices still take precedence. The landing page adds orange action accents and Dither textures while keeping its green, blue, and lilac palette.
- Use compact, consistent app headings and theme icons. Keep feature artwork in public materials.
- Rebuild Publications around searchable rows, account summaries, and expandable delivery details. Keep shared List and Calendar actions visible while content loads, and remember the selected status tab when switching views.

### Added

- Show audience composition by account in Analytics, using stored follower counts and a separate total for smaller accounts.
- Animate Dither button textures on hover, focus, and press, respecting reduced motion.

## [4.28.0] - 2026-09-10

### Added

- Video Editor includes all 30 Paper shader families: 20 backgrounds, seven image filters, and three logo animations. Search Backgrounds or Effects, then adjust colors, patterns, motion, and placement. Logo animations can follow transparency, dark areas, or light areas of a clip. Existing presets retain their appearance, and authored shader settings persist through saves, undo, and export.
- Dither pixel-wave artwork in empty states, textured loading placeholders, and matching progress bars. Texture is decorative and disappears in forced-colors mode. The app's loading preview uses the same shared controls.
- Dither button gradient transitions for hover, keyboard focus, and press, with reduced-motion support.
- Coordinated Dither accent hue controls for light and dark appearance, individual theme color pickers, and directional two-color dither gradients.
- Chart inspection emphasis with fading tooltips that stay within the visible chart area.
- Dither and Dither Moss themes, each with light and dark schemes, in Settings → Organization → Appearance.
- Reusable dithered button, card, and chart treatments, plus a decorative gradient component adapted from Dither Kit. Custom themes can select the new recipes. Chart values, keyboard inspection, and solid value outlines remain available.

### Changed

- Simplified the Analytics feature mark and added distinct marks for Media, Inbox, Accounts, Recorder, Ideas, Automation, Grow, Repost, Workspaces, and Meme Maker. The family now appears in application page headings, the README, the landing tour, and customer guides.
- Kept Recorder save controls visible on narrow phone screens.
- Organizations with no saved appearance now start with Dither in both light and dark. Saved organization themes and Workspace overrides keep their current choice. Workshop remains available and handles theme recovery.

### Fixed

- Theme preview scene, color scheme, and viewport selectors now switch and close correctly.
- Custom Dither drafts can be saved and published through the API.
- Theme selectors keep one selected value and close after selection.
- Chart inspection preserves keyboard focus when the pointer leaves and dismisses with Escape.
- Theme color pickers preserve transparency, and Quick Cut's start controls fit narrow phone screens.
- Recorder preview text stays readable in light appearance.
- Quick Cut distinguishes an empty catalog from a failed load; Editors gives search and folder setup more room on phones.
- Theme previews show normal control styles while keeping sample controls noninteractive.

## [4.27.0] - 2026-09-10

### Changed

- Simplified workspace navigation, grouped Calendar and List under Publications, and remembered the last view.
- Moved connected accounts and workspace settings into the workspace menu. Grouped personal appearance, language, sounds, and usage data choices in Preferences.
- Added image and video creation choices under New and kept secondary tools in More.

### Fixed

- Keep Video Editor layout changes from stealing focus after another control is selected.
- Preserve keyboard focus when moving between sections of the mobile menu.
- Fixed version history failing to load on PostgreSQL for publications with publishing authorization events.
- Replaced the composer's unexplained red validation icon with a labeled issue count beside the publishing controls. The issue list still explains each blocker and opens the affected field.

## [4.26.0] - 2026-09-09

### Added

- A delayed, theme-aware navigation progress bar with reduced-motion support.
- MP4 recording fallback for browsers that cannot record WebM, with matching MP4, M4A, and Ogg download filenames.

### Fixed

- Keep Settings section navigation visible while panels download or load data. Show placeholders only for the selected panel.
- Keep Publications tabs, Inbox navigation and filters, Grow account selection, Media filters, and page actions available while content loads. Calendar date controls stay visible while loading another range.
- Screen, camera, and microphone recordings import together without treating microphone WebM files as video. Downloaded audio recordings use their actual tracks when imported again. Failed imports retain downloadable captures and show the error beside recovery controls.
- Video Editor sidebar column controls now extend each panel beside the timeline independently, matching FreeCut. Collapsing and reopening panels preserves their width and docking, asset tabs reopen their panel, and the preview remains visible while changing columns.

## [4.25.1] - 2026-09-09

### Fixed

- Show one language control on the Image Editor start page when signed in.

## [4.25.0] - 2026-09-09

### Changed

- Point the Features navigation to the landing-page feature section and tighten footer link spacing.
- Rewrote the public channel, tool, FAQ, About, Contact, and Security pages around creating content and running a business. Free tools now open directly into a compact workspace, with practical guides below.
- Added a five-second screenshot tour with seven views, pause controls, and reduced-motion support. Refreshed the footer with a paper-plane illustration and an interactive character wordmark.
- Moved Features links to the landing page and consolidated developer and self-hosting information into the help centre, with redirects for the removed marketing pages.

### Fixed

- Size Pinterest and Telegram marks consistently with other provider icons.
- Match landing-page product screenshots to the selected light or dark appearance.
- Cloud video project lists now show saved names after renaming, restoring a revision, or resolving a conflict.
- Apply saved or system appearance before the app downloads, preventing a white flash when entering or refreshing in dark mode.
- Keep timeline hover timecodes inside the editing area and hide the native scrollbar when the custom timeline navigator is visible.
- Restore rate stretching for imported clips. Dragging a clip edge no longer fails before changing its playback speed.

### Improved

- Image and Video Editor start pages now share a compact layout with direct new-project actions, visible format choices, and recent work below. Custom settings remain available. Local video projects ask for folder access when needed.
- Load analytics only when enabled and permitted by the user's privacy choice, reducing startup downloads.
- Load workspace theme support after sign-in and keep the full theme catalog out of the app shell.
- Download Settings panels when opened, retain loaded panels during navigation, and offer refresh recovery if a panel download fails.

### Added

- Grade image layers or the full page with the same color wheels, RGB curves, histogram, waveform, parade, and vectorscope used by the Video Editor. Save grades with the design and preserve them in previews and exports.

## [4.24.3] - 2026-09-09

### Fixed

- Accept bot certification evidence with no OAuth scopes, and apply the same production requirements when recording and checking it. Certification now covers every authoring format in an output profile, while changes to any format invalidate the old evidence.

## [4.24.2] - 2026-09-09

### Fixed

- Allow verified Telegram bot installations to publish without an OAuth grant. Readiness still requires an active account and a verified installation for the same workspace and chat.

## [4.24.1] - 2026-09-08

### Fixed

- Thread drafts now save after inserting, removing, reordering, or replacing entries without segment-position conflicts. Existing entries retain their destination overrides.
- Fixed account content discovery jobs failing before provider requests on PostgreSQL installations.
- Request Discord bot permissions for attachments, embeds, and message lookup during installation, alongside viewing channels and sending messages. Existing installations can reconnect to grant the required permissions.

### Security

- Update Sharp to 0.35.4 and js-yaml to 4.3.2 to fix reported image-decoding and YAML parser vulnerabilities.
- Update Vitest to 4.1.11 and fast-uri to 3.1.6 to fix newly reported development-tool advisories.

### Changed

- Bring pricing choices higher on the page, show the selected monthly or yearly price once, and remove repeated billing copy.

## [4.24.0] - 2026-09-08

### Changed

- Hosted pricing now has three plans: Solo at $29/month, Team at $59/month, and Agency at $99/month. Annual billing costs ten monthly payments. Every plan includes the full product, with 1, 3, or 10 workspaces and 1, 5, or 10 people per workspace.
- Every workspace includes 10 social accounts, 500 scheduled publications per calendar month, 10 GB of media storage, and 10 GB of monthly uploads. No seat add-ons, AI credit packs, or automatic overage charges.
- Pricing uses a full feature comparison table with audience labels, monthly and annual totals, and a plan selector on phones. Billing settings use the same catalog as signup and checkout.
- The Hosted HTML fallback also lists the three current plans and monthly prices.
- Cover scheduling, queues, AI writing and Ideate, memes, reposts, inbox messages, analytics, media organization, audience discovery, developer tools, and security on the landing page and in the README.
- Stack README content for phones, show editor screenshots inline, and include surrounding app context in partial product screenshots. Give the crops more room inside their colored containers.
- Refresh product screenshots from the app and include the meme creator in the existing capture process.
- Rebuilt documentation with Fumadocs, focused publishing guides, a compact self-hosting section, searchable API operations generated from OpenAPI, and a custom responsive light and dark design. Old documentation links redirect to their replacements; engineering references now live in the repository.

### Operators

- Replace the configured Paddle prices with the new amounts before deploying this catalog. Solo retains the internal `founder` ID. Starter and Pro price settings have been removed. Previous signed purchase choices must be renewed; subscriptions are not migrated automatically. See the billing and usage development guide for rollout and rollback requirements.

### Added

- Connect Telegram channels and groups from account settings using a chat-bound, expiring command. The dialog explains where to find the chat ID and how to grant the bot publishing access.

### Fixed

- Show Telegram connection availability from the configured bot and provider readiness checks instead of always marking it as planned. Provider approval remains required.
- Load the instance API reference and schema examples from the versioned API path so administrators can use the documented operations.
- Align Image and Video Editor header colors, project names, workspace controls, and export actions. The Image Editor icon saves and returns to the project gallery, while drafts opened from the composer return to their post.
- Let Escape dismiss editor menus while a project name has focus. Keep save feedback and touch controls visible on narrow screens.
- Fix the Android app crashing on startup after a server has been saved or the user has logged in.
- Hid the mobile documentation tab scrollbar so it no longer crowds the active underline. Tabs still scroll horizontally.
- Replaced the page-action text chevron with a matching interface icon.
- Added AI page actions, section filters in search, clearer setup and troubleshooting guides, and mobile navigation that keeps the active section in view.
- Add all 16 AI client setup guides, client logos, and a visual MCP client picker.
- Keep the shared-text notice and customization button below the post text so they do not overlap the last lines in destination tabs.

## [4.23.0] - 2026-09-08

### Fixed

- Fixed Video Editor cloud saves failing on reactive project state, screen recordings rejected for missing WebM duration metadata, and anonymous camera or microphone choices crashing the recorder.
- Browser Stop sharing now imports the finished recording. Failed imports remain recoverable, and a late upload cannot insert clips into a different project.
- Kept canvas text entry local until commit, preserved spaces while typing, corrected zoom and volume icons, and made project metadata and recording setup fit narrow screens.
- Kept cloud exports and render queues in browser storage, separate from local workspace folders. Cloud save status now names OpenPost.
- Preserved public Svelte error codes in telemetry while continuing to redact URL parameters.
- Rejected malformed saved speech-cleanup timings while preserving valid settings.
- Theme creation opens the new draft in the editor. Unpublished drafts remain available to edit, and failed creation keeps the entered name for retry.
- Publishing again and restoring revisions use the current server revision. Consecutive organization default and lock changes preserve the saved choice.
- Applying a theme finishes when the server saves it. Background refreshes no longer disable Appearance controls, and failed reads offer a retry.
- Kept failed page imports as failures during stale-file recovery, preventing a secondary `universal` crash on the public site and app.
- Restored the anchored horizontal slide from Ideate to Build with AI while keeping async feedback steady.
- Allow signed-in users to create Image Editor designs when built-in templates have no workspace, while keeping private templates scoped to their workspace.
- Check star history every six hours and skip chart generation and commits unless the star count exceeds the last chart update. The first successful chart update records the baseline.
- Video Editor: applying a saved color grade now replaces the grade portion of the clip's effect stack FreeCut-style (non-grade effects preserved, applied entries always enabled), and curve click-to-add matches FreeCut point density.

### Changed

- Simplified Appearance with shorter copy, one creation entry, and organization defaults and locking in an expandable section. The large preview appears only while testing a theme.

### Improved

- Analytics totals animate when measurements change. Refresh, copy, and save labels morph without moving their controls or changing screen reader announcements.
- Added a hand-drawn accent to the landing headline and keyboard-accessible screenshot zoom, with reduced-motion support and direct image links when JavaScript is off.
- Added a selectable product preview with fresh 2x screenshots, layered editor and publishing details, and a tools-and-resources grid. Removed repeated full screenshots, embedded usage videos, and fictional workflows.
- Restored two linked community testimonials.
- Shortened the README and added editor feature sections, screenshots, and matching feature icons. Image and video editor headers now use those same icons.
- Product images now refresh automatically during release preparation. Documentation uses neutral colors with blue links.
- Scope capture now uses FreeCut's cadence: 256x144 samples at ~15fps while playing, 384x216 samples every 220ms while paused.
- Scope dock renders CPU scopes at most every 220ms (scrub storms coalesce to the latest sample) and falls back to CPU scopes if WebGPU setup wedges past one second instead of leaving the dock blank.
- CPU scope path documents the full/legal range contract (`normalizeScopeValue`, default full-range BT.709 matching FreeCut); the IRE 0-100 grid was already at parity.
- User effect presets and grade presets stay browser-wide in localStorage (shared across every project/workspace on the device). This is documented as intentional in both preset modules rather than migrating to FreeCut's workspace-file pattern.
- Vector auto-key now checks the sibling axis: enabling auto-key on `y` and editing `x` starts the coupled position lane, matching FreeCut.
- Value-graph drags show a time/value axis-lock indicator while Shift is held, and the mouse wheel no longer fights an in-flight drag. Plain-wheel value panning now follows FreeCut's scroll direction.
- Motion thumbnails carry loop metadata, and box-scale gating helpers exist for presets and modulators (breath-pulse stays available on text: it drives transform scale, which cannot reflow type).
- The expression dock now offers FreeCut's per-property preset catalog (~50 Adjust/Motion/Timing presets) with a full syntax guide, inserted at the cursor into the expression draft.
- `prop()` and direct links accept shape stroke props (trim start/end/offset, taper widths/lengths) with the same render defaults as the shape pipeline; results apply to the item fields, not the transform.
- Spring easing preview timing is ported from FreeCut's settling math (mass 0.3 / friction 18 → ~153ms) with the mirror ping-pong return leg for future timed previews; the graph preview itself stays duration-independent.
- Mask shapes now open a dedicated Mask canvas tool: Pen/Draw-new mode switch, direction-preserving smooth conversion, corner conversion, and point deletion, all with atomic undo and topology/keyframe guards.
- Power window has a bespoke pane (shape, window, matte, correction groups) with a UV-space gizmo preview; center/size drags preview live and commit atomically.
- Paused transition hold: while paused inside a transition window, participant lanes keep their transition-relative decoded frame (0.001s settle epsilon, ramp-owned dataset flags) instead of cold-seeking on every scrub tick, matching FreeCut's paused-lane prearm behavior.
- Fast reverse (>1x) uses FreeCut's 20-sample decode-window plan (stride = rate*fps/60, 60% refill rule): the clock skips intermediate authored frames and the lane holds its last decode, with skips counted in diagnostics.
- Diagnostics gain render-source, transition session (count on rising edge), and reverse-skip counters in the panel, the copyable report, and a new Alt+Shift+P performance-overlay toggle.
- Scrub seeks share one deduped filmstrip decode per media + timestamp (generation counter + inflight map), prewarm filmstrips when a seek fallback starts, and drop superseded clones instead of flashing stale frames, matching FreeCut's schedule/warm/dispose behavior.
- New text-only scrub overlay: while paused with a preview frame, visible text/subtitle items paint through the shared canvas raster (one paint per animation frame, pointer-events-none) instead of forcing full media seeks.
- Save-frame now resolves its source frame with FreeCut's ±2-frame rule: paused scrub captures use the preview frame instead of the committed playhead.
- Rate-stretch edge drag with snap and duration caps, canvas-pixel nudge (Shift+Arrow 1 px, Command/Control 10 px), mid-drag Alt/Shift trim morph, slip/slide guards, transition-midpoint snap targets.
- Alt+move stays slip by design (simpler UX); FreeCut-style Alt duplicate-drag intentionally not ported.

### Added

- Video Editor export dialog: one-click presets (Master / Archive, Web 1080p, Social, Draft preview) that set container, codec, quality, and resolution atomically; manual dropdowns remain as overrides.
- Video Editor export preflight now announces slow render paths before export: main-thread fallback when background rendering is unavailable, animated-image fallback, and audio-mix fallback, plus a warning when the codec was auto-switched.
- Video Editor storage settings now show the live session proxy-cache size next to the proxy controls.

## [4.22.0] - 2026-09-06

### Changed

- Rebuilt the landing page around a launch workflow with interactive destination examples, real editor previews, and mint, lilac, and blue accents. Motion respects reduced-motion preferences.
- Removed orange hero glows from marketing pages and the orange gradient and button glow from documentation.

### Fixed

- Removed repeated primary links from the mobile marketing navigation.
- Made animated pricing amounts readable to screen readers in monthly and yearly billing.
- Keep thread text clear of the remove button at narrow widths and expose the button on keyboard focus.

### Improved

- Keep AI, save, scheduling, and copy feedback in place with short state transitions. Copy failures offer a retry and ignore results from an old workspace.
- Navigate image layers without changing selection, with animated group expansion and predictable keyboard focus.
- Preview page and thread moves with the keyboard, cancel with Escape, and undo an accepted reorder. Thread dragging also works with touch and scrolls at the edge.
- Add and remove tags with short transitions, composition-safe entry, and a second Backspace before deletion.
- Show upload and AI phases with measured progress when available and motion for unknown progress.
- Keep password and scheduling errors next to their fields, with keyboard focus on the first invalid password field.

## [4.21.0] - 2026-09-06

### Changed

- Production dead-code analysis now includes application sources. Removed unused components, helpers, dependencies, and testimonial assets.
- Public-page tests check rendered content without maintaining a second copy of the prose.
- GitHub releases contain binaries and the signed Android APK. Scan reports stay in Actions; redundant release and Android manifests are removed.
- Workflow checks use actionlint.
- Brighten Workshop chart colors in light and dark mode, with matching web and mobile theme tokens.
- Compact Analytics source filters and row actions, keeping post details accessible without clipped buttons.
- Group applications under `apps/`, browser tests under `tests/`, deployment files under `deploy/`, and repository manifests under `config/`. Existing root task scopes and public Go module names remain unchanged.
- Remove the marketing claims ledger and its checks, stale skills locks, obsolete Codex hook, and local Impeccable state. Keep maintained design sources under `assets/design/`.

### Fixed

- Fixed Android startup failing with “undefined is not a function.” Startup, sign-in, and shared queries now support React Native's cancellation APIs, including runtimes without `AbortSignal.throwIfAborted` or `DOMException`.
- Documentation edit links point to the current source directory, and the default theme initializes once.
- Release builds now place server, CLI, and MCP binaries where the upload step expects them.
- Bluesky mentions now resolve complete multi-segment handles instead of a single captured domain segment.
- Bluesky accounts hosted on a self-hosted or third-party PDS can now be connected and used: OpenPost resolves the PDS from the handle's DID document at sign-in and talks to that server for the account. Sign in with the handle, not an email. Accounts on bsky.social are unchanged. Video uploads still go through Bluesky's video service and are not covered for accounts on other PDSes. When the PDS cannot be resolved, sign-in now fails instead of falling back to bsky.social.
- Composer destination tabs now show only "All" or the connected account name.
- LinkedIn profile refresh now saves the profile photo on OpenPost storage so browser privacy controls and expiring provider URLs cannot hide it.
- Preserve each repost stage and completed removal across worker restarts, enforce evaluation deadlines, and use each provider's correct native unrepost identifier.
- Production pages now link the PWA manifest and register the service worker from nested editor routes. Install icons include PNG and maskable variants.
- Service-worker updates wait for open windows to close. Public app caches exclude API responses, authorization URLs, query-bearing navigations, and original media. Updates remove the previous unrestricted page cache after activation.
- Cached local image designs can reopen and export offline without fetching server configuration. Uncached app pages show a translated offline page. Editor code and image models cache when used, without bulk downloads at installation.
- Use the active theme's chevron for the Developer shortcut disclosure.
- Applying an updated built-in theme now saves its actual revision instead of failing with a generic workspace-theme error.

### Added

- Let trusted self-hosting proxies sign users into OpenPost and provision their first workspace without a second onboarding flow.
- Schedule several native repost stages from one workspace rule or publication override, with an option to remove the preceding repost before the next stage.
- Desktop users can install OpenPost from the profile menu. Supported browsers offer a dismissible, one-time installation invitation; other desktop browsers show manual installation instructions.

### Improved

- Redesigned all 15 Image Editor starter templates with distinct palettes, stronger typography, and editable layouts for announcements, quotes, carousels, and thumbnails.
- Fixed cropped template previews on phones and kept template names readable without truncation.

## [4.20.0] - 2026-09-06

### Fixed

- Images inserted from Android keyboards now attach in native idea capture and publication composers, preserving the written text and existing attachment validation, preview, and upload flow.
- Fixed cached navigation leaving Plan & usage, Accounts, Audit, and Ownership settings hidden behind loading placeholders.
- Kept billing and account settings subscribed to query updates and reconnect refreshes.
- Kept Grow polling until queued work completes, even when successive responses are unchanged.
- Preserved draft and broad publication invalidations while avoiding unrelated refreshes for draft-only saves.
- Showed background refresh failures in Activity without hiding cached content.
- Removed duplicate theme catalog requests and refreshed affected workspace theme caches after organization changes.
- Refreshed media search results after a rename changes which files match.
- Kept saved theme draft revisions current when publishing fails, so retries use the latest draft.
- Testing a theme now previews it across the app without changing saved appearance preferences. Stop testing or leave Appearance to restore the saved theme.
- Image and Video Editors now share their core chrome, font catalog, and versioned color processing path. Image preview and full-resolution export preserve layer and page grades, while Video grading keeps animated and multi-clip edits intact, applies sequence grades after compositing, bounds imported LUTs, and offers a simultaneous four-scope view.
- Connected account profile photos now render after a provider profile refresh, including LinkedIn photos served from signed media URLs.
- Selected account features now fill their card without mismatched side strips.
- The agent workflow check now validates repository-owned files without requiring machine-managed skills or GitHub access. Use `bun scripts/agent-doctor.mjs --live-labels` for the optional live GitHub label check.
- Retry media uploads after temporary provider failures instead of asking you to replace valid media.

### Added

- Cloud Video Projects now keep portable authored state, Project Assets, versioned autosaves, named checkpoints, Trash, and explicit conflict branches inside the owning Workspace.
- The native mobile app can safely capture or import footage offline, then upload it with a non-destructive preparation recipe for completion in the web Video Editor.
- Quick Cut source projects and standalone or in-editor recordings now use the same Cloud Video Project and Project Asset contract, while keeping an explicit Local-only path.
- Five sourced buying guides answer questions about founder social tools, product updates, multi-platform scheduling, self-hosting, and automation. Find them under Resources → Buying guides, with current Hosted readiness limits and links to supporting documentation.
- Added optional per-Workspace email reminders when the publishing queue has fewer scheduled days left or its final queued Publication finishes.

### Changed

- Project Asset uploads use workspace storage limits and checksum reuse without appearing in the normal Media Library. Sync state reports pending work, active upload, saved state, or a storage problem instead of claiming success early.
- Cloud Video Project lists, history, conflicts, assets, and mobile captures now share cache-safe reads and refresh affected data after each change.
- Group repository community policies, launch templates, social artwork, and browser configuration with their owners. Remove the outdated roadmap and stop tracking local design review reports. Run browser suites through `bun run test -- e2e` or `bun run test -- e2e-app`.

## [4.19.1] - 2026-09-04

### Changed

- Made the mobile navigation shorter, icon-only, and easier to scan.
- Simplified mobile composer destination tabs to show the account identity without repeated provider and format labels.
- Gave analytics platforms stable, distinct theme colors so charts no longer appear mostly gray.

### Fixed

- Kept language and other nested menus inside the phone viewport.
- Showed YouTube destination settings before a compatible video is attached.

## [4.19.0] - 2026-09-04

### Added

- Add a vendor-neutral external application platform with operator-managed public and confidential OAuth clients, S256 PKCE, granular REST scopes, one-hour access tokens, rotating refresh tokens, replay-family revocation, RFC 7009 revocation, and optional policy-controlled dynamic client registration.
- Let workspace administrators approve one, several, or all eligible current workspaces and choose the current social accounts each application can use. Future workspaces and accounts require explicit approval.
- Add durable signed webhooks for publication lifecycle events, bounded retries, delivery inspection, and one-time signing secrets.
- Add consent, connected-application, and instance application-registry screens, plus generated API contracts and operator documentation.
- Restore missing video project media in one batch by scanning a chosen folder and its subfolders, reviewing exact matches and conflicts, then confirming the safe relinks.

### Changed

- Put Test and Apply actions on every theme card, and switch appearance mode when a tested theme only supports light or dark.
- Add dark variants for Studio, Playroom, and Cloud Garden across web and native theme manifests.
- Give every built-in theme five distinct analytics colors and show the full palette while previewing a theme.
- Keep routine app page spacing compact even when a theme uses spacious presentation layouts.
- Show only the plus icon for the central mobile create action while preserving its accessible name.
- Apply every organization theme to the Video Editor and Image Editor chrome while keeping preview, timeline, canvas, guide, handle, scope, and meter geometry on stable editor colors.
- Make dense video inspector, effects, Color, Motion, asset, audio, and workspace controls readable in both light and dark themes.
- Let Image Editor canvas controls, transparency grids, selection handles, and previews use the protected canvas palette instead of organization page colors.
- Use one brand-aware color picker across the app, Image Editor, and Video Editor instead of browser color inputs.
- Export Main, any top-level sequence, or a reusable motion composition without leaving the active editor timeline. The export dialog shows and uses the selected timeline's own resolution, frame rate, duration, range, and mix.
- Browse shortcuts on an interactive keyboard and edit primary and alternate bindings together.
- Review every shortcut preset change and conflict before applying it, then undo the import if needed.

### Fixed

- Keep mobile appearance choices inside the More menu instead of opening them beyond the screen edge.
- Make menus opaque so page content cannot bleed through and reduce text contrast while scrolling.
- Prevent light themes from leaving dark preview surrounds, transport bars, timeline docks, track canvases, Color timelines, or Motion empty states inside either editor.
- Restore the anonymous Image Editor create, reload, and export flow after undefined icon bindings broke the public route and tool rails.
- Prevent the Image Editor custom-size and gradient color controls from overflowing narrow screens.
- Translate the remaining visible Video Editor color, assistant, and local-processing labels.
- Theme the Video Editor timeline navigator and protected scrollbars instead of leaving a dark strip in light themes.
- Load AI meme previews in order so every suggestion appears without a manual retry.
- Stop obsolete token-refresh jobs for disconnected or revoked accounts from retrying and raising terminal background-job alerts.
- Record a safe error message when a real token refresh fails.

## [4.18.0] - 2026-09-04

### Changed

- Keep page and mobile data available while OpenPost refreshes it in the background, with fewer repeated loading states when moving through the app.
- Load the app shell with one startup request instead of a settings chain, and keep workspace data isolated per workspace and per signed-in actor.
- Apply one organization theme across authenticated product chrome while preserving provider marks, status meaning, workspace identity, and specialized editor visuals.
- Page theme revision history and uploaded assets with stable cursors instead of loading an Organization's full history at once.
- Record the editors hub as the one multi-section loading exception in the server-state query migration spec. Each image and video section keeps its own delayed boundary while the shared header and search stay mounted.
- CI now runs the full release-candidate matrix for release tags instead of every push to `main`. Main pushes plan from the pushed diff, so untouched surfaces (for example the Android candidate) skip their jobs, and the release workflow waits for the tag's own CI run before promoting its artifacts.
- Backend tests run once with the race detector and coverage together instead of as two separate suites.
- Keep the active video project's resolution, frame rate, duration, timeline item count, media count, and recovery issue count visible in the desktop editor bar.
- Add an immediate retry action when a local video project save fails.
- Bring the video project library and audio-effects rack onto the organization theme and type scale, including the shared keyboard and touch-friendly slider for audio panning.

### Fixed

- Published Facebook Page image Stories through Meta's required unpublished-photo flow and report generic Meta rejections without suggesting the Story may already be live.
- Keep published organization themes visible after the full built-in catalog, show mobile navigation inside phone previews, preserve valid color randomization, and render pill actions for theme families that specify them.
- Paginate the Publications Activity, failed-jobs, and publication-history lists with cached infinite queries. Loaded pages stay in the Query cache under the workspace and bucket key, so revisits and tab switches reuse them instead of refetching page one.
- Invalidate exact activity buckets on publication moves. Reschedules, retries, dismissals, restores, publishes, draft deletes, and day-dialog deletes carry old and new buckets, so unrelated buckets and the failed-jobs list no longer refetch. Generic refreshes keep the previous whole-workspace behavior.
- Give the publication detail route a stable loading chrome. The cold detail load renders inside the shared page container instead of a bare loader.
- Add a lint boundary against effect-driven fetching. `scripts/check-query-effect-fetch.mjs` fails on transport or imperative Query reads inside render-path effects, with named exceptions; it runs in the Query migration policy stage next to the raw-GET gate.
- Let AI meme suggestions finish after five seconds while keeping meme and feedback request bodies size-limited.
- Increased the mobile bottom navigation labels from 10px to 12px with a 16px line height, keeping 56px touch targets on small screens.
- Prevent hidden project import controls from widening the video project library on phones.

### Added

- Give organizations a versioned theme library with built-in and custom themes, workspace assignments, safe scheme fallback, live previews, and web and mobile support.
- Add a guided theme editor for semantic color, type, spacing, shape, motion, icons, fonts, and decorative assets.
- Add an Appearance section in organization settings to browse the library, edit drafts, publish revisions, and assign workspace themes.
- Added an `openpost grant-admin --email <address>` maintenance command so self-host operators can promote an existing account to instance administrator when no account can reach instance settings, for example after restoring a database volume that predates the automatic first-admin bootstrap.

## [4.17.2] - 2026-09-02

### Fixed

- Exposed the hosted product, pricing, trial terms, and policy links to website review crawlers that do not run JavaScript.

## [4.17.1] - 2026-09-01

### Fixed

- Let automated reviewers crawl the signed-out Hosted landing page while keeping private app routes out of search results.

## [4.17.0] - 2026-09-01

### Added

- Added consent-aware browser analytics choices with persistent first-party, limited cookieless, and fully off modes across the app, website, and documentation.
- Added a Refresh profile action to connected account details so current provider names and profile pictures can be fetched without reconnecting the account.
- Published verifiable OpenPost Agent Skills, current API and MCP discovery metadata, and a standard favicon for integration directories.

### Fixed

- Kept utility and authenticated app pages out of search indexes while preserving public profile discovery, and compressed app HTML for browsers that accept gzip or Brotli.
- Corrected app crawler rules, Content Signals, OAuth resource discovery, and public Link headers.
- Extended production proof across the new discovery endpoints, generated artifacts, crawler policies, Content Signal headers, and favicon.

### Changed

- Persistent browser analytics now preserve cross-subdomain acquisition, returning visits, sessions, country, bot filtering, and FCP while replay, broad autocapture, heatmaps, surveys, console capture, network payloads, and precise location stay disabled.

## [4.16.1] - 2026-09-01

### Changed

- Finished the hard cutover to `openpo.st`. Current application, media, telemetry, email, API, CLI, MCP, mobile, and public metadata now use the new domain. Former public hosts only redirect to their matching `openpo.st` address.

### Fixed

- Restored the public Hosted landing page at the app root so visitors and payment-provider reviewers can inspect current pricing and policies before signing in.

## [4.16.0] - 2026-09-01

### Fixed

- Made X engagement reply collection incremental and bounded, with a durable per-account daily read budget, provider backoff, and slower age-based polling so scheduled and manual refreshes cannot repeat costly full conversation searches.
- Keep Video Editor source-monitor shortcuts available when browser-cached code loads without Svelte compiler helpers.
- Keep video timeline thumbnails visible when a decoded frame is released during rendering.
- Reload the current public or application page when a deployment leaves the browser with an outdated JavaScript module.
- Fixed Instagram account discovery failing when Meta rejects an unsupported IG User field.
- Discover every connectable Facebook Page and linked Instagram professional account across paginated results and Business Portfolios.
- Classify Meta token, permission, rate-limit, and transient publishing failures correctly, and retry only the known transient Threads container propagation response.
- Resume interrupted Instagram container publishing without creating a duplicate post.
- Normalize uploaded media filenames to valid UTF-8 before storing them.
- Align Analytics result columns and identify social accounts with their platform throughout account-sensitive actions and messages.
- Fixed Android release checks so normal builds can reuse the current identity and release preparation automatically advances the app version and version code.

### Changed

- Synchronized whole-account Analytics and Repurpose contracts, privacy disclosures, provider readiness claims, operator guidance, and generated web/mobile API consumers.
- Advanced the Hosted Privacy Policy to 2026-09-01 to disclose bounded eligible external-content text while preserving the raw-payload, credential, remote-media, and telemetry exclusions.
- Analytics measurements now preserve provider source, integer unit, aggregation meaning, reporting period, and optional display scale while keeping legacy analytics history readable.
- Polished Analytics into one accessible managed-and-external content scan with truthful account-history coverage, server evidence details, and phone-safe Repurpose actions.
- Require current Pinterest Standard access and matching live certification before production connection or publishing is advertised.
- Keep Pinterest production delivery gated on current Standard access and live certification, and stop rather than replay a Pin create whose outcome may be ambiguous.
- Move OpenPost's canonical website, documentation, Hosted service, public media, telemetry proxy, and support address to the `openpo.st` domain while keeping the recorded old-domain compatibility paths available.
- Keep the Hosted sign-in page reviewable without creating a second marketing homepage, with direct pricing and policy links plus a no-JavaScript fallback.
- Re-register a dynamic Mastodon application when its configured callback changes, so a new connection returns to the current Hosted domain while existing grants stay intact.
- Replace the custom billing form with Paddle's managed checkout overlay and support Paddle transaction links without requiring an OpenPost sign-in.
- Redesign marketing and documentation social preview images with clearer type and restrained OpenPost branding.

### Added

- Resume Pinterest video Pin registration, upload, processing checks, creation, and read-only reconciliation from durable checkpoints.
- Validate the MP4 video and public JPEG or PNG cover before Pinterest receives publishing work.
- Discover bounded, read-only Pinterest Pins and exact-link managed Pin IDs without creating Publications.
- Persist explicit-window Pinterest account and Pin impressions, engagements, saves, Pin clicks, outbound clicks, supported video views, and weighted click rate while preserving missing metrics.
- Keep Pinterest discovery, analytics, and publishing behind independent current Standard-access and certification evidence.
- Added workspace-bound 15-minute Telegram connection commands with authenticated one-time webhook consumption, verified channel/group permissions, and explicit since-installation coverage.
- Added certification-gated Telegram bot publishing for text, photos, videos, PDF documents, and compatible media groups, with permission rechecks, ordered caption-overflow messages, and durable receipts. The bot path remains unavailable until its exact deployment and operations have current approval and certification evidence.
- Added authenticated Telegram channel observation from bot installation onward, including external channel posts, semantic reaction counts, account-only member counts, and independent observation and analytics readiness.
- Added Discord bot installation with guild selection and permitted text or announcement channel targets while keeping incoming-webhook connections available.
- Added certification-gated Discord bot delivery for typed embeds, direct attachments, and permission-approved member or role mentions with deny-all implicit mention defaults and durable reconciliation. Bot mode remains unavailable until certified; existing incoming-webhook connections remain supported and are not placed behind the bot certification gate.
- Added certification-gated, bounded Discord bot analytics for approximate guild membership plus reactions and thread replies on exact OpenPost-published message receipts. Bot analytics remain unavailable until certified, never read guild message history, and do not affect existing Discord webhook support or invent views, reach, or impressions.
- Added a bounded account-content inventory with immutable analytics snapshots, discovery checkpoints, normalized observations, and optional provider discovery and batch-measurement contracts.
- Added durable, rate-aware account content discovery with bounded initial history, daily eligibility, truthful provider outcomes, and crash-safe page continuation.
- Added bounded YouTube upload discovery with paginated channel history, lifetime video statistics, and exact matching to OpenPost-published Renditions.
- Added source-bound whole-account analytics reads with deduplicated OpenPost and external content, per-account discovery coverage, and provider metric semantics.
- Added stored, explainable analytics insights with compatible-period ranking, explicit insufficient-data states, source context, and unified OpenPost and external content results.
- Added an editor-authorized Repurpose action for managed and externally discovered analytics content that opens fresh local direction review without changing the source, creating a draft, contacting a provider, or starting an AI build.
- Added date-bounded YouTube Analytics report metrics while keeping Data API lifetime counters visibly separate.
- Added bounded account-content discovery for connected Instagram professional accounts, Threads profiles, and Facebook Pages, with approved-scope checks, safe links, truthful partial coverage, and exact matching to OpenPost-published Renditions.
- Added bounded TikTok video discovery with opaque pagination, inline lifetime metrics, safe public URLs, and exact matching to OpenPost-published Renditions.
- Added bounded public-post discovery for Mastodon and Bluesky with server-scoped identities, safe links, explicit partial coverage, pagination, and exact matching to OpenPost-published Renditions.
- Added bounded X and scope-gated LinkedIn Organization Page account-history discovery. X provider reads remain disabled until the operator grants a positive daily request budget, and LinkedIn member history remains unavailable.
- Added instance-owned Pinterest, Telegram bot, and Discord bot application contracts, typed destination settings, and provider-safe target identities while preserving Discord incoming webhooks as a separate connection mode.
- Added durable, single-use signed bot connection codes and safe idempotent webhook ingestion for upcoming bot providers.
- Connect Pinterest accounts in development or certification flows, page every board, and load sections only for the selected board.
- Recheck Pinterest board ownership, section relationship, and account access before publishing work begins.
- Publish certified single-image and multi-image organic Pinterest Pins to the exact selected board and section with ordered media, title, description, destination link, image alt text, and AI-generated disclosure.
- Warn before an upcoming scheduled publication uses an account that needs to be reconnected.

### Security

- Keep Pinterest upload credentials in encrypted media-delivery state, clear them after upload, and never replay a final Pin create with an ambiguous outcome.

## [4.15.0] - 2026-08-31

### Fixed

- Connect Facebook Pages and linked Instagram professional accounts owned by a Meta Business Portfolio, and log account discovery failures for operators.
- Make AI publication discovery complete reliably while bounding web-search context, model cost, and citation verification time.

## [4.14.0] - 2026-08-30

### Fixed

- Kept the composer AI action contrast readable while it changes from Ideate to Build with AI.
- Reject the public secret shown by older binary-install instructions and generate independent JWT and encryption keys in the current guide.
- Kept X OAuth callbacks working across mixed keyring rollout peers and removed expired plaintext request secrets during encryption-key rotation.
- Refuse to start when JWT or encryption secrets still use tracked public example placeholders, and keep bootstrap and data-plane credentials deployment-owned.
- Added rollback-safe, versioned encryption-key rotation with dual reads, bounded database re-encryption, and authenticated current-key verification across every persisted ciphertext store.
- Hosted readiness now proves PostgreSQL and required S3 write, read, and delete access with bounded requests, while release CI exercises the production-shaped data plane without skipped PostgreSQL coverage.
- Blob operations now honor cancellation without corrupting local files, failed media writes roll back with bounded cleanup, and PostgreSQL pools have role-specific budgets plus saturation signals.
- Made shutdown drain readiness, HTTP requests, and workers under one deadline, while persisting interrupted job state with a fresh bounded context.
- Serialized schema setup across PostgreSQL replicas and SQLite processes.
- Kept the Video Editor preview and timeline visible while phone-sized asset and edit tools open in contextual panels.
- Removed the duplicate Properties heading, exposed selected asset tabs to assistive technology, and enlarged coarse-pointer controls without bloating desktop controls.
- Kept Video Editor slider keys inside inspector controls, restored draft values on Escape, and preserved visible focus rings.
- Restored timeout recovery for AI publication discovery and meme suggestions after the provider SDK exhausts its internal retries.
- Kept the AI workspace fully inside the viewport at desktop and mobile sizes.
- Open new video projects centered in Fit view, deselect clips from the empty preview, and keep Motion controls inside their pane.
- Keep video clips from occupying the same track at the same time unless an explicit transition connects them.
- Keep the compact stock-media search focused on search and filters instead of repeating provider guidance.
- Show folder-backed Video Editor projects beside cloud Image Editor designs, with independent search, loading, permission, empty, and error states.
- Rechecked destination setup after every cold launch instead of opening Drafts before an active account exists.
- Made OAuth callback states and X request tokens atomic so one credential cannot authorize two concurrent callbacks.
- Kept public-route evidence checks reliable when the release gate captures Turbo's build plan.
- Prevented concurrent Threads account connections from mixing provider user IDs, and rejected token/profile identity mismatches.
- Kept an Image Editor design open when device storage rejects the final save.
- Marked the active Image Editor page for assistive technology and kept coarse-pointer color swatches inside the picker.
- Keep effect and transition previews smooth by rendering only visible cards through bounded, deduplicated preview queues.
- Apply effects to the current selection or a timed adjustment layer, and place transitions only on valid cuts without false errors when reapplying the current choice.
- Remove duplicate Program and Scopes header rows from the Color workspace while preserving the labelled preview, compact scope controls, and resize seam.

### Changed

- Keep the mobile API schema current and publish Android builds with a monotonic version plus revision and APK digest evidence.
- Align release Go and Bun toolchains, declare image and standalone media dependencies, and stop upgrading the pinned container base during builds.
- Gate repository policy on redacted scans of both candidate commit history and current files.
- Emit server and worker logs as revision-aware JSON on stdout and redact credential-shaped fields and values.
- Kept the composer AI action anchored while it slides from Ideate to Build with AI as the draft gains text.
- Open AI ideation in a compact brief dialog, then smoothly expand the same dialog into the full idea workspace.
- Made short analytics series fill the available chart width.
- Reworked the Video Editor media area into a full-height tool rail and resizable content pane, with the timeline starting beside it.
- Made persistent side and bottom panes resizable across both editors, with keyboard controls and predictable reset sizes.
- Restored local Video Editor projects to the Editors library alongside Image Editor designs.
- Reserved mobile button depth for eight forward actions and kept routine filled controls flat.
- Corrected Android availability metadata, current Settings paths, and the built-in AI creation guide.
- Clarified who the home page and free tools serve before scripts load.
- Aligned editor panel headings and expanded editor hit areas for coarse pointers without enlarging their visual marks.
- Expanded the Video Editor tool rail with Stock, text templates, shapes, effects, transitions, Lottie, transcript, and AI creation tools that can add or drag content to the timeline.
- Added the full FreeCut-inspired effect and transition catalogs with live visual previews and responsive, resizable workspace panes.

### Added

- Added explicit `all`, `web`, `worker`, and `migrate` process roles so hosted deployments can migrate once and scale HTTP and durable jobs independently.

## [4.13.1] - 2026-08-30

### Fixed

- Kept source-anchored speed curves attached during slip edits, and mapped timeline waveforms and filmstrips through variable-speed playback.

## [4.13.0] - 2026-08-30

### Fixed

- Kept transcript word shortcuts inside transcript editing, added keyboard access to word menus, and preserved Space playback while transcript words are focused.
- Prevented growth discovery jobs from deadlocking on SQLite single-connection deployments when initializing sync state for newly connected social accounts.
- Rebuilt Quick Cut segment controls so time ranges, cut mode, preview, and export stay readable on desktop and mobile, and kept mobile notifications within the viewport.

### Added

- Added source-anchored speed curves with linked audio/video editing, exact transcript and split mapping, pitch-preserving preview, and bounded variable-tempo export.

## [4.12.0] - 2026-08-30

### Changed

- Rebuilt the Video Editor Color workspace around dedicated grading controls, graded filmstrips, scopes, curves, and full keyframe editing.
- Matched FreeCut's grading readouts and section workflow with labeled scope guides, parade and vectorscope targets, visible grade actions and preset gallery, adjustment-layer creation, and per-section reset, bypass, and remove controls.
- Matched FreeCut's effect-stack workflow with one-click effect insertion, compact stack controls, collapsible panels, selection-wide bypass, and Color-aware effect filtering.
- Isolated Motion into its own composition preview and timeline, with blank composition creation, canvas controls, last-composition restore, and exact Edit return navigation.
- Reorganized animation around FreeCut's source workflow with global search, compatibility filtering, an undoable applied-animation summary, and direct Edit-to-Motion clip creation.
- Tracked each generated animation preset through keyframe edits so one applied preset can be removed without deleting manual animation.
- Rebuilt clip transforms around FreeCut's Position, Size, Rotation, Anchor, and Appearance workflow with scrubbable unit-aware fields, mixed selections, linked dimensions, grouped blend modes, reset actions, and one-step undo.
- Matched FreeCut's source-pixel crop workflow with multi-clip scrubbing, reset and auto-key controls, signed edge softness, and the same fixed-source crop geometry in preview and export.
- Rebuilt playback controls around FreeCut's live speed and fade workflow, including mixed multi-clip values, linked A/V rate stretching, reset actions, reverse status, and one undo entry per gesture.
- Matched FreeCut's multi-clip audio core with linked-audio selection, live dB gain and fade controls, throttled pitch editing, gain auto-keying, mixed values, and atomic resets while retaining OpenPost's advanced EQ and cleanup tools.
- Rebuilt parametric EQ from FreeCut's source with an interactive logarithmic response graph, pointer and keyboard band editing, mixed multi-clip presets, linked-audio targeting, and one undo step per edit.
- Added FreeCut's shape gradient swap and path-order controls, including undoable reverse and first-point actions in each path point's keyboard-accessible context menu.
- Added FreeCut's independent None, Shadow, Outline, and Glow text effects, including atomic multi-text selection updates.
- Added duration-preserving speed and reverse controls for animated GIF and WebP clips, detected from imported animation metadata rather than file names.
- Completed FreeCut's transition inspector behavior with registry-wide search, duration and per-control resets, and handle-safe placement choices.
- Matched FreeCut's marker inspector with live timecode, quick colors, reset, and the same color actions in the marker context menu.
- Added FreeCut's remappable Razor and split-at-cursor commands, including pointer-precise linked-clip cuts and keyboard operation.
- Added LosslessCut-style remove-ranges export to Quick Cut, with source-aware complements, project persistence, and lossless or exact output through the existing export path.
- Added LosslessCut-style Smart Cut for exact Quick Cut exports: only the leading GOP and audio are re-encoded while unchanged video packets are copied, including compatible merged exports.
- Added Quick Cut segment interchange for CSV, TSV, chapter text, and SRT, with editable labels and source-bound validation.
- Added progressive selected-stream waveforms plus pointer-centered zoom, wheel panning, drag scrubbing, keyframe ticks, and playhead follow to the Quick Cut timeline.
- Preserved container tags, raw same-format metadata, track names, languages, and dispositions across merged lossless, Smart Cut, and re-encoded Quick Cut exports.
- Added source-resolution PNG and JPEG frame capture to Quick Cut, including clipboard copy and playback, mark, and capture actions on the video context menu.
- Routed Quick Cut through the shared remappable editor shortcut catalog, including focused-button-safe playback, frame stepping, marks, range deletion, loop control, and live shortcut hints.
- Added beat-driven editing from OpenReel's source workflows: smart, one-per-beat, and duration-preserving clip sync across selected tracks, offsets and beat cadence, plus four-beat source cuts.
- Kept AI review inside the existing composer, with conflict-safe apply, original restoration, compact per-platform strategy summaries, and conservative adaptation for providers without a native creative model.
- Moved all AI requests to the official OpenAI Go SDK while preserving OpenRouter provider routing, privacy controls, web search, and multimodal inputs.
- Consolidated public documentation into canonical user, provider, configuration, installation, self-hosting, operations, and API routes, and removed duplicate or internal-only pages.
- Kept one authoritative Docker Compose example, moved provider readiness and invitation delivery guidance to operator audiences, and updated generated documentation surfaces and links.
- Consolidated the marketing self-hosting, AGPL source, contributor, and deployment-choice content at `/self-hosting`.
- Removed the `/open-source` and `/compare` marketing route families and their evidence, discovery, navigation, and test surfaces.
- Centralized marketing navigation views in one categorized registry.
- Made the mobile first-use screen lead with Hosted sign-in while keeping self-hosted setup clear and secondary.
- Reduced the depth of primary mobile buttons to match the flatter app hierarchy.
- Simplified the marketing and documentation entry points around OpenPost's real publication workflow.
- Grouped documentation navigation by user task and clarified that provider adapters and Hosted certification are separate.
- Shortened the README product copy and added reproducible OpenPost Image Editor and OpenPost Video Editor screenshots.
- Consolidated Publications, Inbox communications, and account management on their canonical routes across the web and mobile apps.
- Removed the public app homepage and the legacy Studio, Video Studio, Activity, Posts, and standalone Accounts routes without redirects.
- Flattened routine app and editor controls so depth marks only the current focal action or a temporary layer.
- Made Editors visible in primary workspace navigation and added readable labels to mobile navigation.
- Simplified the OpenPost Image Editor start screen to lead with real starter templates.
- Reduced visual noise in the marketing hero and Image Editor template chooser.
- Made the first Image Editor guidance select the primary editable text and avoid redundant desktop actions.

### Fixed

- Kept hidden grading effects stable during multi-clip reordering, bypass, reset, and removal actions.
- Applied unanimated multi-clip transforms to every selected clip even when the playhead is outside some clips.
- Migrated legacy ratio crop keyframes to source pixels so the keyframe graph, canvas handles, inspector, preview, and export use one unit contract.
- Matched meme caption sizing and line spacing to the pinned memegen renderer, retried transient previews, and made meme and discovery JSON generation use strict schemas with bounded recovery.
- Kept rejected AI builds on direction selection, aligned generated directions with create limits, and made ideation start from one optional brief and an explicit choice.
- Kept CLI media usage output aligned with the Publication API contract.
- Updated MCP prompts and the scheduler widget to use canonical Publication operations and results.
- Corrected API migration, settings navigation, and provider-readiness wording in the public documentation.
- Restored iOS builds on Xcode 26.2 while the pinned Expo packages await upstream Swift compatibility releases.

### Added

- Added composer-native AI ideation, five-direction drafting, durable platform-specific Rendition generation, voice profiles, internal source checks, and opt-in meme recommendations.
- Analytics can now compare daily views, engagement, and follower changes by post, platform, or account. Summary stats and the publication table are easier to scan.

## [4.11.0] - 2026-08-29

### Changed

- Simplified the Video Editor workspace around the preview, contextual inspector, and resizable timeline while keeping advanced actions in focused menus.

### Fixed

- Made Space control playback even when a menu button has focus, with Backspace lift delete and Delete ripple delete preserved.
- AI generation now retries once when the provider SDK reaches its internal deadline before the feature request budget is exhausted.

## [4.10.0] - 2026-08-29

### Added

- Added right-click and Shift+F10 segment actions to Quick Cut, including preview, export, enable or disable, ordering, and removal.
- Added right-click and Shift+F10 actions for selecting, reconnecting, and removing Quick Cut sources.

### Fixed

- Let release planning retain the previous release owner for paths deleted since the last tag.
- Kept Quick Cut playback on the saved transport shortcut when a non-editable button has focus.
- Removed the duplicate Quick Cut segment action list while keeping Preview and Export visible on each segment.
- Restored Quick Cut reconnect, success, and stream-selection reset messages in every supported locale.
- Made the translation gate reject static frontend message calls that are missing from the catalogs.
- Removed dependent segments, marks, saved handles, and stale preview URLs when a Quick Cut source is removed.
- Kept source removal atomic when workspace persistence fails and returned cleanly to the empty state after removing the final source.
- Kept multi-source controls compact by showing stream settings only for the active source.
- Kept notifications inside narrow mobile viewports instead of extending past the right edge.

## [4.9.0] - 2026-08-29

### Added

- Add direct right-click actions for reordering, resetting, toggling, and removing Video Editor effects.
- Add transcript word context actions for copying, cutting, staging, restoring, and committing edits.
- Add right-click actions for opening, renaming, duplicating, reordering, and closing Video Editor sequence tabs.
- Add right-click Download and Delete actions to Video Editor saved export rows.
- Add state-aware right-click actions to Video Editor render queue jobs.

### Fixed

- Stop context-menu listeners from surviving Video Editor navigation and reading stale interface state.
- Reject static images before animated-frame extraction without logging an expected decode warning.

## [4.8.0] - 2026-08-28

### Fixed

- Let production releases resume an already prepared candidate without trying to create an empty commit.
- Show Video Editor shortcut keys using the active keyboard layout when the browser provides it.
- Make Space control the active video monitor without clicking focused controls, with Backspace for lift delete and Delete for ripple delete.
- Saved keyboard bindings now control duplicate, select all, group, nudge, reorder, copy, paste, and delete actions in the 2D composition timeline without hijacking focused controls.
- Prevent touch-sized timeline resize controls from covering clips, transitions, and empty space in narrow windows used with a mouse or trackpad.
- AI post building and meme suggestions now retry transient managed-provider failures within their full content-generation budget instead of failing after five seconds.
- Keep video editor shortcuts active after selecting a timeline clip with the pointer.
- Create the SQLite database directory before opening it, so a fresh install with a volume mounted over the data path boots instead of failing with a misleading "unable to open database file" error.
- Duplicate migration version numbers no longer silently skip migrations. Versions 094 and 108 were each assigned to two files, so `108_idempotency_records.sql` never ran (requests carrying an `Idempotency-Key` failed with 503 "no such table: idempotency_records") and `094_workspace_invitation_delivery.sql` was skipped on upgraded databases. The skipped migrations are renumbered to 110 and 111 so existing installations heal on their next start, and the migration runner now refuses to start when two files share a version.
- Make track rename and reorder shortcuts editable, removable, and portable through Video Editor shortcut presets.
- Keep the Video Editor keyframe graph and dope sheet usable together at narrow widths.
- Keep compact calendar date ranges visible and align published-history checks with the visible calendar item.
- Keep the mobile Video Editor inspector actions clear of the timeline at short phone heights.
- Release commands now stay bound to the OpenPost repository when a checkout has extra review remotes.

### Added

- Let mobile users add an image while starting a post, then review or remove it in the existing draft editor.
- Choose a common social-video canvas or exact dimensions and frame rate when creating a Video Editor project.
- Browse, seek, remove, or clear every Video Editor timeline marker from one compact list.
- Change an existing Video Editor project's canvas size and background with undo and autosave.
- Edit a Video Editor project's name, description, dimensions, and frame rate from the project library.
- Use right-click or Shift+F10 for contextual Video Editor actions on clips, timeline space, tracks, markers, media, sequences, and projects.
- Right-click the Program monitor to choose any overlapping visual layer under the pointer, including animated, rotated, and scaled layers.
- Right-click 2D composition layer and group rows to rename, group, duplicate, copy, paste, or delete them with the same undoable actions as the toolbar.
- Analyze, refresh, or cancel one video or image Scene Browser index from its media-row overflow or right-click menu.
- Delete project media from its overflow or right-click menu with an exact timeline-impact warning, shared-file protection, and durable failure recovery.
- Use target-aware timeline right-click menus for transitions and applicable clip actions such as join, freeze frame, layout, captions, and keyframe cleanup.
- Open reverse, scene splitting, captions, speech cleanup, text-to-speech, and compound clip tools directly from timeline clip context menus.
- Copy and paste color grades across selected clips from the timeline context menu.
- Join a split clip directly with its previous or next continuous neighbor from the timeline context menu.
- Choose a fast scan or frame-accurate local AI verification when splitting clips at scene changes.
- Generate, refresh, extract, and consolidate clip captions from one target-aware timeline menu.
- Generate, cancel, and remove preview proxies from each video source menu.
- Rename reusable video sequences from their media-library menus.
- Generate and reuse source transcripts from each audio or video media menu.
- Relink missing or changed video editor media directly from its media-row menus.
- Select media with Command/Ctrl-click or Shift-click, then generate missing proxies or delete the batch from one compact toolbar. Right-click preserves a selected group and reports partial deletion failures without hiding affected sources.
- Select reusable sequences with Command/Ctrl-click or Shift-click, combine them with media sources, and delete the full asset selection from one confirmed, durable operation.
- Let self-hosted operators collect account and content analytics through per-platform HTTP sources when provider analytics API access is unavailable.
- Drag across project media and reusable sequences to select them together, then use focused Delete, Escape, or Command/Ctrl+A shortcuts without stealing timeline or text-editing keys.
- Browse project media and reusable sequences in a responsive grid or compact list, with five persistent card-size choices.
- Edit shape and mask points from a focused right-click menu without losing a multi-point selection.
- Choose the default style for new transcript and AI captions without overwriting later caption edits.
- Toggle canvas-object snapping independently from timeline snapping with `Shift+S`, the canvas magnet, or editor settings.
- Switch timeline edit tools with `V`, `Y`, or `U`, and seek visible edit points with Up or Down.
- Nudge selected visual items by 1 or 10 canvas pixels with remappable keyboard shortcuts.
- Open Scene Browser and focus its search with a remappable Command/Ctrl+Shift+F shortcut.
- Switch between Graph, Dope Sheet, and Split keyframe views and use remappable, scoped keyframe editing commands in Edit and Motion.
- Edit graph and dope-sheet keyframes from target-aware right-click menus with keyboard access and saved shortcut labels.
- Close one timeline gap from empty space or every gap on a track from its right-click menu, with sync-lock, linked-media, lock, and one-step undo safety.
- Add video or audio tracks and remove every empty track from the track-header right-click menu, with safe handling for empty timelines and groups.
- Let instance administrators edit the base and platform-specific writing prompts used for AI social-post generation.

## [4.7.0] - 2026-08-28

### Fixed

- Reject malformed changelog fragments before release preparation can omit and delete them, and keep generated release notes formatter-clean.
- Stop the Video Editor project catalog from migrating preserved schema backups and creating recursive backup copies before a project is opened.
- Enabled Pop, Zoom, Spin, Pulse, and Breath motion on text without changing its layout or line wrapping.
- Prevented unused or disconnected Quick Cut sources from blocking valid exports.
- Keep long timeline waveforms responsive by rendering only the visible window, with centered peaks and exact trim and reverse mapping.
- Merge Quick Cut sources with different selected audio-track counts without dropping tracks or failing during transcode.

### Added

- Preserve timestamp-derived frame-rate metrics for imported and relinked video so variable-rate and dropped-frame sources keep accurate trim and frame-selection behavior.

### Changed

- Batch consecutive color effects into one GPU pass so stacked grades preview and export with fewer full-frame draws while preserving the same ordered color output.

## [4.6.2] - 2026-08-28

### Changed

- Document the disk-backed Video Editor, Quick Cut, Recorder, local models, export queue, and explicit Media handoff without retired cloud-project or return-token claims.

### Fixed

- Keep transcript cuts from removing or retiming captions tied to clips on locked tracks.
- Keep corrected auto-caption lines, transcript search, karaoke, and edit-by-transcript words in sync while retaining usable word timing.
- Keep auto-caption word timing inside edited cue bounds and treat a cleared word as deletion instead of retaining a blank transcript token.
- Keep exact merged WebM Quick Cut exports in VP9 and Opus, show real export eligibility before rendering, and reject invalid ranges before they enter the project.
- Keep camera and microphone recording available when a previously selected input was unplugged by falling back to the browser default and clearing the stale choice.
- Preserve the originating draft when sending a Video Editor export to OpenPost and attach the uploaded video when the composer opens.
- Resume a previously running Video Editor render queue after reload while keeping interrupted renders safely paused.
- Refresh the open Saved exports list for every completed queue job, including jobs that finish within the same millisecond.
- List saved image-sequence folders beside rendered files and delete a sequence folder recursively after confirmation.

## [4.6.1] - 2026-08-28

### Fixed

- Restore the saved Video Editor workspace before opening a project deep link or creating a project from another OpenPost surface.
- Keep selected-clip actions contained in a compact, touch-safe inspector toolbar.

## [4.6.0] - 2026-08-27

### Changed

- Video Editor beat analysis and keyframe controls now stay out of the timeline until opened.
- The Video Editor inspector now shows only relevant Properties, Motion, Effects, or Transcript controls while keeping export actions fixed in place.
- FreeCut schema 15 projects now open as backed-up, writable OpenPost projects with their effects, audio levels, transitions, keyframes, captions, Lottie settings, and Motion compositions preserved.
- The writing canvas is open again, scheduling is shorter, and the desktop media picker shows every source.
- Interface sounds now start enabled for visitors who have not saved a preference.
- The landing page leads with the product, the navigation is shorter, and pricing is easier to scan.

## [4.5.0] - 2026-08-27

### Added

- Added Copy as draft for reusing a sent Publication without carrying over its delivery or schedule state.

### Fixed

- Kept connected accounts healthy when OAuth refresh fails because of a provider rate limit, server error, or timeout.
- Blocked X videos outside the provider's supported aspect-ratio range and stopped retrying media that X rejected during processing.

## [4.4.0] - 2026-08-27

### Added

- Video Editor audio ducking: per-clip sidechain settings (`duckOthersDb`, `attackSec`, `releaseSec`, `targetTrackIds`) lower other tracks while a clip plays. Inspector offers direct toggle, amount, attack/release, and scoped track selection with sensible copy. Preview and export share the same gain envelope, including attack/release ramps, deepest-duck overlap, muted/solo/visibility, speed and trim windows, nested sequences, and bus/master ordering. Changes are undoable.
- Quick Cut now has per-source audio and video track selection with durable export semantics. Probing enumerates every video and audio track and stores the selected track indices per source. Project parsing remains backward compatible and validates impossible selections. Preflight, stream copy, transcode, and merged export honor the selection and can produce audio-only or video-only output.
- Video Editor karaoke captions: per-word highlight mode for subtitle items using existing `SubtitleCue.words` timings with configurable active-word foreground and optional active-word background, exposed compactly in the subtitle properties panel.
- Shared deterministic karaoke word selection and cached subtitle layout so preview and export resolve the identical active word at exact frame boundaries, with untimed cues falling back to normal captions without flicker and with line wrapping preserved.
- PNG, JPEG, and WebP image-sequence export for full project, in/out range, and marker batches with exact frame counts, deterministic zero-padded names, and preserved FPS, dimensions, and effects.
- Alpha behavior: PNG and WebP preserve transparent backgrounds; JPEG flattens to the project background. WebP has explicit capability detection with honest fallback/error copy and no silent conversion.
- Bounded directory output via File System Access and ZIP fallback, with streaming/batched worker artifacts and accurate progress, cancellation, and cleanup.
- Worker and main-thread ownership with queue support for image sequences.
- Video Editor audio effect rack: compressor, stereo pan, reverb, delay, chorus, flanger, and distortion share a deep typed effect-chain abstraction and run identically in realtime preview and offline export. The rack is ordered, bypassable, resettable, bounded for safety, persisted/migrated, clone-safe, and undoable as one gesture. Compact accessible UI uses shared controls with good defaults.
- Video Editor beat detection: browser-local, cancellable analyzer for the selected audio or video clip that generates deterministic beat and downbeat markers at project frames with deduped labels and colors. Timeline insertion is atomic and undoable, the analyzer yields to the main thread on long clips, and the compact accessible panel uses shared controls and Paraglide copy.
- Local post-capture noise reduction for recorded mic/webcam/audio clips: per-clip persisted `audioNoiseReductionEnabled`/`audioNoiseReductionAmount` (0-100), compact accessible controls in clip properties, deterministic spectral gate that runs entirely on-device with identical preview and export output, bounded CPU/memory and abort/cleanup, no cloud upload, and correct ordering with EQ, pitch/speed, ducking and mixer.
- Video Editor recording now detects browser capabilities, exposes an explicit cursor mode where supported, and preserves honest system/tab audio truth from capture through workspace artifact, media metadata, timeline import, preview, and export. Adds stable persisted capture metadata with migration for legacy media.
- Procedural backgrounds for the Video Editor with mesh gradients (4-corner bilinear with smoothness, rotation, scale and offset) and repeatable patterns (dots, grid, stripes, checker) rendered deterministically at any resolution and frame. GPU fragment path is used for large tiles with exact CPU canvas fallback; preview and export share the same `CanvasStackCompositor` path so pixels are identical.
- Typed persisted `background` item model (`background` item kind, `ProceduralBackground` union) with migration 4, normalization/clamping, clone-safe deep copy and keyframe-compatible parameters (`backgroundRotation`, `backgroundScale`, `backgroundOffsetX/Y`, `backgroundSmoothness`, `backgroundDensity`, `backgroundForegroundOpacity`) resolved through the existing animated-properties seam and undo history.
- Eight built-in presets (Sunset/Ocean/Forest/Neon mesh + Dots/Grid/Stripes/Checker) stored immutably and cloned on apply; no mutable shared preset state and no bespoke parallel renderer.
- Compact responsive inspector and creation UI using shared primitives (`Button`, `Input`, `Slider`, `AppSelect`, `Label`, `Tabs`): preset grid, kind switch, color pickers, pattern selectors, density/opacity/rotation/scale/offset sliders. Honest alpha/blend via item `transform.opacity` and `blendMode` on the shared stack; accessible labels, keyboard focus, visible focus ring, and 320px layout verified in Chromium.
- Native concise copy for all ten editor locales (`en`, `es`, `fr`, `de`, `pt`, `pt-BR`, `tr`, `ja`, `ko`, `zh`) for the new panel and controls.

### Changed

- Preview and export audio graphs now apply the shared effect chain after EQ and before the mixer, preserving existing EQ, pitch, fades, and ducking and without creating extra AudioContexts.
- Recording setup shows honest capability states for screen, cursor, and system audio and never claims an audio stream exists merely because requested. Cancellation and track teardown are clean and bounded.

### Fixed

- Preview and export use actual captured tracks without duplicating or dropping audio; inactive system audio is reported as unavailable rather than presented as present.

## [4.3.2] - 2026-08-27

### Fixed

- Accept current npm metadata output when verifying a clean n8n community-node install.

## [4.3.1] - 2026-08-27

### Fixed

- The official n8n package now passes current npm and n8n publication checks while keeping write-capable OpenPost actions unavailable to AI tools.

## [4.3.0] - 2026-08-27

### Added

- Mobile idea capture can now turn a rough note into one editable post with destination-specific renditions, then send the reviewed result to the workspace's next queue slot. Manual writing and scheduling remain available when AI is disabled.
- Failed publications can now be dismissed without deleting their delivery history and restored immediately with Undo from mobile or web.

### Fixed

- Android scheduling now opens the date and time steps reliably, calendar weeks always show all seven days, and composer drawers stay usable above the keyboard.

## [4.2.0] - 2026-08-27

### Added

- Rolling and ripple edits now show a live 2-up OUT/IN comparison in the program monitor while dragging. The overlay is owned by the timeline gesture, publishes only from the snapped and validated plan, and clears on commit, Escape, pointer cancel, destroy, and tool changes. It reuses PreviewLayer and the existing decoder prewarm, proxy, and filmstrip path without a second owner, handles gaps, speed, reverse, sourceStart/sourceEnd/sourceFps, linked audio-to-visual companions, and image/composition/Lottie sources, and labels OUT, IN, and GAP with high-contrast timecodes that remain usable at 320 px without hiding export or quality failures. Slip shows new IN/OUT with baseline IN/OUT corners; slide shows the left OUT and right IN at the new cut with their pre-drag baselines as corner thumbnails, both rendered as fitted virtual items so the compared frame is always visible and aspect-correct.
- Focused 2D composition timeline for Motion workspace. When a `composite-2d` composition is active the footer shows a single dedicated surface instead of stacking. The compact layout keeps layer names, in/out work area and FPS header always visible, uses a shared row model so sidebar labels and the scrollable bar/keyframe lanes stay aligned, and collapses to a single column below 640px without widening a 320px page. Scrubbing the ruler seeks via the shared clock without marking the project dirty or calling autosave.
- Layer rows expose Position, Scale and Anchor as localized vector lanes. Diamonds are rendered in the scroll surface, culled via the shared timeline viewport, and use typed vector helpers without `as any`. Diamonds are interactive buttons wired to the shared `keyframeSelectionStore`; dragging a diamond repositions its frame through atomic keyframe actions with a single undo and restores on Escape or pointercancel.
- Layer bars support pointer move and start/end trim with edge detection, adaptive snapping via shared snap targets, a single commit/undo on release, Escape/pointercancel restore, locked-track guards, and no autosave while drafting. Drafts reuse `planLinkedMoveGesture` and `planTrimGesture` instead of reimplementing semantics.
- Transform parenting uses a pick-whip that highlights valid layer rows, validates only via `itemById` (no track ID casts), and shows localized cycle/duplicate errors. A successful link or detach clears to a localized success status (“Parent linked”/“Parent removed”), records exactly one undo, and cleans window listeners on destroy.
- In/out handles snapshot once, draft via raw setters, add exactly one undo only if the range actually changed, and restore on pointercancel.
- Edit by Transcript now supports Selection and Project scope, contiguous drag and Shift selection, active-word tracking, Backspace staging, and Ctrl or Command+Enter commit. Transcript tokens keep exact timeline ownership across repeated source uses and linked A/V pairs, while one undoable cut removes the selected phrase and its internal pauses without trimming another use of the same media.
- Transcript Copy and Cut now carry source-trimmed media, linked audio, effects, and timing gaps into the shared timeline clipboard. Paste keeps multi-track alignment, shifts the group past collisions, creates independent links and origins, and lands as one undo step. Reversed clips map transcript ranges back to ascending timeline frames without losing their source span.
- Auto-captions now queue multiple clips, show per-clip progress and queue position, and share one decode across repeated placements of the same source window. Retranscription replaces duplicate generated captions in one undo step, cancellation stays clip-owned, and results cannot attach after the source clip changes or disappears. Generated captions split with their exact source clip, while reverse playback keeps word order, filler removal, and transcript edits mapped to the correct source seconds.
- Screen, camera, and microphone captures now stay linked after insertion. Recorder chunks commit to local storage as they arrive, and a versioned session manifest restores flushed tracks with their original offsets after a tab or browser failure. Recovery remains available until the user adds, downloads, or removes it, and another live recording tab keeps ownership of its active session.
- Recording setup now keeps source, device, countdown, duration, video quality, camera direction, and microphone processing choices across sessions. Screen and camera capture support 720p, 1080p, or 4K at 24, 30, or 60 fps with matching encoder bitrates and storage estimates. A live input meter confirms microphone activity while recording.
- Local voice generation now exposes Supertonic laugh, breath, and sigh tags, remembers the chosen engine, and keeps each preview tied to the text clip that requested it. Older previews can no longer link to a newer text selection by mistake.
- Mixer tracks and the master bus now have separate six-band parametric EQ controls. Their settings persist with projects and compositions, remain undoable, apply in the same order during live preview and export, and correctly disable Quick Cut when audio must be rendered.
- Text items in the focused 2D composition timeline now show typed In, Loop and Out bands derived from the real `textMotion` spec via the shared `getTextMotionTimelineBands` math (including `segmentTextUnits` unit counts, stagger, and half-clip clamping, exact to FreeCut). Bands are rendered in both the sticky layer list and the scrollable lane, culled via the shared viewport, with localized preset and slot labels, duration and unit suffixes, and offset metadata.
- In and Out band bodies drag to change `offsetFrames` from the clip edge; Loop bodies do not offer offset. Band edges drag to change `durationFrames` (In right edge, Out left edge, Loop right handle). Loop duration edits do not create a false offset. All drags use `beginTextMotionEdit` / `updateTextMotionLive` / `commitTextMotionEdit` with a single undo per gesture, live preview via the shared store, `isTrackEffectivelyLocked` group-lock guards, pointer capture with `lostpointercapture` handling, a single stored cleanup for `pointermove` / `up` / `cancel` / `keydown` / `lostcapture` called on every terminal path and onDestroy, Escape and pointercancel restore the exact snapshot even before the 3px threshold, and `pointercancel`/`lostcapture`/`unmount` do not synthesize PointerEvent. No-op drags (clamped to start) add no undo and do not call `onedit`.
- Advertise the hosted API, authentication flow, Markdown pages, sitemap, and OpenAPI contract through an RFC 9727 API catalog, `/auth.md`, and homepage HTTP Link headers.
- Meme Maker now uses OpenPost's own fast, watermark-free renderer, a full built-in template catalog, a larger editing workbench, and template-specific AI guidance.
- Added the official `@getopenpost/n8n-nodes-openpost` package with importable workspace-listing and draft-creation workflows.
- Added a dedicated n8n CI gate for generated contracts, types, tests, lint, builds, package loading, npm payload inspection, and package version discipline.
- Video Editor preview and export now share one WebGL2 compositor and a bounded GPU texture/framebuffer pool. The ping-pong targets reuse exact-size allocations across resize cycles, clear stale pixels, stay isolated per GL context, cap at 96 MB/8 entries, and release on device loss/dispose without leaking ImageBitmap or OffscreenCanvas. Transition branches no longer detach from their canvases on parent resize, and disposing one live stack does not invalidate another. Real Chromium WebGL2 tests cover reuse, resize, context separation, dispose, transition pixel regression, and a layered-timeline allocation benchmark proving second-frame reuse.
- Animated GIF and animated WebP imports now play as real animations instead of frozen first frames. Import probes the true composited frame count, loop duration, and effective frame rate, inserts span one full animation loop, a cancellable worker extracts every frame with exact per-frame container delays into a bounded memory cache with OPFS persistence, and the timeline filmstrip, live preview (including speed and reverse), still capture, and full or range export all read the exact same decoded frames with looping playback.
- The Video Editor now has persisted Edit, Color, and Motion workspaces that keep the same project, playhead, selection, program monitor, and timeline while changing the tools around them. Color uses one fitted dock for grading, effects, and scopes; Motion focuses transforms, presets, text motion, keyframes, property links, and expressions.
- Motion can now create and enter focused 2D compositions, return to the parent sequence, add non-rendering controllers, and attach or detach transform parents. Animated parent chains keep their pose across canvas edits, deletion, compound boundaries, duplication, and project cloning, share cycle guards with property links, and resolve the same way in preview and export.
- Motion compositions now reuse full layer-group controls and can publish plain text and solid text or shape colors. Every placed instance gets independent resettable overrides without changing the source, with matching nested live preview and export output.
- Video Editor ASCII and Paper halftone effects now include their full typed control surfaces and render in both preview and export.
- GPU effects now render on image, text, and subtitle clips as well as video, with one text raster path shared by preview and export.
- The full 54-effect FreeCut GPU catalog now runs in OpenPost, including exact HQ pixel sort and complete direction/order controls for the streak variant.
- Timed adjustment layers now apply ordered CSS and GPU effects to every active visual clip below them in preview and export.
- All 25 clip blend modes now composite against the finished layers below in live preview and export, with one shared GPU stack and an exact CPU fallback.
- A full keyframe value graph now exposes sampled easing curves, direct Bezier handles, shared multi-key selection and movement, snapping, zoom, pan, fit, Alt duplication, keyboard edits, and transition-safe ranges.
- The full dope sheet now supports cross-row marquee and Shift selection, atomic multi-key retime and Alt duplication, keyboard edits, property locks and filters, normalized copy/cut/paste, and reusable cubic or spring easing presets.
- The color workspace now adds RGB Parade, frame-aware auto balance, loupe-based white/black/white point pickers, multi-clip grade copy/paste, saved grade presets, and preview-only before/after or draggable split comparison.
- The Color workspace now includes a whole-project navigator with media thumbnails, compact visual track lanes, markers, in/out range, and a preview-only scrub path that selects clips and commits the exact release frame without adding undo history.
- On-canvas editing now includes rotated source-pixel crop handles, pose-preserving anchor moves, scaled direct text editing, and editable position motion paths with versioned vector keys, smooth or split spatial Bezier handles, keyboard control, cancellation, transition guards, and atomic undo.
- The on-canvas transform gizmo now adds eight rotation-aware edge and corner handles, center or opposite-side scaling, media aspect-ratio control, snapped or free rotation, large touch targets, and precise keyboard edits.
- The complete 44-effect FreeCut transition catalog now includes searchable grouped controls, placement, easing, direction, effect parameters, timeline selection and resizing, exact endpoint timing, undo, and matching preview/export rendering through lazy WebGPU pipelines with Canvas2D fallbacks.
- Transition audio now uses full cut-centered source-handle overlap and sample-level equal-power curves in preview, full export, and range export, while synced audio companions suppress duplicate embedded video audio.
- Projects now support reusable sequences and compound clips with ordered tabs, per-sequence view and undo state, cycle-safe nesting, source-window-correct dissolve, and recursive visual/audio preview and export. Media-pool cards render cached frames from the real nested compositor, create deep independent duplicates, and confirm the exact root and nested reference impact before undoable deletion.
- The Scene Browser now detects cuts off the main thread, stores lazy thumbnails and Lab palettes, captions scenes with local LFM, indexes text and images with MiniLM and CLIP, ranks keyword, semantic, color, and palette searches, and inserts exact source ranges by button or drag with progress, cancellation, and undo.
- Local auto-captions now use a complete Parakeet and Whisper engine registry with model and language controls, safe fallback, streamed decode, warm worker reuse, staged download and inference progress, cancellation, source-window and playback-speed mapping, and removable browser model caches.
- Local voice generation now matches FreeCut with Kokoro, Supertonic 3, and MOSS Nano, all engine voices and language controls, real progress and cancellation, reusable previews, one-time media-pool saves, and atomic insertion at the playhead. OpenPost also pins the Supertonic and MOSS revisions, verifies resumable MOSS files, falls back from unavailable WebGPU adapters, and allows MOSS speed adjustment.
- The complete Video Editor now ships in English, Spanish, French, German, European and Brazilian Portuguese, Turkish, Japanese, Korean, and Simplified Chinese, with native language labels and strict catalog and placeholder checks.
- Shape clips now include rectangle, circle, ellipse, triangle, star, polygon, and heart presets with solid or linear fills, strokes, rounded geometry, direct transforms, effects, blending, nested composition support, and one shared preview/export renderer.
- Shape strokes now support arc-length trim ranges, cyclic offsets, open-path wrapping, animated variable-width start and end tapers, cap-aware outlines, bounded project loading, and the same pixels in preview and export.
- The Video Editor pen tool now draws open or closed Bezier paths with click-or-drag knots, exact curve-preserving point insertion, corner and continuous tangents, direct point and handle editing, keyboard controls, and automatic bounds fitting.
- Shape clips can now act as hard clip or feathered alpha masks with opacity and inversion. Masks affect only lower tracks and render through the same animated compositor in live preview, transitions, nested sequences, still capture, and export; path masks reuse the full Bezier editor and always stay closed.
- Visual clips now support four-point corner pinning with direct canvas handles, keyboard nudges, exact local-pixel controls, size-stable offsets, and the same projective mesh in live preview, masks, transitions, nested sequences, still capture, and export.
- Lottie JSON and dotLottie archives now import as frame-accurate clips with validated native timing, generated thumbnails, speed, reverse, loop and ping-pong modes, source-frame segments, named markers, and one deterministic renderer shared by live preview, nested sequences, still capture, and export.
- The Video Editor now browses featured, popular, recent, and searched public LottieFiles animations with live previews, cancellation, pagination, safe bounded imports, visible license guidance, and persisted creator and license details.
- The Video Editor now groups shapes, stock, stickers, and Lottie under one Assets panel. It searches configured Pexels, Unsplash, and Pixabay sources, enforces streamed import limits, keeps creator and license details, and places stock at the playhead. A lazy local catalog adds 3,145 transparent Microsoft Fluent Emoji stickers with search, reuse, direct insertion, and stored MIT provenance.
- Lottie template clips now expose bundled animation and theme pickers, author text and color controls, grouped palettes, and native scalar or two-axis slots, with the same cached source patch used by preview and export.
- The media pool now opens an independent source monitor for image, audio, video, and Lottie assets, with exact in/out marks, range dragging and playback, timecode or frame display, active-track V/A patching, and keyboard editing.
- Source insert and overwrite edits now place linked native-frame ranges at the playhead, convert frame rates, create requested tracks, preserve surrounding material and split Lottie phase, reject locked targets, and undo as one action.
- Video and audio clips now support exact reverse playback with linked undoable controls, mirrored timeline filmstrips and waveforms, reversed PCM monitoring and export, frame-accurate video export, and a shared cancellable 720p preview conform cached by source fingerprint.
- Continuous split siblings can now be joined from the timeline toolbar or with Shift+J, including linked A/V clips, reversed source windows, transition repair, locked-track guards, and one-step undo.
- Video clips can now insert an exact native-resolution two-second freeze frame from the timeline toolbar or Shift+F, with reversed-source mapping, animated visual-state capture, transition repair, race-safe media cleanup, and one-step undo.
- Timeline ruler scrubbing now plays exact 45 ms audio grains with a persisted toggle, pointer and keyboard control, reverse and nested-composition mapping, mute and solo rules, linked A/V de-duplication, stale-seek dropping, and a decoded Web Audio fallback.
- Timeline tracks now resize from 48 to 140 pixels by pointer or keyboard, support Alt resize-all and double-click reset, cancel cleanly with Escape, persist with the project, scroll vertically, and undo each completed gesture in one step.
- Project markers now render on the ruler with names and colors, drag or move by keyboard, edit label/frame/color, jump with controls or bracket shortcuts, delete with Shift+M, and participate correctly in snapshot undo and redo.
- Timeline zoom now matches FreeCut with a logarithmic control, pointer-anchored coalesced wheel zoom, playhead-anchored buttons, fit and 100% controls, and the full keyboard shortcut set.
- Hovering the timeline now skims the program monitor through a separate ghost playhead and timecode without moving the edit position or seeking audio. Pointer work is coalesced to one update per animation frame and stops during playback, touch input, zoom, dialogs, and edit gestures.
- All 36 supported Video Editor commands now use one customizable shortcut catalog with browser-local persistence, physical-key capture, command and browser conflict checks, unassign and reset controls, search and filters, and versioned OpenPost or matching FreeCut preset import and export.
- Selected clips can clear all animation or one property with Shift+A or the timeline toolbar. The confirmation reports the exact key count, keeps locked tracks unchanged, and records the whole multi-clip edit as one undo step.
- Canvas move and resize gestures now snap to canvas edges, centers, quarter positions, and neighboring layer bounds with screen-stable hysteresis, localized live guides, rotation-aware bounds, and Alt bypass. The timeline magnet controls both timeline and canvas snapping.
- Interface sounds are now opt-in with persisted volume and Signature, Velvet, or Crisp themes. Editor cues stop during preview playback, stay out of exports, and give one result cue for selection, split, delete, effect, snap, linked-selection, skimming, workspace, and track-state actions.
- Preview diagnostics now report measured frame and renderer data, adaptive quality, proxy state, GPU fallbacks, and skipped preview frames. Optional overlays stay local to the browser, while copied reports omit project names, clip labels, media IDs, and file paths.
- ProRes footage now imports with real metadata and thumbnails, prepares a playable compatibility proxy with visible progress, remains viewable at Full preview quality, supports source-monitor audio, filmstrips, scene tools, freeze frames, and exports from the original full-quality source.
- AC-3 and E-AC-3 audio now decode through a lazy worker-safe codec in source and timeline preview, waveforms, silence analysis, transcription, processed media, and export. DTS and TrueHD imports now name the codec and require an explicit choice before importing the video with a silent audio track.
- Delete now leaves an intentional gap, while Ctrl or Command + Delete performs a sync-lock-aware ripple delete across linked tracks with one undo step.
- Effect stacks now support ordered move controls, default-aware reset, bypass and enable, and removal across compatible multi-clip selections with one undo step per action.
- The searchable effect picker now shows real shader-backed previews for every GPU effect plus CSS previews, with full-strength posters, hover sweeps, reduced-motion support, and lazy rendering inside the picker viewport.
- The effect picker now includes FreeCut's nine built-in effect stacks and user-saved full-stack presets, preserving parameters and bypass state across preview, drag, atomic multi-clip apply, update, and deletion.
- GPU effect parameters now support FreeCut-compatible numeric and color keyframes, per-parameter auto-key controls, perceptual color interpolation, shared preview and export output, and automatic cleanup when an effect is removed.
- GPU effect keyframe lanes now follow FreeCut's parameter metadata: temporal rate controls stay static while pixel-sort length remains animatable.
- The seven center-based GPU effects now have a direct one-point canvas editor with source-accurate crop, transform, flip, rotation, parent-motion, and corner-pin mapping, live preview, paired keyframe writes, keyboard control, locked-track guards, and clean cancellation.
- Live histogram, waveform, RGB Parade, and vectorscope views now use FreeCut's exact WebGPU compute and phosphor-rendering path with high-DPI output, channel modes, direct graded-canvas uploads, playback-aware sampling, device-loss recovery, and an aligned BT.709 CPU fallback.
- The clip inspector now includes all 20 FreeCut Entrance, Exit, and Emphasis motion presets with animated previews, exact generator timing and easing, duration, intensity, and multi-clip stagger controls, region-scoped Replace and collision-safe Add modes, coupled position support, transition-wide safety, and one-step undo.
- Float drift, sway, breath pulse, spin, and micro shake now stay live as compact procedural motion records with deterministic preview and export output, per-channel gains, multi-clip staggering, editable speed and intensity, reduced-motion thumbnails, and coalesced undo while tuning.
- Live motion can now be baked into adaptive editable keyframes across a whole selection with transition-safe atomic undo, while an explicit cleanup removes animation parked past trimmed clip bounds without changing the final visible pose.
- Projects now carry a searchable saved-animation library that preserves scalar and coupled motion, easing and spatial handles, same-type effect instances, and live behaviors, with playhead apply, optional retiming, Replace/Add semantics, compatibility checks, confirmed deletion, and atomic multi-clip undo.
- Text clips now support all 17 FreeCut In, Out, and Loop text-motion presets with character, word, line, and whole-clip units, deterministic ordering, live stagger, duration, and intensity controls, saved-animation reuse, and matching preview and export rendering.
- Visual properties now support cycle-safe direct links with frame offsets and a bounded expression editor with scalar or vector math, `prop()` references, live validation, link and reference pick whips, duplicate-group remapping, undo, and matching preview and export evaluation.
- Position, scale, and anchor animation now support coupled vector lanes or separate X/Y tracks, safe value-preserving conversion, exact per-frame baking for mismatched and spatial timing, percentage scale curves, and the same editable result across presets, preview, and export.
- Pen and mask paths now animate every point and Bezier handle through topology-locked scalar lanes, with selected or all-point keying, Shift multi-selection, focused or complete timeline rows, saved-animation reuse, and matching preview and export geometry.
- Text clips now include all 13 current FreeCut templates, reversible one-, two-, and three-span copy layouts, per-span typography, template scaling, content-fit backgrounds, real bundled fonts, wrapped mixed-style lines, and one raster layout shared by preview and export.
- The text inspector now edits full block typography, including horizontal and vertical alignment, padding, background, stroke, shadow, font metrics, and colors, while base property edits remain available when the playhead sits outside the selected clip.
- Caption clips now include the exact Netflix, YouTube, Bold Yellow, Outlined, and TikTok recipes with bundled fonts, canvas-relative placement, one-step undo, compact previews, and direct style controls.
- Subtitle cues now parse common SRT, VTT, and ASS formatting, hide markup during transcript edits, preserve cue alignment and Bold, Italic, and Underline flags through word edits, and render the same mixed-font raster in preview and export.
- Inline text now measures and paints each styled run with its own font metrics and breaks overlong words without losing span styling.
- Caption clips linked to the same source can now consolidate into one editable subtitle item with exact absolute cue timing, shared styling, linked groups, locked-track safety, and one-step undo.
- MKV, MKA, and WebM media now expose embedded UTF-8, WebVTT, ASS, and SSA subtitle tracks with streaming scan progress, cancellation, source-fingerprinted caching, default and forced track selection, and atomic trim- and speed-aware timeline insertion.
- Export preflight now checks the exact range, visible or audible content, source readiness, device codec support, subtitle compatibility, expected duration, and output size before rendering. It blocks unsafe jobs, explains fixes, and passes the checked frame range to the renderer.
- Render jobs can now be queued from frozen timeline, nested-sequence, range, and output settings. The project queue persists locally, runs one job at a time, supports pause, reorder, cancel, retry, and clear controls, and restores interrupted work in a paused state.
- Queued exports can now split the active range at timeline markers or into fixed 10, 30, or 60 second jobs. Segment batches share one frozen timeline snapshot, keep exact frame bounds and remainder frames, and can turn an output above the in-memory limit into safe smaller renders.
- The Exports dialog now lists project files saved in the local workspace, refreshes after queued renders finish, downloads the exact saved file, and confirms permanent deletion with clear loading, empty, missing-file, and retry states.
- Immediate and queued video or audio exports now show preparing, mixing, frame rendering, encoding, and file-finalization phases with percent, frame, and elapsed-time counters, plus direct cancellation.
- Full video exports now prefer a dedicated render worker, keep progress and cancellation live, and fall back to the main thread only for known browser or worker limits. Workers return bytes while the main thread saves each output once.
- Heavy timeline footage now prepares one background proxy at a time, switches preview visuals to the smaller local file without losing source audio, and keeps Full-quality preview and every export on the original source.
- Stalled proxy scrubs now show the nearest cached filmstrip frame after a short delay and replace it as soon as the exact decoded frame settles.
- Auto preview now lowers actual GPU and stacked-canvas resolution after sustained missed frame budgets, recovers in stable playback, and predecodes exact upcoming clip, transition-handle, and recursively nested composition boundary frames in a serialized worker so new visuals appear without a cold decoder pause. The planner honors nested source trims, speed, hidden tracks, and cycle guards while retaining only the bounded nearest targets. The quality menu shows the active render percentage while adapted.
- Untouched single-source exports now use a strict keyframe-aligned fast-copy path across MP4, MOV, WebM, and MKV. It preserves the original encoded video and audio packet payloads, skips encoder checks, works in queued and shortcut exports, reports the path before export, and falls back to the full renderer for any visual, audio, subtitle, transition, codec, size, or source mismatch.
- Speech cleanup now reviews filler words, phrases, signal silence, and transcript gaps before editing. A local CLAP audio model ranks transcript matches by confidence, leaves low-confidence words unchecked, reports model and scoring progress, falls back to explicit review when audio is unavailable, and unloads through shared model controls. Cleanup also supports presets, custom detection lists, exact cut totals, audition, selection, cancellation, caption retiming, and one locked-track-safe, sync-lock-aware ripple undo.
- Transcript editing can now stage words without changing the timeline, show exact struck-through words and duration, restore any selection, clear the review, and commit every staged source-time span as one caption-aware ripple edit and one undo step.
- Transcript search now finds exact phrases as they are typed, falls back to bounded typo-tolerant word matches only when exact search fails, highlights every result, and jumps between timed words from a compact keyboard-friendly control.
- Editor settings now persist undo depth, snapping, timeline detail, local transcription defaults, and an optional 5 to 30 minute safety save. OpenPost still saves completed edits after 800 ms, while the safety timer catches dirty work during long idle sessions without overlapping an active write. The Storage section prepares proxies, clears only rebuildable waveform and filmstrip data, regenerates thumbnails, removes session proxies, and manages local models without touching source media, edits, or exports.
- The project media panel now imports direct URLs, GIFs, and safe SVG files; searches, filters, sorts, and groups assets; and shows codec, size, storage, tag, and attribution details without leaving the editor.
- Projects now detect unavailable media on open, restore expired file access, relink moved sources with fresh metadata and previews, and recover orphaned timeline clips through safe automatic or manual replacements with locked-track checks and atomic undo.
- The project browser now shows cover images, duration, resolution, aspect ratio, and frame rate; searches, filters, and sorts in either direction; supports range and keyboard multi-selection with one bulk action; renames projects; and creates deep duplicates. Its Trash section restores projects, deletes one or all projects with shared-media checks, reports partial cleanup, and removes entries older than 30 days. Duplicates preserve media links and cover art while remapping timeline, caption, effect, keyframe, expression, transition, and saved-animation IDs.
- Project files now upgrade through an ordered, append-only schema registry. OpenPost writes a legacy project backup with media links, cover art, and external folder access before it persists the new document, and it leaves projects from newer editor versions untouched.
- Projects can now export and import checksummed `.openpost.json` snapshots. Imports migrate old projects, reject newer schemas, remap project IDs, match available media without copying it, keep missing sources recoverable, and roll back failed writes.
- Projects can now travel as `.openpost.zip` bundles with their source media, saved animations, and cover image. Export streams bytes to disk with live progress, cancellation, and no media recompression; import verifies every path, size, and SHA-256 hash before it remaps IDs, reuses safe local media, or commits the project, and cancellation removes partial files.
- Color grading now includes a direct Master, Red, Green, and Blue curves graph with arbitrary control points, large touch targets, precise keyboard edits, live preview, channel reset, and one-step undo across compatible selected clips. Preview and export share the same exact 256-sample GPU lookup texture.
- Background media work now stays visible in one compact project footer across panel changes. It combines real import, proxy, filmstrip, waveform, scene-analysis, transcription, voice-generation, and reverse-preview progress, expands into per-job stages and counters, and offers cancellation only when the worker can stop safely.
- Long timeline filmstrips now fill the visible clip with stable, viewport-sized tiles, decode visible source seconds before background samples, stop work when clips leave the viewport, and transfer display bitmaps before JPEG cache writes finish.
- Long and dense timelines now mount only a bounded viewport slice, collapse compact clips into interactive density buckets, preserve geometry-based marquee selection across unmounted clips, and add a project navigator with direct pan and edge zoom. Root caps, animation-frame-coalesced scroll work, keyboard control, coarse-pointer handles, and clean cancellation keep 30,000-clip projects responsive without widening a 320 px page.
- Timeline waveforms now render for audio-only clips as well as videos, stream visible peak chunks during long decodes, preserve FreeCut's 500-sample-per-second detail in a bounded cache, cancel safely, and replace old low-resolution persisted peaks. Incremental peak indexing and one path calculation per clip keep long-source redraws bounded. Real Chromium covers worker decoding and audio timeline rendering.
- Media-pool clips and nested sequences now drag to an exact timeline track and frame with snapping, edge auto-scroll, compatible-row and collision rejection, linked visual and audio ghosts, and one-step insertion. The same honest placement mode supports touch and keyboard input without widening a 320 px page.
- Track push/pull now shifts every clip at or after a chosen cut across all tracks with a live frame-coalesced preview, magnetic snapping, the tightest safe left clamp, keyboard and touch input, clean cancellation, transition repair, and one-step undo. Hidden clips stay in sync, while any affected locked track blocks the whole edit instead of moving locked content.
- Multi-selected visual clips now move, scale, rotate, align to every canvas edge or center, and distribute by equal visual gaps through one compact on-canvas control. Rotated custom anchors, transform parents, snapping, keyframes, locks, cancellation, keyboard input, touch targets, and one-step rollback-safe undo all share the same preview and saved transform truth.
- The timeline now records voiceover takes while playback runs, with microphone selection, live levels, narration processing, exact mute restoration, pause and resume, timing offset, seek locking, a live range overlay, project-switch cleanup, and one-step insertion on a named audio track.
- Screen, camera, and microphone recording now produces separate synchronized artifacts with measured start offsets, device selection, optional system audio, countdown, live size counters, and local-space preflight. Ordered OPFS scratch writes keep long captures off the heap, a bounded fallback stops cleanly before memory can grow without limit, partial files stay downloadable after insertion failure, and successful timeline insertion rolls back every imported artifact if any later step fails.
- Timeline tracks now form one-level groups with inherited visibility, lock, mute, and solo behavior across editing, preview, and export. Groups support collapse, rename, block-safe reorder, undoable creation, safe ungrouping, and a separate confirmed action for removing grouped tracks and clips.
- Selected visual clips now arrange into automatic grids, rows, columns, picture-in-picture, focus-and-sidebar, or fixed grids through a live preview with transition-chain cells, reorder controls, canvas spacing, saved presets, grouped-lock safety, active-sequence sizing, and one-step undo.
- Project video can now create first-class 2x Anime4K upscales for live action, animation, or 3D footage and 2x through 8x RIFE frame-interpolated copies. Both tools serialize GPU work, prefer WebGPU with a WASM fallback, stream MP4 output through local scratch storage, copy compatible audio without re-encoding, show stages, bytes, progress, ETA, and cancellation, and import the playable result back into the project media library.
- Save Frame and Freeze Frame now verify their rendered pixels, create small media-library thumbnails, persist complete workspace metadata, and roll back partial writes before exposing the generated still to the project.
- The Video Editor can now create 2 to 120 second instrumental tracks locally with ACE-Step 1.5 XL Turbo, using standard or high-precision browser models. For 2 to 9 second stingers it renders the model's 10-second minimum once, then trims the PCM WAV at an exact sample frame without re-encoding. It shows the full first-run size and origin quota before downloading, serializes the GPU with video enhancement jobs, reports byte and inference progress, cancels cleanly, manages cached OPFS model data, previews each WAV, and saves or inserts it at the playhead without duplicating media.
- ACE-Step storage checks now count only the assets used by the Turbo generation path. Standard and High first-use totals, progress, cache readiness, and quota preflight no longer include the unused semantic-code detokenizer.
- Clip properties now include playhead-aware anchor and transform values, horizontal and vertical flip, exact linked A/V speed retiming, visual and audio fades, and -60 dB to +12 dB gain. Preview and export share the same fade curves, linked edits stay atomic, and retimed keyframes keep their timing.
- Clip audio now preserves pitch across 0.1x to 10x speed changes, adds independent semitone and cent tuning, shaped fades, 15 EQ presets, and a complete six-band parametric EQ. Top-level and nested preview use a low-latency SoundTouch worklet and native Web Audio filters, while export applies the same phase-coherent stereo stretch and EQ without allowing the fast-copy path to skip audible edits.
- Long video and audio exports now keep decode, time-stretch, pitch, EQ, sample-rate conversion, automation, and mixdown in fixed five-second windows while preserving one continuous DSP state across every boundary. Final mux bytes stream to local scratch storage instead of growing one whole-file heap buffer, cancellation removes partial output, stale scratch expires automatically, video-only clips no longer create false audio failures, and decode errors stop the export instead of publishing missing sound.
- The timeline now opens a compact audio mixer with per-track and master faders, mute and solo, true stereo meters, peak hold, and clipping feedback. One shared Web Audio bus graph keeps preview routing exact, while root and nested master settings persist through undo, project saves, direct exports, queued exports, and smart-copy checks.
- Local model storage now tracks and unloads every resident transcription, search, caption, voice, music, interpolation, and upscaling runtime. Removing a model first releases its worker or sessions, concurrent clears share one operation, active work settles cleanly, and partial cache failures stay visible.
- The Edit workspace now uses compact Assets, Program, and Edit panes below desktop width, keeps the program monitor and inspector usable down to 320 px, and contains wide timeline controls inside their own scroller instead of widening the page.
- Editing workspace folders can now be added, switched, and removed from one compact project-browser control. The active folder stays clear, permission loss returns to the named reconnect flow, and switching refreshes the project list without a stale workspace view.
- Motion now supports FreeCut-parity additive MotionAnimationLayers: durable typed layers with add and multiply blending evaluated after base keyframes and before procedural modifiers, independent enable and disable, named independently removable layers, preset-as-layer application with merge semantics, multi-selection one-step undo, preview and export parity through the shared evaluator, saved-animation capture with cloned layers, and a focused accessible Motion workspace UI with 44 px phone targets, 320 px narrow-width proof, and i18n across 10 locales. Each preset can be added as a non-destructive layer without touching authored diamonds, baked later into keyframes, or removed without affecting base animation or live modifiers. Direct canvas moves, resizes, and rotations now remove active layer and procedural contributions before writing the editable base, so a gesture cannot double-count live motion.
- Video Editor now has a first-class persisted `ai-captions` caption source distinct from `transcript`, `subtitle-import`, and `embedded-subtitles`. Local scene analysis output (LFM vision model via the existing `sceneCaptionProvider` / `analyzeSceneContent` stack, no new model layer) creates an editable subtitle layer without replacing transcript captions. Captions derive placement and width from the actual project canvas (16:9, 1:1, 9:16) and share preview and burn/sidecar/embedded export through the common subtitle pipeline, with correction in the transcript panel, atomic undo, and repeat-run replacement of only its own previous `ai-captions` item. The timeline tools panel now exposes direct AI caption entry with progress, cancel, and error states through shared `mediaTasks` and shared UI primitives, with responsive 44px targets, 320/390 and dark-theme Chromium coverage, and serialised per-clip AI jobs that guard rapid repeats and shared scene-worker contention.
- FreeCut 4d62e80 J/K/L shuttle parity across program and source monitors with editable `SHUTTLE_FORWARD` (`l`), `SHUTTLE_REVERSE` (`j`), and `SHUTTLE_PAUSE` (`k`) commands, saved remaps, repeat suppression, editable-field guards, and localized labels in all ten editor locales.

### Fixed

- Made clean frontend test runs generate SvelteKit's ignored configuration before Vitest starts, so fresh Linux release candidates no longer fail during dependency optimization.
- Kept Android release builds reproducible by aligning the standalone app with the current Expo SDK 57 patch set and resolving one shared linking module across all native packages.
- Updated ZIP extraction used by local AI model tooling to the patched release that rejects crafted archives with abusive memory sizes.
- Edit comparison frame mapping is covered by pure tests for gaps, speed, reverse, sourceFps, linked companions, images/compositions, and timecodes, plus Chromium pointer tests that drive real timeline drags for rolling, ripple, slip, and slide, verify baseline-vs-dynamic distinction, audio-linked visual resolution, cancellation cleanup, single undo entries, absence of URL leaks, and 320 px layout.
- Composition fps header no longer hardcodes 30 due to missing parentheses.
- Keyboard Delete/Arrow nudge now works from the focusable, correctly named timeline region (`role="region"` with `aria-label`) as well as the window, with proper focus and a single undo entry.
- Motion gestures now share one pointer session with exact ownership, frame-coalesced previews, outside-release commits, and Escape, capture-loss, supersession, and destroy cancellation. Media drops use real pool metadata and exact lanes; work-area trims preserve source bounds; published controls, property links, all compositor blend modes, and program-monitor ghost scrubbing use their canonical runtime paths. Variable-height sidebar virtualization keeps large compositions bounded while preserving expanded rows, and source-aware timing edits, inherited locks, and atomic undo now cover every inline edit.
- Text motion band math now matches `references/freecut/src/shared/timeline/text-motion-timeline.ts` exactly, with pure tests for In/Out/Loop placement, half-clip clamping, and max offset.
- Filler, silence, and transcript range removal now repair generated captions once from their source timing instead of first splitting the caption item through the normal clip-split hook. Linked video and audio still ripple together, later caption words keep their timing, and one undo restores the full edit.
- Quick Cut now uses direct English labels for its empty state, in/out marks, preview, and export actions. Imported projects also stay within 320 px by shrinking grid tracks, truncating long source names, and stacking per-segment export controls on phones.
- Every built-in transition now reaches exact outgoing and incoming endpoint pixels in its Canvas2D path. Spiral and X wipes no longer cut a one-pixel seam at zero progress, shape and iris apertures cannot leave edge fragments at completion, sparkle glow ends cleanly, and the Chromatic, Liquid Distort, Glitch, and Pixelate fallbacks retain their direction and visual character instead of collapsing to a plain crossfade or hard cut.
- Render queues now save live phase and frame progress through bounded, ordered workspace writes, preserve the latest progress document after a crash, and flush the correct project before a workspace switch or editor close.
- Video Editor workspace tabs, mobile pane controls, canvas tools, timeline markers, trim edges, transition edges, audio gain lines, and track resize handles now keep 44 px interaction targets on phones and coarse pointers without enlarging desktop editing chrome. The compact phone header keeps recording and settings clear of every workspace tab.
- The Export dialog now traps keyboard focus, returns focus to its Render control, closes with Escape or an outside click while idle, and blocks accidental dismissal during an active render.
- Video Editor loading, generation, recording, recovery, waveform, and progress indicators now stop continuous spin and pulse animation when the browser requests reduced motion.
- Streaming video output now settles close, cancellation, write failure, and cleanup through one terminal operation, so an abort cannot race a second file close, expose a partial file, or leave callers waiting forever.
- Creating a Video Editor project now opens it only after route navigation settles instead of leaving the new project on the workspace list.
- Filler confidence now decodes only each candidate's short source-time window instead of retaining the full clip.
- Filler-word cleanup now treats only explicit hesitation sounds such as "um" and "uh" as audio evidence. The broad CLAP "filler word" label no longer marks ordinary clean speech as high-confidence filler.
- Stock-media filters now open without a delayed outro that could keep reactive provider state alive after the browser closed.
- Recently used Video Editor workspaces now keep a strict newest-first order even when two folders are picked within the same millisecond, and switching to a known workspace moves it back to the front.
- Large project bundles now check cancellation at fixed 256 KiB hash boundaries, settle storage write failures as soon as they occur, and clean up partial imports without a late unhandled rejection.
- Preview audio gain updates now tolerate media elements leaving the page during proxy changes, and the workspace picker exposes its interactive popover as a labeled dialog.
- Lottie source-monitor playback now reacts to frame changes without a dead reactive expression that failed editor lint.
- Moving a Video Editor project to trash keeps its project folder and media recoverable until restore, permanent deletion, Empty Trash, or the 30-day cleanup.
- Video Editor effect-drop targets now use the editor selection color and only offer drag guidance when a clip can accept it.
- GPU effects now compile all blend modes in WebGL2 and keep source textures bound when creating LUTs or glyph atlases.
- 3D LUT effect now declares `highp sampler3D` precision and the shared WebGL2 effect pipeline declares `sampler2D`/`sampler3D` precision, so LUT preview and export render instead of failing with `sampler3D: No precision specified`.
- Image effects now wait for decoded pixels before replacing the source preview.
- Burned subtitles now keep their timeline track stacking order during export.
- Video Editor playback now advances the shared timeline playhead so timecode, subtitles, keyframes, nested sequences, and frame-aware effects stay on the clock frame.
- Video Editor migration keeps newer schema versions intact and repairs nested sequence durations that would otherwise clip their own content.
- Render planning now uses a store-free keyframe evaluator, so worker and server tests can calculate animated volume without loading Svelte editor state.
- Splitting a reversed clip now preserves descending source continuity across both resulting pieces.
- Splitting a clip that owns transcript or AI captions now slices both caption types alongside their source, keeping cues aligned with one-step undo.
- Newly added and removed clips now update visible timeline rows immediately instead of leaving a stale derived track index until another render.
- The clip Speed field now has an explicit accessible label, and the 320 px transport keeps primary playback, voiceover, timecode, and fullscreen controls visible without page overflow.
- Shared ONNX model downloads now retry two transient network or server failures while permanent client errors still fail at once, so RIFE, transcription, and local voice setup recover from a dropped request without hiding a bad model URL.
- Verified cleanup and unmount paths clear shuttle timers, animation frames, and Clock listeners, and that rapid direction changes and repeated presses do not create duplicate rAF loops or stacked renders.
- Grow no longer crashes when a follow finishes during a recommendation refresh.
- The mobile app now restores its workspace before loading data, keeps caches separate by workspace, and reports load failures instead of false empty states.
- Draft lists no longer crash on Android when formatting relative dates.
- The mobile workspace menu now opens as a safe-area-aware bottom sheet, and the calendar keeps its full-width grid.

### Changed

- App releases now publish an unpublished n8n package version only after the exact backend revision is live, then verify registry integrity, provenance, the n8n community-package scan, and a clean n8n install before making the GitHub release public.
- Extended `Clock` to support signed transport rates with FreeCut-accurate ceil/floor framing, precise `[start, end)` range boundaries, forward and reverse looping, pause-and-restore range semantics, one animation-frame loop across wraps, and a hard stop at timeline zero. Successive J/L presses advance `1x`/`2x`/`4x` and direction changes reset to `1x`; negative `playbackRate` never reaches `HTMLMediaElement.playbackRate`.
- Program preview now shows real reverse frame progression via the Clock frame queue and schedules short decoded reverse-audio grains through the existing track, clip, fade, and master gain paths. Media elements stay paused and are driven by drift-checked seeks; the stacked compositor and prewarm paths remain unchanged.
- Source Monitor now owns hover and focus routing, uses native positive `playbackRate` where browser audio stays safe, and falls back to exact frame-by-frame `requestAnimationFrame` seeking plus reverse-audio grains for reverse shuttle with correct `in`/`out` clamping. `K` pauses only the active monitor and leaves the other transport untouched.
- Added a compact localized shuttle indicator (`J`/`L` with direction arrow and speed) for transient shuttle mode, including the first `1x` press, with subtle styling at `1x` and highlighted styling at `2x`/`4x`. Normal play and every explicit pause reset the transport to `1x` normal mode.
- Mobile pairing now identifies the app and platform, and the approval page uses the requesting app name with device-neutral copy.
- The mobile launcher icon now gives the OpenPost mark more space.
- Grow can now focus on people who already follow you, require a minimum number of mutual connections, and sort by best match, follow-back potential, or most mutuals.
- Connected account settings now open in a compact side drawer with a fixed action bar and a collapsed developer shortcut instead of a tall modal.

### Quick Cut — multi-source, bounded streaming, and export semantics

- Quick Cut now uses stable multi-source IDs with `File`/`FileSystemFileHandle` resolution (`probeSourceFile` via `displayWidth`/`displayHeight`/`codec`/`sampleRate`/`channels`/`rotation`/`fps` and `EncodedPacketSink` keyframes) and `QuickCutSegment.sourceId`. The route opens multiple files in one picker, shows a source selector with missing-file warning, and adds segments from any source. Project JSON persists `sources` metadata and reconnects via `handles-db` with fingerprint verification before binding.
- Preview and segment editing switch to the segment's source. Timeline, timecode, and duration use the active source's metadata. Loop modes handle source switches at segment boundaries.
- Merge preflight compares real `videoCodec`/`audioCodec`/`width`/`height`/`sampleRate`/`channels`/`rotation`/`container` support via `getSupportedVideoCodecs` and FPS/timebase, estimates output bytes, and checks `navigator.storage.estimate` with a fixed reserve and explicit unknown/pending state (one storage contract). Incompatible merges require a unified transcode with a visible reason.
- Streaming is bounded: every scalable path writes to an OPFS `StreamTarget` scratch file. Export helpers return a plain `{scratchPath, fileName, scratchFile, wasLossless, reason, estimatedBytes}` token (serializable, no closure) and a production `discardScratchFile` helper (tested via `structuredClone`). Only the main thread copies chunkwise (4 MiB) via `openBlobWriter` (static imports, reader cancel/release in `finally`, partial final rollback). No `BufferTarget` or `arrayBuffer` for large outputs; temp files for merged transcode are also streaming and cleaned on success/cancel/init/encode/mux failure.
- Export semantics: no dummy `import('mediabunny')`, no speculative comments; `Conversion.isValid===false` throws `UnsupportedStreamCopyError` without retry, `AbortError`/mux failures are not retried, fallback only from explicit preflight before `output.start()`; sequence numbers monotonic per track; exact merged retains ordered segments without gaps; nearest-keyframe requires explicit before/after choice (default before with delta shown) and never includes outside content without UI warning; audio respects exact kept boundary and encoder delay; every early throw disposes `Input` and discards scratch; decoder configs handled per source or forced to one consistent encode.
- Preflight is per segment for individual exports; one non-keyframe exact segment does not force other independent segments to transcode. Merged export chooses one unified path.
- UI is exercised for multi-file picker, source switching, segment preview/loop across A/B/A, reconnect, project import/export, sequential individual and merged exports, cancellation, send-to-OpenPost, keyboard I/O/frame-step, 44 px targets and 320/390/desktop no-overflow, light/dark, with console clean.
- Local editing assistant now runs fully on device behind a WebGPU gate with a cancellable Gemma worker, streamed status, bounded history, grounded clip refs, typed and runtime-validated tool registry, one corrective retry for invalid model JSON, one bounded transcript lookup hop, explicit plan review before any mutation with destructive and review labels, sequential step results that stop on first failure, each timeline edit undoable through existing public actions, model runtime registration and unload, model cache visibility and quota-aware first-load preflight that blocks when insufficient, and no fake persistence. Tools cover find clips, search transcript, select, seek, add title, split, ripple delete, set speed, set volume, trim, add transition, open silence review and open filler review with scoped targets. The left rail adds an Assistant versus Generate switcher above voice and music with short direct copy, keyboard tabs, visible focus, 44px touch targets, 320px and 390px fit and dark theme support. Wired through the video editor route with project-scoped state and autosave. Includes pure tests for invalid JSON correction, stale refs, confirmation before mutation, cancellation, sequential results and scoped handoff, and browser tests for plan review, mobile overflow and keyboard behavior.
- Video Editor browser storage for presets, diagnostics, voiceover preferences, local AI models, processing scratch files, exports, and recorder recovery now has an exact privacy-inventory entry with its purpose and retention. Non-cache local AI backends no longer carry fake Cache Storage names.
- Marketing type checks now follow only the shared frontend modules the site imports instead of treating the full Video Editor source and test tree as marketing code.
- The public homepage now identifies solo founders as its audience in the server-rendered hero before JavaScript runs.
- Public marketing and connector-guide pages now state their intended audience before hydration, and the reviewed no-JavaScript evidence matches the visible production copy.
- Source monitoring, timeline marker editing, and composition authoring now use the shared input, slider, checkbox, and select controls while keeping frame-accurate keyboard edits, grouped blend modes, compact editor sizing, and narrow-screen fit.
- All 21 WebGPU transitions now compile and render through a real Chromium GPU adapter in browser tests, with read-back pixel proof for outgoing, midpoint, incoming, and advertised direction behavior. Sparkles, Chromatic, Liquid Distort, and Light Leak Burn now preserve exact endpoint frames.
- Motion, shape, Lottie, color, effect, expression, and published-control panels now use shared editor controls. Repeated keyboard slider input previews every step but commits one undo entry when the key gesture ends.
- Quick Cut, recording, transcription, local AI, scene, project, keyframe, shortcut, and timeline tools now use the same accessible form controls as the rest of OpenPost. Select menus keep their labels and disabled states, checked recording sources retain their visible selection, and the editor has no remaining native form-control exceptions.

### Tests

- Added deterministic Clock tests for negative-rate ceil semantics, range start/end boundaries, single-loop scheduling, zero clamping, successive J/L speeds and direction changes, and throttled `timeupdate`; exact reverse-audio sample, rate, envelope, cleanup, and boundary tests; shortcut and ownership tests; and Chromium coverage for the localized shuttle indicator and its 320px fit.

## [4.1.0] - 2026-08-23

### Added

- Add public About, Contact, and Developers pages, linked product and operator structured data, an Atom changelog feed, direct agent interface guidance, and explicit search and model-training permission for public marketing content.

### Changed

- Add server, support, terms, license, and usage metadata to the generated OpenAPI contract.

## [4.0.1] - 2026-08-23

### Fixed

- PostgreSQL upgrades now remove the retired Video Editor tables in foreign-key order instead of failing during startup.

## [4.0.0] - 2026-08-22

### Changed

- Rate stretch now scales keyframe timing and ripples linked downstream clips on each synchronized track.
- Crossfades now span both sides of the cut and render both clips in preview and export using validated hidden source handles.
- Made the standalone Expo app the only Android app. GitHub releases now publish its signed `openpost-app-android.apk`; the old web wrapper and its server chooser are gone.
- Reorganized Settings into clear Personal, Workspace, Organization, and Instance groups with compact desktop tabs and one mobile selector.
- Rewrote settings labels and help text so controls describe their scope and effect consistently.
- Kept save actions in the page flow instead of moving them over page content.
- Documented optional account features as per connected account in Accounts, Analytics, Engagement and Inbox, and provider docs. Direct messages, Comments and replies, Analytics, and Grow start off for new accounts. Users choose them after connection or in Account details. Disabling a feature stops future provider reads and writes without deleting history or revoking provider authorization. Provider support, required scopes, and plan access remain distinct. Grow never follows automatically.
- Updated the platform overview to clarify that Grow is available only for Bluesky and Mastodon, Direct messages for X, Bluesky, Facebook Pages, Instagram Professional accounts, and Mastodon, Engagement comments and replies for X, Mastodon, Bluesky, LinkedIn, Threads, Facebook Pages, Instagram, and YouTube, and Analytics for X, Mastodon, Bluesky, LinkedIn, Threads, Facebook, Instagram, TikTok, and YouTube. Discord webhooks support none of these optional features.
- Clarified per-provider support notes for Bluesky, Mastodon, X, Facebook, Instagram, LinkedIn, Threads, YouTube, TikTok, and Discord so provider docs list only implemented optional features and their required scopes, and note that each feature starts off and is controlled per account.
- Added upgrade notes to Accounts and Upgrades explaining that existing accounts keep current behavior: previous Inbox opt-ins become Direct messages choices, current Analytics and Engagement behavior remains enabled, Grow is enabled only where stored Grow sync state exists, and other accounts receive explicit off choices so routine reauthorization does not retrigger the setup prompt.

### Fixed

- Directly trimming a transitioned clip edge now previews the break, removes the transition with a toast, and restores it with the same undo step.
- Timeline selections no longer retain clips removed by an edit or undo state change.
- Ripple trims now preview and apply the same inserted or removed time across unlocked sync-locked tracks while preserving split media source ranges.
- Video Editor drag, undo, save, and export flows now snapshot reactive timeline state without browser cloning failures.
- Improved the Android app's large-text layout, screen-reader labels, workspace selection, draft menu, attachment retries, destination removal errors, post rescheduling, and delete failure handling.
- Load only the active settings page so hidden pages no longer fetch data or update in the background.
- Keep Settings usable without horizontal overflow at narrow mobile widths.
- Treat the absence of a pending Organization ownership transfer as a normal empty state instead of a browser error.
- Keep provider retry and reconnect actions visible instead of grouping them with providers that need administrator setup.

### Removed

- The entire cloud-synced OpenPost Video Editor: frontend editor (~23k lines), `/video-editor/*` sync API, `videoproject` package, `VideoProject*`/`VideoReturnToken` models, bundled editor model packs and audio assets, and the `@openpost/video-project` package. Migration 107 drops `video_projects`, `video_project_assets`, `video_project_revisions`, `video_return_tokens`, and `media_attachments.video_project_id`.
- Composer return-token handoff. "Edit video" now links to `/video-editor` via plain URL parameters.
- Removed the unused settings search, duplicate media-retention information, and the duplicate Organization deletion control from Workspace settings.

### Added

- Video Editor effects can now be dragged onto one visual clip or a compatible multi-selection, with live drop previews and one undo step.
- The Video Editor timeline now supports drag-marquee selection across tracks, with additive selection modifiers and a visible selection box.
- OpenPost Video Editor now supports ripple trim, rate stretch from either edge, linked-selection controls and shortcuts, multi-clip link and unlink actions, group moves and deletes, visible transition spans, and explicit transition removal.
- Video Editor move, trim, slip, and slide tools now keep synchronized audio and video companions aligned across every affected track.
- Timeline edits now preserve valid transition handles and keyframes instead of leaving broken cuts or moving keys into blend-owned frames.
- **OpenPost Video Editor** (`/video-editor`, Chromium-only): workspace folder on your disk is the source of truth (projects, media, caches, exports as plain files). The editor includes a layered multi-track preview, undo/redo, text and subtitle editing, broad clip keyframes with cubic and spring easing, a WebGL2 effects and color stack, cached waveforms and filmstrips, proxies, scene and silence tools, and transcript word editing. Rendered export supports MP4, MOV, WebM, MKV, MP3, AAC, and WAV with codec, size, quality, range, subtitle, progress, and cancel controls. Send to OpenPost uploads the finished export to the media library.
- Preview controls now match FreeCut's device-only monitor gain and mute, fit and fixed zoom presets, native fullscreen, audio-only playback, and full-resolution frame capture. Captured frames download and also join the project's media pool.
- Timeline editing now exposes ordered video and audio track creation, safe track removal, sticky lock/visibility/mute/solo/sync-lock controls, adaptive snapping, trim-start and trim-end handles, rolling cuts, source slip, neighbor-aware slide, and source-bound rate stretch. Pointer work is frame-accurate, cancelable, and grouped into one undo step; the same tools support one-frame and ten-frame keyboard edits.
- **Quick Cut** (`/quick-cut`): fast lossless trimming - mark I/O segments, save each without re-encoding via stream-copy. Inspired by LosslessCut's segment flow (behavioral reference only).
- **Recorder** (`/record`): screen, camera, microphone, and screen+camera PiP-composited capture saved locally.
- Stock-media client re-homed from the deleted editor to `$lib/stock-media`.
- Added Grow usage guide at `/usage/grow` describing discovery and follow as an optional feature per connected Bluesky and Mastodon account. It starts off, uses an explicit per-account choice, never follows automatically, and shows how enabling queues discovery while disabling stops future provider calls without deleting history or revoking provider authorization.

## [3.14.0] - 2026-08-20

### Added

- Added `changes/*.md` fragment workflow that merges per-issue changelog entries into `CHANGELOG.md` under `[Unreleased]` before each release, grouped by heading; fragments are deleted after merge so the manual changelog stays conflict-free across parallel tickets.
- Added `devenv` `doctor` script that proxies to `bun run doctor` for a single local health gate.

### Changed

- Made the product clear at a glance in README and marketing with refreshed hero, product screenshots, and copy that shows the Publication and Rendition workspace without hiding provider truth.
- Documented the single backend runtime location for `OPENPOST_PADDLE_*` (`backend/.env` for devenv, container environment for Docker) and clarified that bare `PADDLE_*` is never read; Cloud mode now warns at startup with the exact ignored names without printing values.
- Refreshed product screenshots as trustworthy, exact renders of the current app and documented the fragment workflow with granular check guidance (`check:frontend:types`, `check:contracts`, `test:file`, `test:backend:pkg`) and an `.rgignore` to keep searches fast.
- Staged provider, security, and scheduling flows with progressive disclosure: available providers stay primary while setup-required providers move behind a collapsed section, failed provider errors stay dominant with a retry beside the message, authenticator setup is staged one primary action at a time, quick schedule paths are primary while calendar and randomization are behind disclosure, and Workspace Preferences and Security panels collapse media lifecycle, danger zone, and identity sections.

### Fixed

- Instance admin plan overrides now work end to end. Assigning an override previously failed with a 500 because the generated subscription row carried an empty `workspace_id` that violated the Postgres foreign key; the model now stores a NULL workspace, and the override grants plan entitlements exactly like a paid Paddle subscription across billing status, entitlement checks, setup state, and public profiles.
- Removing an override from the plan dialog previously returned 422 because the empty `plan_id` was rejected by request validation; empty `plan_id` now reaches the removal path as documented.
- Resolved configured Mastodon adapter by canonical `instance_url` before dynamic registration so OAuth callbacks find the correct provider key.
- Loaded `SSL_CERT_FILE` into the Go root pool on macOS so local E2E Mastodon CA is trusted without `InsecureSkipVerify`.
- Ignored aborted fetch errors after component teardown and pagehide so stale composer requests do not pollute console telemetry.
- Rendered self-hosted registration and onboarding copy and skipped the hosted purchase-choice gate when `purchase_choice_required` is false; preserved signup, verify, and redirect context in purchase-choice Change links and showed a locked checkout state when a purchase choice is bound.
- Handled first-load Vite dev race for generated SvelteKit nodes with graceful chunk-reload (`vite:preloadError` plus `error` and `unhandledrejection`) guarded by a sessionStorage retry budget and proactive service-worker `controllerchange` handling, and cleared the budget after a successful load.
- Fixed Bun SQLite tag warning by using `column:type` and `column:notnull` so type and not-null are not parsed as standalone options.
- Made register and verify-email config loading resilient with `Promise.allSettled` and `try/finally`, always clearing loading state and showing a Retry action while preserving form values; corrected verification copy to inbox, code, address, and retry guidance.
- Deduplicated desktop setup guides so the home guide is visible on desktop and hidden on mobile while the composer guide does the opposite, and mapped raw backend OAuth errors for Mastodon `instance_url` and X callback allowlists to user-facing connection messages.
- Reconciled server-assigned Segment and Rendition IDs after draft creation so subsequent edits do not hit the unique position constraint, and closed the account menu before Settings navigation so it does not cover the destination page.
- Kept the writing surface focused by removing the inline schedule helper from the text post composer.

## [3.13.0] - 2026-08-17

### Added

- Instance administrators can assign or remove plan overrides for users without requiring Paddle checkout, through a new admin endpoint and plan selection dialog.

### Fixed

- Extended button and card touch targets with an invisible bottom area to improve mobile tap usability.
- Removed unnecessary wrapper padding around the Workspace setup guide in the composer.
- Fixed whitespace rendering in feedback dialog radio items.

## [3.12.0] - 2026-08-16

### Changed

- Retired the Post authoring model end to end. Post HTTP routes, MCP post and draft tools, the legacy `publish_post` Job kind, and the `posts` service are removed; the publisher, composer, scheduler, calendar, Engagement, Messaging, and notification paths operate only on Publication and Rendition identifiers. Historical migration files still upgrade older databases, and immutable `legacy_post` / `legacy_post_variant` aliases resolve old links to canonical Publications. The Post compatibility tables (`posts`, `post_destinations`, `post_media`, `post_variants`, `thread_drafts`, `post_media_deliveries`) are dropped after the legacy backfill completes and no Post rows or pending `publish_post` Jobs remain.

- Added repository-owned Oxlint checks that reject unsafe type widening, unverified runtime boundaries, reflective access, module mocking, and other patterns that weaken type and dependency contracts.
- Split engagement and messaging refresh, persistence, provider seams, recurring Jobs, and retries into independent capability outcomes, and removed the transitional communications runtime.
- Contracted REST, MCP, CLI, browser, and direct application Workspace authorization onto one read, edit, or administer decision, removed middleware-owned and membership-only policy helpers, and kept durable Jobs explicitly scoped without user impersonation.
- Extracted Messaging into an independent application module with internal Workspace authorization, capability-specific provider access, stored conversation reads and mutations, durable sends, typed outcomes, provider-write fencing, and its own recurring collection chain over transitional sync-state storage.
- Extracted Engagement into a transport-independent application module with internal Workspace authorization, a capability-specific provider port, stored read and archive state, typed outcomes, provider-write fencing, and its own recurring Job chain and health state.
- Completed Publication-only composer recovery: media queues now belong to the Composer session module, editor returns are bound once to the original Workspace, Publication, and revision, Workspace changes preserve save, discard, or stay, and old Post links redirect to canonical Publication URLs without mounting a Post-backed composer.
- Publishing, Workspace invitation, and Organization ownership producers now emit typed notification outcomes. Workspace team owns invitation delivery generations and lifecycle updates, while notifications retain only redacted, deduplicated provider delivery evidence.
- Removed the raw notification producer API, sealed topic and delivery policy behind typed outcomes, and split notification email delivery from password reset, verification, and identity email capabilities across SMTP, Resend, and Cloudflare adapters.
- The text-and-thread composer now uses one Publication-backed browser session for new and existing drafts. The session owns serialized revision saves, conflicts, validation, scheduling, immediate publishing, retries, cancellation, deletion, and success reset through the typed Publication client.
- Notification producers can now record sealed domain outcomes whose topic, delivery, Mute, deduplication, action, and presentation policy comes from one backend catalogue. Notification settings use the catalogue's generated API projection while keeping exhaustive English and Portuguese labels, descriptions, and icons in the frontend.
- Moved media usage and lifecycle protection, account and Workspace deletion, background Job scoping, and activity navigation onto canonical Publication, Segment, and Rendition ownership instead of legacy Post authoring state.
- Deprecated retained Post HTTP compatibility routes, recorded their Publication replacements and sunset evidence in the compatibility registry, added OpenAPI migration guidance, and documented the minimum 90-day and two-later-stable-release removal gate.
- Added canonical Publication aliases and terminal legacy delivery evidence to the historical Post migration so published and failed compatibility rows resolve safely without provider calls.
- Moved planner calendar loading and CLI post/thread workflows onto canonical Publication list, creation, update, schedule, and deletion contracts, with Publication calendar filters available to MCP.
- Completed the canonical Publication delivery path with application-owned get, list, history, delete, cancellation, validation, scheduling, publishing, and retry operations; stable transport-neutral error categories; a canonical cancellation contract for REST and MCP; and persisted effective random-delay ranges whose exact Job times are covered by Publication authorization.
- Unified Workspace access behind one application decision for read, edit, and administer actions across request middleware and transactional callers. The decision now combines credential Workspace binding, Organization identity policy, active Workspace membership, and role level while keeping safe denial separate from operational failure.
- Proved the complete UX program through one combined browser and integration matrix covering the first-use journey, daily work, collaboration and safety, local recovery, responsive presentations, themes, locales, keyboard and announced state, automated serious and critical accessibility checks, clean console output, and synchronized Self-hosted claims. Reconciled the audit-remediation backlog to remove the completed UX work and retain external status infrastructure as a separate deferred boundary.
- Split Cloudflare edge changes into a read-only preparation and a separate apply that requires the reviewed forward-plan and prepared-operation digests, so operators can inspect the live snapshot and exact rollback before any production write.
- Grouped the former marketing and documentation redirect rules into one Cloudflare zone, so each phase is inspected, applied, and rolled back once without one host overwriting the other.
- Kept the exact Markdown `Accept` gate within the function set Cloudflare permits in every deployed edge phase, so the reviewed plan can be applied without weakening rejection of mixed, weighted, wildcard, parameterized, repeated, or internally spaced values.
- Added a bounded four-hour Cloudflare edge TTL to the exact `Accept` cache variants so repeated HTML and Markdown requests produce real cache hits while remaining separated in both request orders.
- Published a dedicated Self-hosted product path with an explicit no-software-fee boundary outside Hosted service plans, complete operator responsibilities, current deployment and source links, responsive no-JavaScript HTML, and an agent-readable Markdown representation.
- Completed local application-state recovery with distinct offline, forbidden, not-found, rejected-request, and server-error guidance; in-place connection recovery; focused and announced error states; and destructive confirmations that retain only unfinished targets and remain open when an operation does not complete. Media and provider-configuration deletion are idempotent so a retry can safely reconcile a response lost after commit.
- Proved the collaboration-and-safety cohort across truthful invitation recovery, atomic Workspace and Organization deletion, accepted ownership transfer, permission-safe audit exports, and responsive, localized Daily email and temporary Mute controls.
- Shared one local Turbo task cache across OpenPost worktrees with a 2 GiB total cap, removed immutable editor models and audio from frontend cache archives and build-tool copy inputs, validated their declared inventory before linking them across generated web, Go embed, and Android trees, and omitted them from CI checkouts that do not build the application. CI keeps exact-run frontend caches ephemeral so source-map uploads still execute.
- Organization Owners can now select and permanently delete any owned Organization without Workspace access after a complete preview, exact-name confirmation, and recent authentication; unconfirmed Paddle subscriptions, outstanding checkouts, pending ownership transfer, provider-scheduled work, other provider work, and cleanup remain explicit blockers, canceled checkouts cannot resume and retain an opaque boundary that terminates late Paddle subscriptions, failure is atomic, affected access, credentials, current and evidenced historical invitation email Jobs, ownership-expiry or notification Jobs end on success, and only content-free lifecycle and required billing evidence remains.
- Updated `golang.org/x/image` to 0.45.0 to fix excessive memory allocation while validating VP8L images.
- Added temporary account-wide and Workspace notification Mutes on both Notifications and Settings, with visible absolute end times and an idempotent end-now action. Mutes pause optional Immediate and Daily email without changing saved preferences, conservatively suppress pre-upgrade queued optional mail whose Workspace scope is unknown, resolve the Workspace scope first when scopes overlap, expire automatically, keep in-app notifications immediate, and never suppress Transactional security, access, invitation, or critical billing email. Workspace-bound credentials receive only their Workspace Mutes when they reconcile state. Database upgrades apply migration 100 automatically.
- Organization Owners can now select an Organization without Workspace access, see its current Owner, and nominate an active member after recent authentication and exact confirmation; a nominee can resolve the standalone action without Workspace access. Every ownership read and action enforces the Organization identity and SSO assurance decision without requiring Workspace access, and the transport-independent initiation service requires an unscoped browser credential and consumes one recent-authentication grant. The durable, expiring Transactional action uses semantic English and Portuguese notification content, clears and suppresses actions whenever transfer state cannot be loaded or its URL changes, preserves the current Owner through decline, expiry, or revocation, records every reached initiation failure in domain-owned audit evidence, exposes ownership transfers in the Organization audit filter, and atomically moves creator and subscription authority plus the Owner role to the accepting nominee while demoting the prior Owner to Administrator. Database upgrades apply migration 097 automatically; no operator action is required.
- Optional notification email topics now support Off, Immediate, or Daily delivery with a saved local time and IANA timezone. Daily items are durably batched and deduplicated per user and window, use bounded Job retries and one idempotency key, and advance only after a confirmed send; Transactional security, access, invitation, and critical billing email remains immediate.
- Fixed Cloudflare edge cache variance so parameterized and weighted Markdown requests cannot reuse the exact Markdown representation, and kept HTML fallbacks from being mislabeled when a Markdown artifact is unavailable.
- Permanent Workspace deletion now shows exact removal, retention, recovery, and lifecycle-blocker facts; requires the Organization Owner, the canonical Workspace name, and recent authentication; rechecks blockers atomically; preserves dialog and data state on failure; and retains Organization-scoped audit evidence after success.
- Added a read-only deployment proof for the public Markdown surfaces that binds the clean reviewed Git revision to both Cloudflare Pages builds by full commit hash, exact local and live artifacts, discovery and native-interface behavior, and a separate 24-hour AI crawl observation. The documentation full corpus now links only to explicit generated Markdown or intentional native machine assets.
- Instance administrators can now page, filter, and export the same permission-safe audit vocabulary across every Organization, while Organization Owner boundaries remain unchanged and ordinary users, Workspace roles, scoped tokens, and other non-browser credentials cannot request instance-wide evidence.
- Workspace invitations now distinguish provider-accepted Sent email from webhook-confirmed Delivered email, retain redacted and idempotent callback evidence, ignore stale or terminal-generation callbacks, show accepted and revoked records to administrators, return one safe acceptance error, and protect resends with a one-minute atomic cooldown plus the existing five-per-hour limit. Database upgrades apply migration 096 automatically; operators may configure `OPENPOST_EMAIL_DELIVERY_WEBHOOK_SECRET` when their mail provider supports delivery callbacks.
- Added a deterministic Cloudflare plan for both public hosts. It uses the route catalogues to redirect known paths and select Markdown only for exact requests, checks Free-plan limits before changes, inspects conflicts without writing, records apply evidence, and generates a reviewable rollback.
- Workspace invitations now queue one branded, expiring Transactional email for registered and unregistered recipients, bypass optional notification preferences, keep secrets out of ordinary notification and audit records, and preserve a truthful copy-link fallback when delivery is unavailable or fails. Database upgrades apply migration 094 automatically to add delivery state to existing invitations; no operator action is required.
- Organization Owners can now page, filter, and export one permission-safe audit projection over identity, Workspace access, Organization-scoped impersonation, billing checkout, MCP, Publication lifecycle and authorization, and provider-write evidence without gaining Workspace content access or exposing emails, content, secrets, tokens, invitation links, credentials, or raw provider responses. Owners who are not Workspace members can use the audit UI, and Android exports use authenticated requests.
- Proved the complete daily-workflow cohort across paged Engagement and Messages history, request races and retries, all eight exact Rendition outcomes, and responsive, localized Accounts and Paddle billing journeys.
- Marketing and documentation builds now prove one complete public delivery contract across every eligible HTML and Markdown route, including prerendered meaning, discovery, safety, deterministic output, cache planning, size limits, and explicit artifact content types.
- Composer destination controls now retain a usable mobile scroll area when first-use guidance is present.
- Split the billing page into Paddle-backed subscription facts, OpenPost usage, and Paddle-managed payment tasks; added verified billing-contact display, purpose-specific payment and cancellation links with a fresh generic portal fallback, qualified list-price estimates, and kept payment methods and invoice documents managed in Paddle.
- Documentation builds now expand controlled includes, normalize supported VitePress and raw HTML, publish useful no-JavaScript API guidance, and generate a bounded, provenance-preserving `llms-full.txt` convenience corpus from reviewed catalogue policy.
- Updated CI and release images to Go 1.26.6 for the latest standard-library security fixes, provisioned Nix before repository policy checks, and made partial browser-job reruns reuse the newest canonical build artifact.
- Direct and Settings-embedded social account management now share one explicitly configured Workspace component, while each route keeps its own authentication, OAuth continuation, URL cleanup, and one-time feedback without redirect flashes.
- Moved the canonical source, release links, installation commands, support URLs, badges, and container image namespace to the `getopenpost` GitHub organization while retaining the published MCP Registry identifier for compatibility.
- Messages now loads older conversation history near the top with stable cursor pages, an accessible manual control, exact reading-position preservation, deduplication, and stale-request protection across new messages, conversations, and Workspaces.
- Messages now reaches complete conversation history with stable cursor pages, deduplicated appends that keep newer records, preserved filters and selection, and in-place first-page and older-page retries.
- Publication details now keep each Rendition's exact queued, submitted, processing, provider-scheduled, live, rejected, ambiguous, or manual-resolution outcome, show safe normalized failure and attempt evidence, and offer retry only when the canonical provider-write result proves another send is safe.
- Activity, Publication detail, and lifecycle history now share exact destination outcomes and safe recovery controls, while the timeline separates event occurrence from provider attempts, reconciliation, and the latest effective state so older failures cannot appear current.
- Composer schedule and submit results now keep every destination's exact outcome visible, link to Publication detail, and offer only the canonical safe retry or review action.
- Every public browser-tool page now keeps purpose, audience, inputs, outputs, limits, privacy behavior, and a next step in no-JavaScript HTML and focused build-generated Markdown.
- Every ordinary public documentation page now publishes deterministic Markdown with canonical absolute links, per-page HTML discovery, an HTML-only sitemap, and a structured documentation `llms.txt` derived from the checked-in documentation catalogue.
- Engagement now reaches complete saved history with stable cursor pages, in-place retries, deduplicated appends, and a searchable, paged Publication filter that keeps older selections.
- Every platform and comparison page now publishes a build-generated Markdown representation with canonical metadata, provider limits or comparison evidence, HTML alternate discovery, and optional `llms.txt` sections derived from the marketing route manifest.
- Marketing and documentation production builds now generate deterministic homepage Markdown and `llms.txt` discovery files from canonical public sources, advertise them from canonical HTML, and keep sitemaps HTML-only.
- Proved the complete first-use cohort from verified signup through Workspace Activation with deterministic email, Paddle, and destination adapters, recovery and role coverage, responsive and presentation checks, and clean browser-console assertions.
- Every static marketing page now has a deterministic Markdown representation, with route metadata owning page identity and discovery policy, curated optional and primary `llms.txt` links, unlisted legal and changelog files, semantic conversion checks, and a per-page size ceiling.
- Replaced the frontend formatting and general JavaScript lint passes with Oxfmt and Oxlint, retained ESLint for Svelte template rules, upgraded production builds to Vite 8 and Rolldown, cached independent frontend quality tasks with Turbo, parallelized safe repository checks and tests, and reused the shared Go cache for local backend builds.
- Replaced the overlapping package, Devenv, CI, hook, and release command graphs with one root task registry for formatting, linting, checks, tests, builds, verification, and release subcommands; added consistent surface scopes and policy selectors; removed obsolete aliases; and made CI and local release checks call the same tasks.
- Updated the transitive Nano ID security pin so the exhaustive release dependency audit passes without the high-severity zero-size custom-generator advisory.
- Made the documentation preview accept caller-selected host and port arguments so its isolated browser gate starts reliably.
- Completed the privacy-limited first-use PostHog journey from signup intent through Workspace Activation, with server-owned lifecycle outcomes, strict browser and backend event allowlists, contract and integration coverage, and an MCP-managed production funnel with personless smoke verification.
- The first successful Publication schedule or submission now records one server-owned Workspace Activation under retries and concurrency, emits one authoritative analytics event, retires setup guidance, and offers immediate View publication and Create another actions.
- Workspace setup now recognizes the first meaningful text, media attachment, or thread-mode choice once per Workspace, while focus, destination selection, empty drafts, and repeated composer instances do not count. Its browser event allows only the interaction category and excludes authored content, media, identity, destination, and secret URL data.
- Successful first-destination OAuth now opens a fresh composer with the new Workspace destination selected, while cancellation and failure return to actionable account management without exposing provider secrets in return parameters.
- Added a server-derived Workspace setup guide that resumes from subscription, destination, and Publication state on the home, Accounts, and composer surfaces without a separate onboarding step index. Organization Owners receive the complete applicable journey, Organization administrators receive authorized billing guidance, Workspace administrators and editors receive only authorized content actions, viewers receive no setup actions, and self-hosted deployments omit Hosted service billing steps.
- Shift-activating draft deletion now bypasses the confirmation dialog consistently in the composer, planner, and day-post drawers.
- Reduced the ordinary local release gate to generated and type checks, lint, and unit tests; production builds, race and security checks, browser suites, and Docker image proof remain available through the explicit full rehearsal and candidate CI.
- Added one changed-file check for whitespace, conflict markers, formatting and Svelte parsing, Go formatting, shell syntax, and Nix syntax, and installed the same implementation as the pre-commit and pushed-range pre-push hooks.

### Fixed

- Trimmed the SMTP username so a trailing space in `OPENPOST_SMTP_USERNAME` cannot send a malformed AUTH identity and fail notification email delivery with an SMTP authentication error.
- Logged the terminal failure message when a background Job fails and recorded its retryability in error telemetry, so transient delivery failures are diagnosable without inspecting the database.
- Kept homepage animation cleanup inside the browser lifecycle so marketing prerender no longer calls browser-only animation APIs.
- Kept unlimited Publication scheduling operational when quota storage is unavailable, while preserving canonical usage accounting whenever counters exist and keeping limited plans fail-closed.
- Stopped routine autosaves from replaying the Saved animation and from replacing an unchanged Image Editor document, which refreshed page previews after edits.
- Accepted equivalent absolute and origin-relative canonical redirect locations in the public deployment proof while continuing to require the exact destination and preserved query.
- Kept the generated public Nix module example on `ghcr.io/getopenpost/openpost:latest` even when the linked deployment source pins a verified release digest.
- Restored marketing and documentation page views by requiring their production PostHog build settings, routed hosted browser telemetry through the managed first-party proxy, added matching page-leave events and privacy-limited Core Web Vitals, and kept route templates in SDK-owned URL properties.
- "Create another" after first Activation now opens a clean composer instead of retaining the published text and draft identity.
- Made direct documentation builds restore their ignored OpenAPI inputs from the tracked canonical spec before VitePress starts, so clean deployment checkouts cannot depend on generated local files.

## [3.11.0] - 2026-08-12

### Added

- Added one canonical hosted-plan catalogue and an expiring signed purchase choice that keeps exact pricing and trial terms through password signup, email verification, refresh, and identity-provider signup without defaulting invalid selections to Founder.
- Added an explicit first-Workspace confirmation that shows the selected plan and trial terms, atomically binds the named Workspace to one checkout attempt, and resumes that attempt after refresh without creating duplicates.

### Fixed

- Kept thread remove controls above their textareas, tightened publication-history and meme-picker overlays to their content, highlighted the active sidebar draft, removed the redundant AI alt-text review note, and retried one safe transient Memegen catalog read.
- Restored release gating after the hosted purchase-flow merge by accepting formatter-safe provider-catalog sources and checking marketing links and trial copy against the canonical purchase terms.

## [3.10.1] - 2026-08-12

### Fixed

- Qualified PostgreSQL provider-delivery upserts so the durable write fence reaches the provider instead of failing before every publication request.

### Changed

- Pruned completed and currently out-of-scope audit-remediation entries so the backlog contains only active or explicitly deferred work.

## [3.10.0] - 2026-08-12

### Changed

- Added a repository map, an agent workflow router, and a read-only doctor for local workflow artifacts and configured GitHub triage labels.

### Fixed

- Updated the marketing browser contract to verify the fictional workflow disclosure after removal of the unproved customer-logo rail.
- Made the changed-file pre-push formatter load the Svelte parser explicitly so marketing component changes are checked instead of blocking every push.
- Removed unproved customer-logo usage claims, labeled generated personas and workflows as fictional examples, and added a dated register that validates proof-claim owners, evidence, review dates, and expiry.
- Kept failed conversation read-state writes visible and retryable instead of clearing unread state locally, and made Android releases fail closed rather than publishing an unsigned APK under the installable asset name.
- Bound hosted checkout completion to its opaque billing attempt, persisted a validated same-origin return path with the selected plan and period, and made that path one-time so unrelated subscriptions, refreshes, and replay cannot redirect a user.
- Moved analytics account filtering, ordering, exact totals, and cursor paging to the stored-data API so workspaces with more than 50 post results keep complete newest/history views and account summaries.
- Made remote destination pickers page through provider options, deduplicate appended results, bind requests to current setting context, and clear incompatible child selections when a parent changes.
- Scrubbed engagement author and attachment metadata when a provider reports deletion or a provider-side delete succeeds, instead of retaining those fields after the body was removed.
- Bound account capability caches to the full settings and target context, output profile, intent, media shape, locale, and region so one community, location, or policy mode cannot reuse another target's provider rules.
- Extended the shared capability contract with hard and recommended title, body, description, alt-text, dimension, codec, frame-rate, audio, and local-time rules; provider catalogues and cross-transport parity coverage can now adopt those constraints incrementally.
- Added the schema and API foundation for provider subdestination targets, including target-aware authorization, retry, delete, uniqueness, and legacy Mastodon backfill behavior; provider-setting binding remains a follow-up gate before subtargets are advertised.
- Added a canonical provider-delivery projection with queued, submitted, processing, provider-scheduled, live, rejected, ambiguous, and manual-resolution states, exact reconciliation timing, and a stale-attempt fence, and exposed it on publication destinations.
- Removed the redundant gap between the desktop sidebar's draft list and workspace-navigation divider.

## [3.9.6] - 2026-08-12

### Fixed

- Escaped LinkedIn's reserved commentary characters at the provider boundary so ordinary post text with parentheses or other markup symbols is published in full instead of rendering only the prefix.

## [3.9.5] - 2026-08-12

### Fixed

- Aligned the hosted production privacy-policy version with the current application contract so candidate configuration validation and PostHog-enabled deployment use the same managed runtime environment.

## [3.9.4] - 2026-08-11

### Changed

- Made GitHub candidate CI the release correctness authority, planned pull-request checks from the fail-closed release-surface registry, split independent lint and browser work, reused SHA-addressed web artifacts in Playwright and the production image, enabled GitHub-backed Turbo caches, moved the frontend cache proof off the ordinary critical path, reduced pre-push checks to changed-file formatting, and moved Android compilation into candidate CI so tag releases only verify and sign the retained APK.

### Fixed

- Remove the legacy Umami loader from the documentation build now that the shared PostHog telemetry client owns that surface.
- Bound each GitHub release asset upload so a stalled transfer is terminated and retried instead of blocking image promotion and production deployment indefinitely.

## [3.9.3] - 2026-08-11

### Fixed

- Invoked the draft-asset upload helper through Bash and recorded its executable mode so release runners cannot reject it before its bounded retries run.

## [3.9.2] - 2026-08-11

### Fixed

- Retry draft-release discovery and asset uploads so GitHub's eventual consistency cannot cancel a release matrix immediately after the draft is created.

## [3.9.1] - 2026-08-11

### Fixed

- Resolved release artifacts from the attempt that produced each successful artifact, so a partial CI rerun can reuse the tested image manifest while consuming newly rebuilt frontend assets.

## [3.9.0] - 2026-08-11

### Added

- Added one privacy-limited PostHog telemetry layer across the app, backend, marketing site, and documentation, with explicit browser intent events, authoritative server outcomes, background-job and request error capture, opaque identity, runtime self-host configuration, and release-linked source maps.

### Changed

- Replaced the public Umami tracker with cookieless, memory-only PostHog analytics; disabled autocapture, session replay, console and network-body capture, advertising profiles, and cross-site identity; and updated the hosted Privacy Policy and subprocessor register for the managed telemetry boundary.

### Fixed

- Prevented repeated desktop or mobile New post actions from orphaning the replacement composer's account-loading state, so the Social Set and platform controls no longer disappear behind a permanent loading indicator.
- Preserved PostHog exception structure while adding application context, removed sensitive absolute URLs from browser stacks without dropping static source-map locations, propagated browser correlation through raw media transports, and added the marketing SvelteKit error boundary.
- Normalized publication authorization times to database precision so immediate publishes cannot fail before reaching a provider, and surfaced terminal preflight failures as failed instead of leaving them scheduled and pending.
- Scoped the Posts page totals and pagination to the selected Scheduled, Published, Failed, or Drafts tab instead of showing whole-history counts beside a filtered tab.
- Removed the three-item cap from the desktop draft planner, made long draft lists scroll, grouped Editors, Accounts, and Settings consistently, and added a compact animated collapse control for the lower workspace navigation.
- Kept replies authored by a connected social account out of its own Engagement feed and hid self-authored rows collected by earlier versions.

## [3.8.0] - 2026-08-11

### Added

- Added an optional Memegen-backed meme maker to the shared media picker with cached template search, editable captions and image slots, validated AI suggestions, bounded previews, Media-library imports, source metadata, and durable generation recipes.

### Changed

- Split Profile, Security, Developer, Billing, Schedule, Brand, Instance, and workspace preferences into tab-owned Settings modules that each keep loading, mutation, dirty-state, and rendering behavior local while the route owns only navigation and composition.
- Added an executable release lifecycle that shares Conventional Commit and workflow-run decisions with local preparation and verifies the identity-preserving complete-draft-to-published transition in hosted delivery.
- Made one Publication application boundary own access checks, creation, updates, validation, scheduling, immediate publishing, and retry orchestration across REST, MCP, CLI, and retained Post compatibility adapters.
- Centralized all durable job kinds, construction defaults, execution dispatch, retry classification, recurrence, stale-worker recovery, and ambiguous provider-write fencing in the job registry so producers, migrations, and workers share one policy.
- Added repository-owned engineering workflow skills and documented the GitHub issue tracker, triage labels, and single-context domain-document conventions used by agents.

### Fixed

- Kept disconnected historical account rows out of workspace provider-readiness decisions so an active verified X or Mastodon connection is not marked for reconnection by an older inactive destination.
- Kept AI meme suggestion previews recoverable when hosted rendering is slow or interrupted, retried one safe transient image download, and stopped canceled requests from appearing as expired sessions.

## [3.7.3] - 2026-08-11

### Fixed

- Kept configured cloud providers and active migrated accounts usable while certification evidence is being populated, without making uncertified providers publicly claimable. Migration 085 validates only linked, active, non-revoked legacy grants with stored encrypted access credentials. Cloud operators can opt into strict operational evidence enforcement with `OPENPOST_PROVIDER_CERTIFICATION_ENFORCED=true` after the required runtime controls, approvals, tests, and scope evidence exist.

## [3.7.2] - 2026-08-11

### Fixed

- Allowed the image-promotion job to read the private draft release with its GitHub token before verifying the complete asset set.

## [3.7.1] - 2026-08-11

### Fixed

- Made the release workflow retrieve draft releases by their database ID because GitHub's tag endpoint does not return drafts, allowing failed tag workflows to fix forward without retagging.

## [3.7.0] - 2026-08-11

### Added

- Added account settings for verification-code email changes, linked sign-in identity details with last-credential safeguards, finite scoped API-token creation, per-field public-profile visibility, and browser-scoped personal preferences. Migration 081 adds email-change challenges, linked-identity display names, and per-field public-profile visibility.
- Added inspect-before-restore version history to Image and Video Editor projects, including lazy previews, change summaries, actor attribution, named checkpoints, exact pre-restore recovery points, conflict handling, cover preservation, and revision-owned media. Migration 082 adds revision-media ownership tables and bounded backfill state.
- Added a machine-checked API and schema compatibility retirement registry with exact ownership, introduction history, replacement and migration decisions, normalized consumer evidence, a 90-day and two-stable-release sunset floor, and fail-closed OpenAPI removal gates.
- Added final-image SPDX SBOM and full vulnerability-report artifacts to candidate and release workflows, a separately enforced pinned-scanner gate for fixable high and critical findings, and digest evidence that binds each report to the exact promoted image.
- Added continuous Go and TypeScript reachability, documentation-graph, provider-fact, canonical public-route, and release-surface ownership checks with explicit roots and narrow exceptions.
- Added a complete feature hub and canonical FAQ grouped around verified product scope, current provider-certification evidence, plan and provider limits, maintained proof, and contextual documentation and support paths.
- Added a complete, audited workspace-access lifecycle with server-enforced admin, editor, and viewer permissions; active and inactive accepted members; atomic seat and pending-invitation limits; role changes, deactivation, restoration, removal, resend, revoke, search, and filters; last-admin safeguards; and an admin-only access history. Migration 080 preserves existing access as active and adds the lifecycle and audit schema.
- Added accessible password reveal controls and exact Unicode-aware server rules, preserved safe protected deep links through authentication, documented the fixed session lifetime instead of adding a cosmetic persistence toggle, and expanded authenticator enrollment into a six-step flow with a copyable manual key, resilient verification, and explicit enabled-factor confirmation.
- Added permission-aware failed-payment recovery with an account-wide notice and billing-page action that mints a fresh exact-subscription Paddle payment-method link; migration 079 preserves the first past-due transition and atomically fences stale, repeated, and out-of-order provider snapshots until newer active truth clears the restriction.
- Added an evidence-based provider-readiness ledger and runtime controls that bind approval, account authorization, policy mode, output profile, app identity, environment, contract digest, and expiring live proof; REST, MCP, CLI, composer, worker, release, and public-claim surfaces now fail closed from the same projection, with migration 077 preserving immutable evidence.
- Added a machine-checked managed-data retention schedule, complete first-party browser-storage inventory, dated legal-policy history, and reviewed security responsibility and incident-disclosure boundaries without implying independent assurance that has not occurred.
- Added automatic, reviewable image alt text when images without alt text are attached in the text-and-thread composer. The optional server-side OpenRouter integration sends a 400px JPEG thumbnail and, when present, up to 1,000 characters of the current relevant post or thread segment as untrusted context for better disambiguation; it never replaces user-written text or blocks media attachment and publishing when unavailable.
- Added durable provider-write fencing with immutable logical payload fingerprints, structured acceptance and reconciliation state, provider idempotency support, stale-worker ambiguity recovery, and no-replay crash protection across publishing, comments, messages, reposts, and media delivery; migration 076 adds the attempt ledger.
- Added a dated managed-service trust register that names current data locations, required and feature-triggered service providers, user-directed recipients, transfer facts and open reviews, and the exact human production-access boundary without implying certifications that do not exist.
- Added acknowledgement-gated authenticator setup with hashed, single-use recovery codes that are shown once, protected remaining-count and replacement flows, recovery-code sign-in, and automatic revocation when the factor is replaced or disabled; migration 072 adds the recovery-code store.
- Added normalized, encrypted provider authorization grants shared by sibling destinations, with atomic rotating-token refresh, revocation state, lossless migration, workspace isolation, and explicit destination-only versus saved-authorization removal; migration 073 adds the grant store.
- Added immutable, hash-only publication authorization receipts for scheduled, immediate, retry, reply, and compatibility publication writes, with exact actor provenance, revision and destination binding, fail-closed publisher preflight, legacy queue repair, and redacted audit/export behavior; migration 075 adds the receipt store and immutability guards.

### Changed

- Consolidated REST and MCP publication updates, rendition replacement, validation, scheduling, immediate publishing, and REST retry orchestration behind a shared application command/query boundary, with matching workspace authorization and enqueue validation.
- Pinned the production Bun toolchain, Node frontend builder, Go backend builder, and supported Alpine runtime inputs by digest; kept Vite and SvelteKit on real Node while Bun owns installs and scripts; declared Linux AMD64 as the tested container architecture; separated process liveness from traffic readiness; and expanded restart smoke coverage across OCI health, configuration, SQLite, FFmpeg, FFprobe, and release identity.
- Replaced three full shared-asset copies with a typed per-surface manifest that validates every source reference and staged output before installing the exact frontend, documentation, or marketing files.
- Made one canonical marketing route manifest own prerender entries, sitemap priorities, canonical URLs, and social metadata, including bidirectional page and content-catalog checks.
- Made release planning classify every maintained path by application, site, delivery, launch, agent-tool, asset, or repository ownership, with only documented reference-checkout exemptions.
- Replaced stale contributor design instructions with canonical guidance links and made launch, documentation, assets, and public provider-count copy agree with the backend catalogue.
- Added source, owner, evidence basis, review date, recheck deadline, and plan or region qualifier to every mutable comparison row, with a freshness check that fails when evidence expires.
- Put plan audience, exact limits, trial renewal behavior, cancellation, billing management, refunds, tax, and Paddle's Merchant of Record role beside managed-plan choices; billing-period changes now preserve focus and use one concise live announcement.
- Defined `server.json` as the immutable Official MCP Registry listing version, documented its compatibility policy separately from application and negotiated protocol versions, and made registry drift fail repository and release planning checks.
- Standardized the application, marketing site, and shared previews on the supported `@lucide/svelte` package, removed the duplicate legacy dependency, and replaced legacy icon-constructor annotations with a Svelte 5 component contract.
- Removed confirmed unused frontend helper exports and convenience types after proving no static, namespace, dynamic, glob, or package-export consumer remained.
- Removed unused drawer and scroll-area UI primitives, duplicate sidebar constants, empty frontend barrels, and the now-unneeded `vaul-svelte` dependency after proving the shipped import graph no longer reaches them.
- Made each new CLI authorization request expire older pending device sessions, and made transactional workspace deletion the sole owner of removing that workspace's media-cleanup jobs.
- Removed obsolete CLI post-write and API-token creation wrappers, and kept MCP stdio framing helpers private to the production proxy implementation.
- Removed confirmed unreachable backend and CLI helper APIs after verifying the supported runtime and test entry points remain unchanged.
- Moved destination-preview coverage into the shared social-preview package and removed the unused application wrapper.
- Removed unreachable pre-Trash media deletion and overflow posting-time helpers after preserving their database-ordering and scheduling assertions on the active lifecycle paths.
- Restored the original expressive landing hero, floating provider field, customer-logo rail, rotating result previews, and complete provider-icon definitions after product review; retained larger mobile platform-guide targets and the confirmed unreachable-code cleanup.
- Removed tracked backend import-probe commands and the unused authentication-only middleware whose name incorrectly implied workspace authorization.
- Made one validated legal-policy manifest drive the hosted Terms, Privacy, and Refund Policy dates, versions, URLs, acceptance rules, public pages, generated backend constants, cloud startup checks, and release gates so substantive Terms or Privacy changes reliably re-prompt existing accounts.
- Stamped each immutable release candidate from one strict stable-version and full-revision manifest, verified that identity across image labels, the embedded file, runtime metadata, artifact download, digest-only promotion, and deployed version checks, and blocked promotion on any mismatch.
- Replaced the nested payment dialog with a standalone responsive checkout page and kept Paddle's hosted fields on a contrast-safe light payment canvas in both app themes.
- Reworded checkout consent copy to name the actual payment-submit action instead of a nonexistent continue step, since the hosted payment form loads inline automatically.
- Hidden the customer-portal action when the workspace has no billing subscription, so a dead portal request cannot surface without a plan; plan selection remains the primary no-subscription action.
- Rebuilt the marketing landing and pricing pages with paired light and dark surfaces, a viewport-safe product-video dialog, richer destination previews, a collapsible creator-workflow mosaic, animated yearly pricing, and an interactive follower-growth planner.
- Grouped Social Set destination icons into clear overlapping avatar stacks, kept overflow counts beside the icons, and standardized shared checkbox styling and optional toggle sounds across app and menu surfaces.

### Fixed

- Updated OpenTelemetry Go to 1.41.0 to fix CVE-2026-29181 in crafted multi-value baggage-header handling.
- Made the provider-catalog fact check resolve shared platform limits in a clean checkout before SvelteKit generates its aliases, preserved the dead-code check's executable mode for clean CI runners, and removed the final unreachable post-service helper it exposed.
- Restored release-gate browser fixtures for provider readiness and canonical publication summaries, and fixed documentation-link and production-image manifest script checks.
- Pinned every external action used by the Star History workflow to a reviewed full commit so the workflow satisfies the repository supply-chain policy.
- Migration 084 retires required-SSO organization-wide app tokens, normalizes existing `allow` policies to workspace-scoped access, and limits the policy API and settings UI to one assured workspace or denial. Existing unbound tokens are not assigned to a workspace and can no longer access required-SSO resources; revoke them and issue one assured token per workspace.
- Aligned scoped automation across Huma and the authenticated upload-session content route, kept OpenPost credentials off presigned storage hosts, enforced required-SSO and workspace boundaries across REST, MCP, and CLI access paths, and made `cli:full` account and organization behavior explicit.
- Required a signed-in browser for CLI and MCP device approval and general instance administration, while retaining only typed provider-certification test operations for deliberate unscoped instance-admin automation.
- Enforced the same scope, workspace, and required-SSO checks for header and query-token media access, kept credential-served media out of shared caches, and limited public signed-media caching to the signature lifetime.
- Migration 083 replaces request-time legacy authoring sweeps with aggregate-scoped translation and a resumable bounded backfill that repairs indexed publication job identities, preserves authorization provenance across REST and MCP, and keeps authoring query counts independent of unrelated history.
- Gave local, Capacitor, Turbo, and Docker frontend builds one repository-owned Node heap contract so large Vite builds no longer inherit conflicting 4 GiB limits.
- Made PostgreSQL migration preparation normalize multiline `ALTER TABLE ... ADD COLUMN` statements idempotently, preventing fresh-schema bootstrap from aborting when the Bun bootstrap already created a newer column.
- Prevented text-and-thread drafts, media, and schedules from crossing workspace boundaries by requiring save, stay, or discard decisions with origin-scoped race guards; scheduling and publishing failures now retain exact destination, segment, and field targets, focus the affected control, and remain retryable after authoritative revalidation.
- Unified marketing route errors and the static-host 404 around one branded recovery source with product, documentation, email, and community paths that remain usable without application assets.
- Clarified that screen recordings remain local to the current browser until the user explicitly saves them to cloud storage, Media, or a post handoff.
- Restored direct image paste in the text-and-thread composer with an immediate local preview and ordered in-place upload instead of a media-picker modal; progress, cancellation, retry, validation feedback, bounded concurrency, destination changes, navigation, and teardown now preserve or safely discard transient uploads without leaking them into draft payloads.
- Enforced the fixed media lifecycle as 14 days for unused temporary media and seven days in Trash, kept legacy cleanup fields as ignored compatibility inputs, computed protected references once per bounded batch, and added migration 078's media-leading index for constant-query cleanup on SQLite and PostgreSQL.
- Made each JavaScript workspace own its build output, added an atomic and crash-recoverable frontend packaging boundary, proved clean and cached frontend artifacts are identical, included documentation in the root build, and made app browser tests serve the packaged artifact.
- Limited CI package-write permission to the production-image job and added a release-contract regression that prevents broader jobs from gaining it.
- Kept tagged releases as reusable drafts until all candidate evidence and every server, CLI, MCP, and Android artifact are complete, the exact candidate digest is promoted and deployed, and public readiness passes; final publication now verifies the complete asset set, while maintained workflow Actions use verified full-commit pins with weekly update checks.
- Aligned provider-application administration guidance with the live instance-admin UI and API, documented encrypted secret ownership and source precedence, and rejected administrator rows that cannot become effective runtime configuration.
- Pinned managed automatic image-caption requests to the verified `azure/eu` OpenRouter route, disabled provider fallbacks, denied provider data collection, and required a zero-data-retention endpoint; cloud startup now fails closed if that policy drifts.
- Bounded calendar, planner, and activity reads with canonical publication date ranges, stable cursors, complete pagination, and workspace/date-scoped refresh coalescing so autosaves no longer hydrate full history.
- Added a permission-safe publication timeline for creation, edits, authorization attempts, and provider outcomes while suppressing raw metadata, provider messages, and idempotency details.
- Added the missing OpenPost Studio overview and made the documentation gate validate every configured VitePress navigation target as well as Markdown links.
- Restored composer round trips through both editors so draft text, destinations, schedule, existing media, cancellations, and destination-specific video variants return to the exact originating publication.
- Isolated the editor catalog by workspace and query, added independent paginated design and video results, and exposed permission-safe cloud-video deletion with consequence copy and optimistic rollback.
- Gave video previews editor-scoped Blob URL leases, stale-load guards, and bounded pressure cleanup that preserves active projects while reclaiming disposable artifacts.
- Unified publication creation for REST, MCP, and the CLI's REST client behind one transactional command so every content mode stores the same intent and creation preset, resolves the same destination capabilities, and remains a draft until explicitly scheduled or published.
- Made recurring media cleanup use exact workspace and dedupe identities, an active-job uniqueness constraint, and one crash-recoverable rescheduled job per workspace; migration 071 safely consolidates older duplicate cleanup chains while preserving completed history.
- Scoped notification inbox reads and bulk actions to the authorized selected workspace plus the account-wide notices shown there; synchronized the persistent bell and paginated feed through one workspace cache; kept failed reads, deletes, and page loads recoverable without changing unread truth; and added read filters, date groups, event labels, complete time semantics, and explicit row actions.
- Made the embedded app distinguish generated SPA routes from unknown documents, return a real 404 with an accessible recovery page for unknown routes, and generate the route manifest during production builds; precompiled Paraglide message modules also make production builds deterministic.
- Invalidated in-flight composer requests before navigation and teardown so canceled account, workspace, capability, destination-option, and scheduling reads cannot report or mutate stale screens.
- Made Starter, Founder, Pro, Team, and Agency selectable for monthly or annual billing across public pricing cards and comparisons, with plan-specific guidance and verified registration links at desktop and 320 px widths.
- Made draft navigation reuse prefetched canonical publication and composer data, removed legacy and duplicate capability request waterfalls, bounded publication detail queries across destinations, stopped duplicate shell and Posts page loads, and kept the planner sidebar stable during background autosave refreshes.
- Split legacy post media cache state from rendition-owned provider deliveries, enforced workspace-safe auxiliary-media relations, encrypted and redacted resumable upload sessions, and resumed interrupted YouTube uploads from provider-confirmed offsets across SQLite and PostgreSQL upgrades; migration 074 adds typed delivery ownership and relations.

## [3.6.0] - 2026-08-08

### Added

- Added tactile press and release sounds across raised buttons and common selection controls, plus reduced-motion-aware orange confetti when a post is scheduled.
- Added the current official Postiz social logo set, an image-led publishing workflow mosaic, and an animated product-demo dialog to the marketing site.

### Changed

- Kept the expanded planner sidebar and Calendar, Posts, Inbox, Analytics, and Media navigation consistent across authenticated routes, and eased raised-button press travel.
- Restored clickable five-second hero result rotation that stops after manual selection, simplified landing-page copy, and tightened pricing layouts.

### Fixed

- Preserve plan and destination context through Google signup and legal acceptance, remove duplicate workspace bootstrap redirects, and send existing Google users back to their intended destination instead of checkout.
- Keep payment entry inside an OpenPost checkout dialog with the active theme and plan summary, while Paddle continues to securely host the sensitive payment fields.
- Constrain hosted Paddle catalog prices to one subscription unit so checkout no longer offers duplicate copies of the same plan.
- Fixed SQLite upgrades from versions before 1.1.16 by rebuilding populated legacy post tables safely when migration 038 adds the draft revision timestamp.

## [3.5.0] - 2026-08-08

### Added

- Added responsive pointer-reactive platform and AI marks plus project-owned ENF., The Actual World, Uni's Easy, ARC Gym, Ark, Dias Solutions, Montra, and Unprompted identity assets to the marketing hero.
- Added a privacy-aware YouTube product-tour section and clearly labeled illustrative creator workflows with original generated portraits.

### Changed

- Simplified the marketing hero around the “Your socials, on steroids.” promise, one raised trial action, the three illustrative result views, and a broader customer logo rail.
- Reworked the full landing-page sequence around the product demo, a tighter publishing loop, alternating product proof, creator workflows, plans, and a direct closing action; removed the separate platform-chip band and carousel controls below the result phones.
- Gave shared buttons, selects, comboboxes, badges, and tag inputs a faster raised orange interaction language, with optional interface-sound feedback on raised controls and a marketing-site sound toggle.

### Fixed

- Initialized delegated interface sounds on the marketing site so raised-button feedback plays before navigation instead of remaining silent outside the authenticated app.

## [3.4.0] - 2026-08-08

### Added

- Added grouped recovery queues for publication and engagement collection failures, analytics coverage denominators and highlights, searchable settings navigation, and read-only details for published publications.
- Completed the Image Editor command registry across desktop and mobile menus, tool rails, tooltips, shortcuts, handlers, checked states, and disabled explanations.
- Added adaptive cached alpha hit testing, Alt-click layer cycling, a visible Select layer menu, and floating pixel resize, rotation, and duplicate controls.
- Added one cancellable RGBA scan contract for magic selection, bucket fill, and magic erase, including transparent/global/contiguous semantics, previews, progress, locked-target guidance, and large-image limits.
- Added Image Editor export memory budgeting, cancellation, and resumable page-level Media/composer uploads without duplicating successful assets.

### Changed

- Rebuilt the marketing hero around illustrative cross-network result views, floating social icons, a raised trial action, and a customer logo ticker while keeping the existing product promise and plan terms.
- Simplified the text composer with contextual inspiration, a dedicated post-settings sheet for repost behavior, automatic URL recognition, and a device-first media chooser with clearer source tabs and upload guidance.
- Made the desktop planner contextual to authoring and calendar routes, reduced the primary navigation to five workflow destinations, and separated diagnostic job records from failed-publication totals.
- Reworked the desktop sidebar into a calm task stack with a stable brand and compose action, compact workspace and notification controls, three recent drafts, and one readable destination list.
- Made instance release status show the configured source, effective running value, edition override, and pending-restart state together.
- Unified Image Editor canvas, template, preview, download, Media, and composer-return rendering on the same Fabric adapter and added browser pixel-parity checks.
- Made Image Editor history restore the active page, object and pixel selection, tool, zoom, and pan while avoiding a redundant post-command document clone.

### Fixed

- Updated SvelteKit and Nano ID to their patched security releases and pinned the transitive versions used by the workspace.
- Kept the marketing changelog page's server data typed with the current SvelteKit load contract.
- Kept workspace names available to the sidebar switcher and counted failed background jobs in the Activity failure tab.
- Prevented the managed public home from flashing for signed-in sessions and stopped photo-only stock providers from offering video searches.
- Fixed stored conversation history loading, added missing-conversation handling and retry UX, generated request IDs, and kept the reply composer hidden until history loads.
- Made Media Library and instance-user searches submit reliably with Enter, added applied-query state, clear search, and Media result counts.
- Disabled settings save actions until their forms contain changes and corrected singular analytics destination copy.
- Fixed Threads location customization by waiting for a search term, using the provider's `q` parameter, requesting `threads_location_tagging`, and returning reconnection guidance when an existing account lacks that scope.
- Made Image Editor multi-selection show mixed transform and opacity values, apply compatible values to every unlocked root, and report skipped layers; missing fonts and page media now expose recovery actions.
- Completed nested Image Editor group movement with cycle-safe drag-into targets, keyboard/context move-out actions, inherited lock protection, ancestor-bound repair, and undo restoration.
- Preserved floating pixels across save, project, template, and export boundaries, and added recoverable handling for corrupt or missing local media, quota errors, concurrent tabs, and revision conflicts.
- Made Image Editor conflict reloads preserve local work as a separately titled cloud design before loading the newer server revision, with visible failure recovery.
- Added signed-in project-import cancellation and resume, stylus palm rejection, touch pinch routing, dialog/sheet focus restoration, keyboard-only export coverage, and Portuguese browser-zoom proof.

- Preserve plan and destination context through Google signup and legal acceptance, remove duplicate workspace bootstrap redirects, and send existing Google users back to their intended destination instead of checkout.

## [3.3.2] - 2026-08-06

### Added

- Added destination-aware video frame selection for Instagram Reel covers, TikTok cover timestamps, and YouTube thumbnails, including direct thumbnail and caption-file uploads from destination settings.
- Defaulted new TikTok destinations to Direct Post while keeping inbox Upload as an explicit choice.
- Completed the Image Editor crop session with independent frame and image positioning, transient rotate and flip controls, exact cancel rollback, and one-command apply history.
- Added a true 9 by 9 canvas-eyedropper magnifier with transparent edge cells, one- or ten-pixel keyboard movement, Enter sampling, and exact color-coordinate announcements.
- Added bounded Image Editor file preflight for MIME, bytes, decoded dimensions, pixel and layer budgets, and unsafe SVG content, with mixed-batch progress, isolated failures, failed-file retry, and page-thumbnail drop targeting.
- Applied one zoom-correct snapping contract to Image Editor object transforms, crop handles, guides, and gradient endpoints, with active-axis guides and Command/Control bypass.

### Fixed

- Allowed resource-sensitive app browser gates to serialize Playwright workers without slowing the default CI configuration.
- Updated the pinned YAML parser to the patched release for CVE-2026-59870.
- Prevented X analytics from replacing complete snapshots with partial batch results and added a 24-hour backoff when X API credits are depleted.
- Derived relative local media URLs from the canonical public app origin so pull-from-URL providers receive an absolute media URL without duplicate deployment configuration.
- Made Escape cancel a crop exactly even when focus remains on the tool rail or another button.
- Prevented unsupported dropped files from being silently ignored, async imports from landing on a newly selected page, and completed import batches from retaining large browser `File` references.
- Kept overlapping 44 px crop targets predictable on small images and made snapping tolerance remain ten screen pixels at every CSS zoom level.

## [3.3.1] - 2026-08-06

### Added

- Added a floating pixel-selection mode in the Image Editor so selected pixels can be moved before committing, with Enter/Escape/Delete workflows, arrow-key nudging, undo labeling, and cancel-safe rollback.

## [3.3.0] - 2026-08-06

### Added

- Added a source-grounded Image Editor completeness checklist covering interaction, history, persistence, renderer, responsive, accessibility, performance, recovery, and test requirements.
- Added persistent desktop and mobile Image Editor object-snapping controls with an accessible status announcement and Command/Control-drag temporary bypass.
- Added external image and SVG drops to the Image Editor canvas with exact placement, ordered multi-file cascading, guest OPFS storage, Media Library retention, progress, and error feedback.
- Added an interactive Image Editor crop mode with a dimmed rule-of-thirds frame, pointer and keyboard controls, social aspect presets, rotated/flipped layer geometry, reset, cancel, and single-command undo/redo.
- Added a typed Image Editor command and shortcut registry that drives keyboard dispatch, platform-aware menu labels, the complete help reference, and shortcut-collision tests.
- Added a canvas eyedropper with active-layer or composited-page sampling, pointer color/alpha preview, recent colors, and explicit paint, selected fill/text, selected stroke, or page-background targets.
- Exposed saved brand backgrounds and whole-layer brand text styles directly in the Image Editor with revision-safe snapshots and one-command multi-text-layer application.
- Added selection-content actions that project document masks into transformed image or paint layer space, delete selected pixels non-destructively, or promote them to a new editable layer with one undo entry.
- Added pressure-aware, smoothed freehand drawing with coalesced pen input, persisted tool options, and a live document-scale brush cursor.
- Added page-specific rulers and persistent pointer/keyboard/numeric guides, configurable grid display and spacing, guide/grid snapping, and live document coordinates without including editor chrome in exports.
- Added portable `.openpost-image` project export and import with bundled source media, validation, path and size limits, ID remapping, new-design creation, and guest or workspace media migration.
- Added persisted text underline, strikethrough, and word or character wrapping, plus explicit shape no-fill/no-stroke controls and aspect-locked numeric sizing.
- Added an explicit, undoable restore action for non-destructive image erase masks.

- Added an OpenPost-native media chooser with device selection, drag and drop, file paste, camera capture, local image and video thumbnails, per-file size and progress, cancel and retry controls, and actionable validation and upload errors.
- Added provider-aware stock-media filters for orientation, size, color, language, order, content safety, collections, image type, category, Editor's Choice, and minimum dimensions where each configured provider supports them.

### Changed

- Removed Uppy and moved the Media page, composer, Image Editor, Video Editor, workspace image, and profile-picture flows onto shared OpenPost controls; profile pictures now include a square crop preview and upload progress.
- Combined Library, Device, Camera, Stock, and editor creation in one media-picker surface, with stock providers labeled by their actual photo and video support.
- Reduced test-suite overhead by removing assertion-free and duplicate checks and by running viewport-independent marketing contracts once instead of once per browser size.
- Added the standalone video-project unit suite to the default local and CI test gates.
- Added a maintained miniPaint source reference and an implementation-level Image Editor parity ledger covering tools, precision controls, persistence, accessibility, and adoption priorities.

### Fixed

- Prevented no-op Image Editor mutations from dirtying a design, clearing redo history, or consuming an undo entry.
- Made Image Editor image and paint hit testing click through transparent pixels after transformed bounds filtering.
- Kept selected-pixel promotion from restoring pixels removed by earlier freehand erase masks, reduced contiguous color-selection memory use, and made pixel cut create an independently movable layer with a transparent source hole.
- Made image replacement preserve its transform, normalized crop, adjustments, masks, and effects; kept locked layers safe from bulk deletion; and selected the nearest editable layer afterward.
- Added cancellation and remaining-file retry to external image-drop batches without duplicating files that were already inserted.
- Made Image Editor, Video Editor, and workspace-image uploads use library retention so newly uploaded reusable media remains visible after the picker refreshes and reopens.
- Corrected upload guidance to show the backend's actual 16 GiB video limit and 50 MB image and audio limit.
- Corrected the Image Editor guide to include paint layers and freehand drawing and to distinguish stored brand backgrounds and text styles from the colors and fonts currently exposed in the editor.

## [3.2.1] - 2026-08-06

### Added

- Added filename editing for images, videos, audio, and other Media assets, plus right-click renaming for image designs and cloud video projects on Editors.

### Changed

- Removed logo and brand-asset roles from brand kits while keeping colors, backgrounds, text styles, and licensed fonts.
- Made two-finger trackpad scrolling pan the Image Editor canvas and reduced pinch-zoom sensitivity.

### Fixed

- Made public app pages answer `HEAD` requests with their normal status and headers so payment-provider domain verification does not treat the live site as unreachable.
- Allowed media referenced by failed publications to move to Trash even when a child rendition still has a pre-publish status, while keeping active drafts, schedules, and publishing work protected.
- Removed the unintended divider lines immediately above and below the Media search and filter controls.
- Made new text layers start with “New text,” prevented the T shortcut from typing into the layer it creates, kept later text dragging out of edit mode, and stopped multi-selection snapping from moving selected layers off-canvas.
- Kept SVG conversion automatic while replacing the backend's manual-conversion instruction with a processing error for clients that bypass the supported upload flow.

## [3.2.0] - 2026-08-06

### Changed

- Replaced the Media page, composer, and editor asset-picker upload paths with one styled Uppy dialog for files, camera capture, stock providers, OpenPost Library selection, and image or video preparation.
- Simplified Media around Library, hidden-by-default Temporary uploads, and seven-day Trash, with direct favorite controls and focused filters for reusable assets.

### Fixed

- Kept Google sign-in from the sign-up page out of new-account checkout when the Google identity already belongs to an OpenPost account with a workspace, while preserving onboarding and selected plan details for first-time accounts.
- Kept media last-use timestamps accurate when posts, publication renditions, image designs, or video projects attach or detach files, and stopped published or failed posts and deleted editor projects from blocking media cleanup.
- Converted browser SVG uploads to PNG before storage and rejected unconverted SVG input so unsupported vector assets cannot break the Image Editor.

## [3.1.1] - 2026-08-05

### Fixed

- Made the media lifecycle migration preserve historical brand assets when their upload hash already belongs to a library item, so PostgreSQL upgrades do not violate workspace deduplication.

## [3.1.0] - 2026-08-05

### Added

- Show the profile owner's highest active OpenPost plan beside their handle on public profiles.
- Added provider-driven required fields and format validation to the composer for every supported destination.
- Added a shared design-font catalog to both editors, fifteen varied Image Editor starter templates, keyboard nudging, edge and center snapping while moving, and canvas-aware snapping while resizing.
- Added a combined Editors hub for image designs and video projects, plus separate Library, Temporary, and seven-day Trash views for workspace media.

### Changed

- Made the OpenPost Video Editor available on every instance and removed its environment and database-backed feature toggle.
- Changed the OpenPost wordmark from Geist to Manrope Semibold across the canonical lockups, GitHub README, app shell, public headers, marketing chrome, and dynamic social previews while retaining Geist for interface copy.
- Replaced the post-type and composer-experience choices with one text-and-thread composer that infers destination formats, asks only for ambiguous Instagram and Facebook formats, keeps direct account tabs for preview and customization, combines Social Sets with account selection, and moves repost overrides into Advanced delivery.
- Unified OpenPost Media, upload and camera capture, stock providers, and editor creation in the reusable media picker used by the composer and Image Editor; also made the Image Editor's mobile tools, inspector, first-edit guidance, help, and guest export flow more compact and direct.
- Reworked media retention so post-specific uploads are temporary, active drafts, schedules, retries, designs, video projects, tags, favorites, and brand roles protect their files, successful publications move unprotected temporary media to Trash immediately, and idle temporary media moves there after 14 days.
- Kept logos and other brand assets in the normal reusable Media library while Settings assigns their brand roles; editable projects now live in Editors instead of being mixed into the asset grid.

### Fixed

- Kept Video Editor text visible in preview and export, stacked simultaneous timeline items into collision-safe named lanes, delayed recording project creation until capture starts, and added clear storage, import, picker, destructive-action, and mobile tool feedback.
- Made the README brand lockup use a white wordmark in GitHub dark mode while retaining the carbon wordmark in light mode.
- Made the managed app root publicly reviewable without JavaScript by exposing a concise product description, current monthly plan prices, trial terms, and direct Terms, Privacy, and Refund links, while preserving the signed-in composer and the self-hosted landing experience.
- Tightened public profiles into a compact, content-sized layout, expanded the yearly activity field to its available width, and simplified ranking lists.
- Fixed Image Editor fit-to-canvas calculations, initial Media loading, layer renaming, 320 px undo and redo access, stock-photo empty-state copy, and platform-specific shortcut labels.
- Made media deletion preserve historical post metadata, block every active normalized post, rendition, design, template, video-project, and brand reference, and allow recovery before permanent blob removal.
- Kept legacy Studio links on the public Image Editor redirect path and preserved the desktop sidebar's paired workspace navigation after adding Editors.

## [3.0.0] - 2026-08-05

### Added

- Added a durable personal Composer setting that switches between the default spacious text-and-thread plus focused-media experience and one unified rendition-first composer for every starter preset; both edit the same publications and account versions.
- Added reusable Social Sets with ordered account membership, a workspace default, optional per-account format defaults, composer management, and destination snapshots that stay stable when a set changes or is deleted.
- Added per-destination format locks, nullable text and media inheritance, reset controls, destination schedule overrides, and declarative format choices and segment strategies.
- Added ten image-generated Converge header directions, each delivered in platform-safe X and LinkedIn profile sizes with the exact OpenPost vector lockup, plus a primary slogan-led pair for X and LinkedIn.

### Changed

- Unified Post, Thread, Story, Short video, and Video under one publication-and-rendition workflow while preserving the spacious text-and-thread writing canvas as the default composer experience; drafts use shared All channels content, account tabs, destination-specific settings, and canonical `/publications/:id` editing, and linked historical post URLs redirect there.
- Changed creation modes into starter presets, stopped filtering accounts by a global mode, and made every selected account keep its own visible, independently validated rendition.
- Replaced active Whop billing with Paddle Merchant of Record billing: localized Paddle.js checkout, sandbox and production isolation, mirrored customers and subscriptions, a Paddle-native billing schema, Paddle-scoped entitlements, raw-body signed webhooks with canonical reconciliation, scheduled-cancellation access, fresh customer portal sessions, configuration, CLI, policies, and operator documentation.
- Replaced the pen identity with the four-module OpenPost Converge mark across the app, marketing site, documentation, favicons, Android assets, social previews, and downloadable social kit; adopted “Publish clearly.” as the optional short brand line.
- Replaced the pen-era social header explorations with dark Converge banners for X and LinkedIn, using image-generated physical brand environments, the exact vector lockup, and the new primary line “Turn what you’re building into content. Publish it everywhere.”

### Breaking

- Replaced the Whop billing API, webhook, configuration keys, and subscription integration with Paddle. Cloud operators must configure the complete `OPENPOST_PADDLE_*` set and the `/api/v1/billing/paddle/webhook` notification destination before upgrading. Existing Whop subscription rows are retained as historical data but do not grant Paddle-backed entitlements; migrate active customers through Paddle before deploying this release.

## [2.1.0] - 2026-08-05

### Added

- Added image-generated dark X and LinkedIn profile headers built around the real OpenPost workspace and a restrained OpenPost pen mark.
- Added nine image-generated dark X header concepts spanning cinematic, typographic, real-world, graphic, sculptural, layered, spatial, and human brand directions.
- Added release planning, exact local release checks, candidate and production status reporting, a public running-version endpoint, immutable SHA image smoke tests, and configuration-only startup validation.

### Changed

- Keep Accounts beside Settings in the expanded workspace sidebar navigation instead of using a separate footer row.
- Allowed instance administrators to override allowlisted environment-backed configuration values with encrypted database settings, with clear pending and active override labels and a one-click return to the environment value.
- Migrated the JavaScript workspace, Devenv commands, Docker build, CI, release packaging, Android build, and contributor documentation from pnpm to Bun with a committed text lockfile and age-gated dependency installs.
- Changed releases to run the full matrix in parallel on `main`, publish one immutable tested image, and promote that same image on tags instead of repeating tag-time checks and builds.
- Changed production deployment to accept a signed revision, tag, and digest, validate the candidate against production configuration, verify the running revision, and restore the previous image automatically when startup or readiness fails.
- Development backend runs, tests, vulnerability scans, and lint now use a filesystem-backed frontend build tag; only production builds embed frontend assets and use a disposable Go build cache.

### Fixed

- Made production-image smoke tests use an isolated Docker volume so the non-root server can create its database on Linux runners, and print container logs when startup exits early.
- Kept the desktop platform menu at its intended wide layout by overriding the shared navigation content width with component-scoped CSS.
- Updated marketing browser coverage to verify the publishing-activity proof that replaced the previous proof-card copy.
- Fixed profile-picture uploads to S3-compatible storage by sending small objects with an explicit size and a seekable body. The uploader now shows the server's real error instead of Uppy's generic network warning.
- Stabilized Video Editor release checks with deterministic, fully encoded WebM fixtures for analysis imports and switched recording segments.
- Kept release checks reproducible on fresh Linux runners by installing their pinned browser and media-fixture dependencies, preserving executable script modes, and bounding the fully parallel app browser suite to two workers.
- Added a daily, configurable 4 GiB safety cap for the repository-local Go build cache and removed forced Go test-cache invalidation that made repeated checks slower without addressing embedded-asset growth.
- Updated vulnerable Bun resolutions and made the security gate reject every new runtime advisory while documenting the remaining upstream-only development-tool exceptions.
- Made release checks fail before long-running work when disk, Docker responsiveness and memory, GitHub access, deployment secrets, or production readiness are unavailable; reclaim and bound unused local BuildKit cache when disk is tight; excluded dependencies, Devenv state, prior embeds, generated Android assets, and local media from Docker build contexts; isolated browser-suite servers from stale local processes; and restored the original changelog when local release verification fails.

## [2.0.2] - 2026-08-04

### Fixed

- Made repost sweep scheduling idempotent when a pending sweep already exists, so restarts do not fail on the queue's uniqueness guard.

## [2.0.1] - 2026-08-04

### Fixed

- Included the documentation catalog and social-image package in the Docker frontend build context, and raised the builder heap to match the production frontend gate, so release images can generate synchronized assets and complete the bundle.

## [2.0.0] - 2026-08-04

### Added

- Added tag-based Media organization with many tags per file, multi-tag and Untagged filters, image, video, and audio type filters, sorting, drag-and-drop upload, bulk tag assignment, and the same controls in media pickers and both editors. New uploads remain untagged unless the user explicitly uploads into an active tag.
- Added a ready-to-use OpenPost social kit with X and LinkedIn banners, profile images, post formats, a five-slide carousel, story layouts, blank templates, campaign copy, and accessible alt text.
- Added declarative route-specific Open Graph and X card images for every marketing and documentation page, rendered on demand by a versioned Cloudflare Pages image endpoint instead of stored per-page files.
- Added per-event in-app and email notification settings for publishing outcomes, account attention, conversations, failed replies, and workspace invitations, with durable deduplicated email delivery through the configured SMTP, Resend, or Cloudflare provider.
- Added durable native auto repost rules for X, Mastodon, Bluesky, and LinkedIn, with source and target account selection, delays, evaluation windows, minimum likes/comments/reposts/views, all-or-any gates, plateau checks, per-post inherit/off/custom overrides, and revocable cross-workspace target grants.

### Changed

- Renamed Studio and Video Studio to OpenPost Image Editor and OpenPost Video Editor across product copy, source names, configuration, APIs, assets, and canonical URLs. Existing `/studio` and `/video-studio` links redirect to the matching editor route.
- Changed the editor API paths from `/api/v1/studio` and `/api/v1/video-studio` to `/api/v1/image-editor` and `/api/v1/video-editor`. API clients must update these paths. Existing editor environment variables remain temporary read aliases, and migration 063 converts stored editor settings, media provenance, project modes, Creator plan settings, checkout attempts, and subscriptions to their new canonical names.
- Reworked the marketing navigation with a logo-led platform menu and replaced the footer activity grid with a compact single-row publishing pulse.
- Added local Git-ignored Postiz and Shoutrrr reference checkouts and contributor guidance to consult their current scheduler implementations when designing related features.

## [1.52.1] - 2026-08-04

### Fixed

- Improved app E2E coverage reliability by aligning onboarding/register assertions to the active checkout flow, hardening the custom Mastodon connection path, and stabilizing media/communications test fixtures for deterministic execution.

## [1.52.0] - 2026-08-04

### Added

- Added an OpenPost-owned embedded Whop checkout with monthly and annual plan selection, exact card-required 14-day trial terms, signed webhook reconciliation, local checkout-attempt mapping, and Whop membership management links.
- Added all Whop billing credentials and plan IDs to the encrypted instance-admin Configuration screen, with write-only secrets, environment precedence, and restart status.
- Added a guided first-account connection flow with OAuth trust details, a three-step activation cue, and a one-time reduced-motion-aware confetti and success-sound celebration.

### Changed

- Rebuilt Full Studio around a CapCut-style four-zone workspace with a dominant canvas, grouped creation tools, selection-specific inspector tabs, concise action-first copy, consistent panel gutters, a draggable multi-track timeline, and direct seeking on the timeline ruler instead of a separate progress slider.
- Replaced Polar billing with Whop across the backend, frontend, CLI, generated contracts, configuration, legal copy, and operator documentation. Cloud operators must configure the Whop API key, account, product, webhook secret, checkout return URL, and all ten monthly and annual plan IDs before upgrading.
- Changed managed pricing to USD-first plans: Starter $15/month or $150/year, Founder $25/$250, Pro $49/$490, Team $99/$990, and Agency $199/$1,990, each with a card-required 14-day trial.
- Simplified registration and workspace onboarding, moved plan payment into the OpenPost checkout screen, and removed the username and workspace-name decisions from the critical path.
- Reworked the marketing homepage, pricing page, navigation, product metadata, and signup proof around the managed product and interactive demo; self-hosting remains available through documentation and footer links instead of the primary conversion path.
- Repositioned OpenPost as the all-in-one content team for solo founders, centered on turning company work into content and publishing it everywhere rather than competing as another scheduler.

### Removed

- Removed the Polar configuration and compatibility path. Migration 060 replaces the unused hosted billing tables with the Whop membership and checkout schema.

## [1.51.2] - 2026-08-03

### Fixed

- Updated vulnerable transitive `brace-expansion` and `postcss` releases used by production dependency paths.

## [1.51.1] - 2026-08-03

### Fixed

- Updated the marketing browser contract to match the rebuilt homepage title on desktop and mobile.

## [1.51.0] - 2026-08-03

### Added

- Added an instance-admin Configuration screen for optional account, email, authentication, feature, provider behavior, and provider-app settings, with encrypted database values, write-only secrets, environment precedence, validation, fallback controls, and explicit restart status.
- Added six-digit email confirmation for email-and-password registration with provider-neutral SMTP, Resend, and Cloudflare Email Service delivery, plus resend throttling, attempt limits, expiry, and one-time use.
- Added first-party Google sign-in and explicit Google account linking through account security settings without unsafe email-based auto-linking.
- Added required unique usernames and opt-in public publishing profiles with yearly activity, lifetime and peak post counts, current and longest streaks, and top platform and workspace summaries.
- Added a complete touch editor for Video Studio phones with a compact timeline, bottom tool dock, contextual inspector sheets, and local export on capable browsers.
- Added configurable focus zooms, camera crop and presentation controls, reusable color-effect looks, batch transcript-word removal, and recording layout selection before capture.
- Added a reproducible one-hour 1080p60 Video Studio benchmark covering import, random seeks, playback rendering, request coalescing, proxy use, and decoder bounds.

### Changed

- Made email provider credentials optional at startup so administrators can configure delivery after installation; instances that require verification still block password registration until a transport is ready.
- Made direct and file-backed environment provider apps authoritative over matching administrator-managed database rows.
- Rebuilt the marketing homepage around the real OpenPost workflow and product surfaces, with scroll reveals, publishing-activity cells, and a shared animated footer used across marketing pages.
- Moved Quick Cut packet analysis, combined or per-section stream-copy export, and preview-proxy encoding off the UI thread; fast exports now stream directly to a selected file, preserve every supported audio track and source metadata, and reject tracks that cannot be preserved instead of dropping them.
- Made long-source artifact work staged and event-driven, with indexing, waveform, thumbnail, and proxy progress; serialized heavy work; storage preflight; cancellation, retry, proxy removal, and phase-level restart recovery.
- Added continuous recording storage-headroom checks and camera or microphone device-loss recovery, including automatic safe stop before browser storage is exhausted.

### Fixed

- Kept Post/Thread drafts open to multiple media attachments, then blocked publishing only for destinations whose current media rules reject the draft, refreshed Threads and LinkedIn multi-image limits, and honored each Mastodon instance's media count and MOV support.
- Kept hosted subscription fallback scoped to subscribed organizations the user owns or administers, so membership in another customer's organization cannot raise entitlements for an unrelated workspace.
- Batched large media cleanup jobs at the worker limit, removed workspace-scoped notifications during deletion, and hid the delete action from workspace editors and viewers.
- Kept visual overlays, detached audio, captions, markers, source offsets, fades, and animation keyframes aligned when Full Studio ripple-deletes clips, transcript cues, filler words, or silent sections.
- Fixed Quick Cut stream-copy export by preserving a compatible source container and supplying the packet reservation metadata required for MP4 fast start.
- Kept Quick Cut source boundaries on exact verified packet timestamps without project-frame rounding, and routed non-keyframe cuts to an explicit precise render instead of presenting them as lossless.
- Switched ordinary playback to the browser's native hardware video path while retaining exact worker-rendered paused frames, prevented slow long-source frames from repeatedly reopening the preview decoder, kept editor shortcuts out of sliders and form controls, and cleared stale transcript-word selections after caption replacement.
- Preserved OAuth callback errors through legacy account redirects and returned successful and failed connections to the embedded Accounts settings page.

## [1.50.1] - 2026-08-03

### Fixed

- Fixed the sidebar Accounts active state comparison failing type checks in the shared marketing component tree.

## [1.50.0] - 2026-08-03

### Added

- Added a Delete workspace action in workspace general settings that removes the workspace, its members, posts, publications, accounts, media, schedules, prompts, and analytics, with media cleanup queued in the background.
- Added an Accounts entry to the sidebar that opens the settings accounts page.

### Changed

- Wrapped the accessible data table in analytics trend charts in a visually hidden container so it stays a screen-reader-only table.
- Hid the studio color picker screen eyedropper in browsers that do not support the EyeDropper API.

## [1.49.1] - 2026-08-03

### Fixed

- Fixed Quick Cut source analysis failing before keyframes could be indexed, which left Fast export disabled, and suppressed secondary writable-stream cleanup errors during background artifact generation.
- Fixed new workspaces using Sunday instead of the declared Monday calendar default and made rolling calendar coverage stable on week-start boundary days.

## [1.49.0] - 2026-08-02

### Added

- Added a Quick Cut workflow for single-source edits with source-scale kept sections, keyframe snapping, and local MP4 or WebM stream-copy export without video transcoding.
- Added one-click smooth zoom presets, word-level transcript ripple deletion, resizable timeline height, and camera recording layouts for circle, rounded, portrait, side-by-side, and full-frame compositions.

### Changed

- Reworked Video Studio into a dark, desktop editing workbench with an explicit Quick Cut or Full Studio choice, frame-coalesced timeline gestures, prioritized preview-proxy generation, and a two-hour project limit for long 1080p and 60 fps footage.

## [1.48.2] - 2026-08-01

### Fixed

- Removed the abandoned duplicate changelog section from the failed v1.48.0 release attempt.

## [1.48.1] - 2026-08-01

### Changed

- Moved connected social accounts into Settings as a first-class workspace category and redirected legacy account links into the new location.

### Fixed

- Updated browser coverage for the Settings-owned Accounts destination.

## [1.47.1] - 2026-08-01

### Fixed

- Kept error toasts open until dismissed or retried and made every notification toast dismissible, and raised the workspace color picker to a touch-friendly height on small screens.
- Updated end-to-end coverage to the sonner notification surface and hardened the Studio shape-menu assertion against the mounted menubar menu.

## [1.47.0] - 2026-08-01

### Added

- Added a reusable workspace color setting and applied it to workspace menus and calendar surfaces.

### Changed

- Reorganized settings around workspace, organization, and personal ownership, with social accounts and members under the workspace and plan usage and SSO under the organization.

### Fixed

- Warned before discarding meaningful unsaved settings, exposed instance administration from Social Accounts, kept the sidebar planner mounted between Engagement and Messages, and prevented stale Studio preview work from replacing a newly saved design thumbnail.
- Kept new workspaces in the owner's active subscribed organization, recovered existing owner-created workspaces that were split from that subscription, and aggregated hosted X API costs across the billed organization.

## [1.46.1] - 2026-07-31

### Fixed

- Fixed feedback submission failing with a 503 on Postgres: the rate-limiter upsert referenced `request_count` unqualified inside `ON CONFLICT DO UPDATE`, which Postgres rejects as ambiguous when the table is aliased by the query builder. Qualifying the references restores feedback delivery, and a Postgres-gated regression test covers the rate limiter path.

## [1.46.0] - 2026-07-31

### Added

- Expanded writing prompts with a full example post for every built-in prompt, plus 30 new founder post prompts (Building in Public, Founder Story, Industry Commentary, Team & Culture, Lessons & Frameworks, and Engagement Starters categories) with ready-to-publish examples.
- Applying a writing prompt now fills the text-and-thread composer with the prompt's full example, and confirms with a dialog before replacing content the user already wrote. The composer's inspiration card shows the example and an Apply example button.
- Custom writing prompts can now include an optional example post that is inserted into the composer when applied.

## [1.45.0] - 2026-07-30

### Added

- Added workspace creation from the desktop and mobile workspace switchers, with a focused name dialog that refreshes the workspace list and selects the new workspace immediately.
- Added anonymous, cookie-free Umami analytics to the public marketing and documentation sites while keeping the authenticated application untracked.
- Added the official OpenPost Discord community to the marketing navigation and footer, documentation navigation, and repository overview.

### Fixed

- Allowed canonical composer source and first-segment URLs to satisfy link-profile capability requirements across providers while preserving unrelated validation and provider-availability errors.

## [1.44.4] - 2026-07-30

### Fixed

- Added the missing `packages/video-project/` workspace package to the Docker build context so the frontend can resolve `@openpost/video-project` during containerized builds.
- Added the Paraglide i18n Vite plugin to the marketing-site build so shared frontend components can resolve `$lib/paraglide/messages` at build time.

## [1.44.3] - 2026-07-30

### Fixed

- Retried transient Cachix installation failures in CI and release workflows without disabling the shared Devenv cache.

## [1.44.2] - 2026-07-30

### Fixed

- Allowed functional software WebGL2 rendering for Video Studio and aligned release browser tests with the current settings, calendar, and private-beta UI contracts.

## [1.44.1] - 2026-07-30

### Fixed

- Updated the public post-preview browser test to follow the new accessible preview-options sheet on desktop and mobile.

## [1.44.0] - 2026-07-30

### Added

- Added a dedicated instance-admin Users table with plan, access, activity, and content details, plus audited five-minute, one-use links for opening a non-admin user's session in a private browser window.
- Added a live month-and-year label to the rolling sidebar mini-calendar so its position stays clear while scrolling.
- Added OpenPost Video Studio: a local-first browser editor and recorder with a guided timeline, four social format variants, local captions and cleanup suggestions, crash recovery, incremental MP4/WebM export, optional cloud projects and checkpoints, stock photo/video search, and rendition-aware composer handoff.

### Changed

- Kept Video Studio private by default while hardening its strict project schema, bounded three-decoder WebGL2 preview, exact codec preflight, streamed source/model/export storage, resumable model downloads, recording manifests, workspace-only sync planning, brand-kit styles, and checked-in CC0 audio pack.
- Reused keyframe-aware WebCodecs decode sessions across sequential Video Studio frames, generated 720p proxies only for demanding sources, adapted playback quality without lowering paused frames, and moved export UX into a focused editor component.
- Shared attributed Pexels, Unsplash, and Pixabay photo search with the existing image Studio, including durable guest imports and local-project recovery.
- Reworked the desktop month calendar into a fixed six-week grid with compact post rows and a complete day drawer for dense dates.
- Rebuilt application and free-tool previews with richer destination data, destination-specific desktop and mobile website chrome, and full-page shells for posts, threads, images, videos, Stories, Reels, Shorts, photo posts, polls, cards, and documents across all ten supported platforms; moved optional free-tool controls into a drawer so the live preview stays full-size.
- Rewrote marketing, comparisons, free tools, user docs, platform guides, and app messages in plain language, and aligned them with the current posting, analytics, comments, inbox, Studio, and automation features.

### Fixed

- Prevented cancelled native save pickers from being mistaken for export failures, completed local VAD requests instead of leaving them busy, kept promoted recording files after manifest cleanup, recovered recordings only through verified decodable chunks, and treated narrow pointer-based desktops as the full compact editor.
- Replaced the oversized native sidebar mini-calendar scrollbar with a slimmer treatment and kept date numbers behind its sticky weekday header while scrolling.
- Kept the expanding text-and-thread editor free of an internal scrollbar while preserving the shared Textarea primitive.
- Let token-only standalone preview windows load without an authentication redirect while keeping preview content off the URL and inside the random same-origin channel.

## [1.43.2] - 2026-07-29

### Fixed

- Restored hosted X publishing on PostgreSQL by making provider-cost reservation upserts unambiguous, and retried transient Threads error code 24 after container creation.

## [1.43.1] - 2026-07-29

### Fixed

- Kept the public changelog browser gate aligned with the latest non-empty canonical changelog section instead of one past release note.

## [1.43.0] - 2026-07-28

### Added

- Added an instance-admin overview with 30-day registration and publishing trends plus a paginated user directory.

### Changed

- Moved media retention into General settings and removed its single-control navigation page.
- Replaced the sidebar month calendar with a forward-only rolling planner that starts on the current week, disables earlier days, and loads more future weeks while scrolling.

## [1.42.3] - 2026-07-28

### Fixed

- Restored the background-blending text-and-thread composer and media alt-text editors without abandoning the shared Textarea primitive, and preserved Studio's compact inline layer rename treatment.

## [1.42.2] - 2026-07-28

### Fixed

- Kept the public changelog browser gate valid after release stamping, when version headings include their visible `v` prefix.

## [1.42.1] - 2026-07-28

### Changed

- Rebuilt the marketing desktop navigation with the shared Shadcn-svelte Navigation Menu while keeping the compact mobile navigation.

### Fixed

- Kept the public Studio start page mountable by initializing its shared file-input reference with the component's nullable binding contract.
- Prevented visually hidden shared file inputs from expanding page width in public Studio, Media, brand, and preview-tool upload flows.
- Made the public changelog browser check accept both active Unreleased entries and versioned sections after release stamping.

## [1.42.0] - 2026-07-28

### Added

- Added repository checks that keep visible Svelte form controls on the shared Shadcn-svelte primitives and validate the canonical changelog structure in local, CI, and release gates.

### Changed

- Standardized visible inputs, text areas, selects, checkboxes, and sliders across the application, public Studio, marketing pages, and every free tool on the shared Shadcn-svelte control system.
- Made `CHANGELOG.md` the single source for the public changelog and GitHub release notes, with the production release script promoting `Unreleased` into the new version automatically.

## [1.41.3] - 2026-07-28

### Changed

- Replaced separate YouTube category and playlist search fields with searchable comboboxes, and moved the Studio desktop menus onto the shared shadcn-svelte Menubar.

### Fixed

- Resolved stale LinkedIn rendition profiles from the current media shape so image posts no longer inherit a text-only zero-media limit or reject supported settings, and let Studio object selection begin on the pasteboard.
- Tightened the desktop schedule dialog around its two-month calendar and made the time picker fill the calendar height with the shared styled scroll area.

## [1.28.0 to 1.41.2] - 2026-07-28

This section consolidates the changes shipped between `v1.28.0` and `v1.41.2` before release-time changelog stamping was automated. GitHub releases remain the per-tag record for that historical range.

### Added

- Added destination-aware post previews for all supported social networks, including a live, private preview window from each composer account menu and shared preview rendering in the free public tool.
- Added empty Studio paint layers that can be created above the current selection and used directly by pencil, bucket, or gradient tools.
- Added native OIDC login and organization SSO with PKCE, nonce and browser binding, explicit identity linking and JIT provisioning, action-bound step-up grants, managed onboarding, verified-domain discovery, provider assurance, token policy, RP/back-channel logout, encrypted provider secrets, audit events, break-glass access, and one-time Capacitor handoffs.
- Added a no-account OpenPost Studio at `/studio` with on-device design and image storage, watermark-free export, public starter templates, privacy-safe Umami funnel events, and an explicit path that copies local work into a new or existing workspace.
- Added a client-first video workflow across every video-capable composer and the Media library, with browser-side inspection, MP4 remuxing, H.264/AAC transcoding and compression, precise trimming, draggable aspect-ratio cropping, real upload progress and cancellation, durable server verification, poster generation, and retryable processing.
- Added a cloud-only X request-cost guardrail with durable pre-request reservations, immutable idempotent events only for confirmed successes, separate unresolved exposure, reconciled monthly counters, workspace-visible estimates, and per-workspace safety limits that never gate self-hosted publishing.
- Added a self-hosted instance-admin update status with running build details, cached and bounded stable release checks, validated official release links, and no auto-update path.
- Added LinkedIn Organization Page selection with one-grant multi-account connection, encrypted shared credentials, organization author URNs, and an explicit operator permission gate.
- Added verified Discord webhook accounts with scheduled text, streamed multipart attachments, safe mention defaults, reply references, and deletion.
- Added a durable Engagement workspace, per-user in-app notifications, and an opt-in unified inbox for X, Bluesky, Facebook Pages, Instagram Professional accounts, and Mastodon direct posts.
- Added durable account and publication analytics for X, Mastodon, Bluesky, Threads, Facebook, Instagram, TikTok, and YouTube, with adaptive background collection, explicit permission and support states, provider-specific metrics, history, and a responsive Analytics workspace.
- Added an installable `openpost-cli` agent skill with safe CLI workflows for setup, authoring, media, scheduling, publishing, recovery, and moderation.
- Added CLI commands for provider readiness and capabilities, reusable posting slots, media storage and usage, alt-text updates and deletion, and publication retry and deletion.
- Added reusable image and shape masks, drop and inner shadows, glow presets, curved text paths, and layer blend modes to Studio, with the same rendering in the canvas, saved previews, and exports.
- Added pixel-based rectangle, ellipse, lasso, and color-aware magic selections to Studio, plus persistent hard-edge Pencil and tolerance-aware Paint Bucket tools with selection clipping, brand colors, touch controls, and keyboard shortcuts.
- Added selection-clipped linear, radial, angle, reflected, and diamond gradients to Studio, plus reusable inside, center, and outside borders for visual layers.
- Added non-destructive Eraser and Magic Eraser tools, expanded image color controls and quick looks, and outside borders that follow the visible pixels of transparent images.
- Added transparent, solid, multi-stop gradient, and image page backgrounds to Studio, with opacity controls, responsive previews, and configurable JPEG matte colors.
- Added account-aware LinkedIn member and Organization Page analytics for approved Community Management API applications.
- Added a unified follower trend and publication-level content performance with expandable per-platform results.
- Added direct provider-post links to Engagement, including instance-aware Mastodon and DID-aware Bluesky links.
- Added actionable partial-publish notifications, a safe retry-all-failed-destinations action, token-free in-app workspace invitation acceptance, and X/Mastodon engagement reactions.

### Changed

- Rebuilt the marketing site around a shorter product-led homepage, task-first free tools, role-based pricing, clearer platform and comparison guides, and responsive tables that become readable phone layouts.
- Reused one transient saving and saved indicator across Studio and every composer.
- Made desktop scheduling show two adjacent months, moved engagement collection issues into a provider- and post-specific status menu, and reduced analytics native-post actions to compact external-link controls.
- Reduced app startup and publication-list load with precompressed immutable assets, service-worker caching that fills as routes are visited, video-editor code loaded only when needed, and publication data loaded in a fixed number of queries.
- Added Photoshop-style Studio tool slots, movable pixel-selection borders, textured pencil strokes, and drag-to-place media previews.
- Replaced the remaining native radio inputs with the shared shadcn-svelte radio group and synchronized Studio color editing across Hex, HSL, and RGB.
- Clarified analytics exposure metrics, made follower changes legible with a padded chart range, and kept long connected-account lists within the chart height on desktop.
- Standardized editable Settings pages on one sticky save footer, removed the redundant Brand kit name, and simplified account security with expandable password and data actions.
- Standardized checkbox controls on the shared shadcn-svelte component and moved Analytics trends to the shared shadcn-svelte chart stack.
- Described Instagram Business and Creator, Facebook Pages, TikTok, and YouTube as implemented integrations while keeping live-account verification separate from repository support.
- Added TTF and OTF brand-font uploads alongside WOFF2, simplified brand-asset editing, and reused Studio font and color selectors for brand text styles.
- Applied X text, video-duration, and video-size limits per connected account by reading the authenticated account's subscription tier, with standard limits used when the tier cannot be verified.
- Streamed large local and S3-compatible video uploads with bounded memory and multipart object writes so account-specific X video limits are reachable through the media library.
- Rebuilt Calendar and Activity from the canonical publication inventory, added month and week planning, workspace, platform, and status filters, published history, and scheduled-item rescheduling, and carried selected dates and times into every composer.
- Merged uploads and editable designs into one Media library, moved the workspace Brand kit into Settings, polished Media details with a stable thumbnail-led layout, and removed the product demo link from the profile menu.
- Kept the Settings navigation available while managing social accounts so moving between workspace settings no longer opens a disconnected page.
- Moved CLI and MCP text-post and publication mutations onto the current revision-aware authoring contract, kept linked publications and publish jobs synchronized, and reserved `--profile` for CLI profiles by naming content filters `--content-profile`.
- Reworked Studio around a media-first asset panel, brand-aware color and font pickers, custom sliders, richer shape and crop controls, transient save feedback, native range selection, inline layer naming, hierarchical groups, and contextual layer and design actions.
- Separated Studio object selection from pixel selections, grouped rectangle and ellipse selections, kept Lasso and Magic Select distinct, and split Pencil, fill, and eraser tools into clear groups.
- Moved Studio media selection into a full-height sheet and made media grids add columns as their panels grow.
- Renamed the sidebar Communications destination to Inbox, clarified archived engagement actions, and kept filter changes in place without replacing the page with a loading placeholder.
- Standardized application select controls on the shared shadcn-svelte component.
- Made Engagement post-centered with account/publication filters, reply threading, safe attachment links, edited/deleted state, and durable provider sync health.
- Kept destination customization and reset controls in the account menu, surfaced conflict resolution in the authoring flow, and replaced persistent composer status summaries with transient save feedback beside the destination selector.
- Made Analytics account filters apply to every total and content row, added per-provider metric detail, sorting, native links, stale timing, and capture-window snapshot deduplication.
- Made feedback rate limits durable across restarts and multiple app instances.

### Fixed

- Kept context-menu layer renaming open long enough to edit and submit the new name.
- Restored YouTube category and playlist choices in destination settings, populated native-post links from stored provider IDs and canonical permalinks, loaded persisted TTF brand fonts under their friendly names, and removed the stray Activity tab scrollbar.
- Kept the Studio canvas point beneath the mouse or pinch midpoint fixed while zooming, let pixel selections start or end beyond the image edge, shortened the rounded-shape label, and tightened desktop tool menus.
- Kept organization membership complete when workspace invitations are accepted and backfilled existing workspace members so organization policy, billing, and team views share the same membership boundary.
- Prevented signed-in startup redirects from briefly mounting the login form inside the authenticated application sidebar.
- Fixed Studio color picks falling back to black, first-drag layer movement and Alt duplication, unstable paint erasing, and save validation for erase masks and color adjustments.
- Persisted each Studio design's export format and quality so PNG and WebP selections no longer reset to the preset default after autosave.
- Kept desktop page widths stable when vertical scrollbars appear without narrowing phone drawers, shortened the draft context action, and made Engagement archive, restore, read, and provider-delete actions update without a loading flash or false “Move to inbox” state.
- Used the configured public media or S3/R2 URL consistently for verification and provider publishing, refreshed stale failed checks before validation, and removed duplicate HTTPS errors from destination account menus.
- Made Studio transforms undoable, made Shift-rotation snap stably to 15-degree steps, assigned Space-drag to panning and Alt-drag to duplication, and allowed pasteboard clicks to clear selection.
- Restored native Tab navigation in Studio, exposed shape insertion on desktop and mobile, and made export settings summarize output size, transparency, and destination before rendering.
- Kept the sidebar calendar and full Calendar on one canonical occurrence rule so scheduled and published items appear consistently.
- Loaded the original authenticated Brand asset when a generated thumbnail is unavailable.
- Gave the full frontend validation program enough bounded Node heap to complete the release gate.
- Aligned release browser checks with publication-backed Activity and Calendar loading, the current brand-font picker, and slower Studio export environments.
- Redirected marketing-site documentation paths to the canonical docs site and restored real 404 responses for unknown paths.
- Made Studio layer reordering work with touch drag handles on mobile, corrected one-direction drop placement, and kept keyboard reordering one step at a time.
- Preserved image aspect ratios when Studio media metadata arrives before or after insertion, made stretch the default image fit, and enlarged canvas resize handles for touch.
- Kept every grouped Studio child inside its group stacking slot during initial renders and later canvas syncs so unrelated circles, images, and other layers cannot render between grouped text and shapes.
- Added right-click and long-press actions to Media assets, editable designs, and sidebar drafts, including first-class design favorites and safe design deletion.
- Simplified the Media toolbar by combining counts with storage, removing duplicate status controls, reducing the layout switcher, and removing the doubled divider above Workspace navigation.
- Kept Android Studio text editing anchored above the keyboard without refitting the canvas or panning the document, and made long mobile Settings menus scroll within the visible viewport.
- Kept release artifact packaging on the pinned Node, pnpm, and Go toolchains after Devenv preflight so transient Nix store references cannot strand frontend, server, or CLI release assets.
- Kept Brand kit text fields and color controls mounted while their values change so keyboard focus, selection, and color-picker state no longer reset during editing.
- Kept resized Studio images flush with their frames by preserving source-pixel geometry during Fabric transforms, and kept canvas selection synchronized after document updates.
- Applied hidden and locked Studio group state to every descendant during incremental canvas updates, and recomputed cover/contain image geometry after frame aspect-ratio changes so the editor matches saved previews and exports.
- Kept the text-and-thread composer's compatibility draft in sync when normalized publications are created or edited through REST and MCP, including an upgrade backfill for existing publications.
- Kept MCP source-text updates synchronized with the linked text-and-thread editor row so agent edits reopen with the current content and revision.
- Routed uploads through the storage mode advertised by the server instead of probing an unsupported direct-upload endpoint, and raised the bounded frontend build heap to the verified bundle minimum.
- Preserved analytics and engagement continuity when OAuth accounts are reconnected, including historical renditions linked to duplicate inactive account rows.
- Removed content performance for posts that providers report as deleted or unavailable, while keeping the canonical OpenPost publication history.
- Removed generic provider quota caveats from the composer when there is no actionable account problem.
- Kept Studio export confirmation ahead of late autosave announcements and aligned end-to-end select interactions with the shared shadcn-svelte control.
- Removed the unused draft `force` request field so conflict overwrite always uses a current revision compare-and-set, and preserved engagement read/archive state across provider edits and deletions.
- Preserved X reaction state across provider syncs, exposed the inverse reaction action immediately, and enforced workspace-scoped token boundaries when accepting invitations.
- Kept direct video upload completion idempotent while analysis runs, and allowed later manual publication retries to report a fresh result without duplicating automatic-attempt alerts.

## [1.27.9] - 2026-07-25

### Added

- Added a tested SemVer release calculator that maps Conventional Commit impact to patch, minor, and major versions.
- Added a Star History link and current-star entry point to the repository overview.
- Added release and versioning documentation, including the corrected version-line rationale and immutable-tag failure policy.
- Added an authenticated, operator-configured feedback form for bugs, ideas, and questions with explicit recipients, separately optional screenshot and diagnostics previews, strict privacy limits, durable delivery jobs, and a support fallback when disabled.
- Added stable per-destination publishing failure categories, safe provider codes and retry times, direct recovery actions, manual target retry, and partial-outcome details in Activity.
- Added OpenPost Studio with versioned multi-page designs, original starter templates, brand kits and WOFF2 fonts, mobile editing, autosave recovery, client-side background removal, camera capture, export, and composer return.
- Rebuilt Media around reusable assets, designs, templates, brand resources, collections, tags, provenance, richer filtering, and one shared Library/Upload/Camera/Create picker.
- Added normalized publication and rendition segments, provider-qualified output profiles, account capability resolution, scoped destination settings, and paginated account option searches.
- Added authenticated, account-specific publishing options so composer fields can load live provider data such as YouTube playlists and regional video categories.
- Added server-enforced `mcp:read` access for inspection-only agent connections, with mutation tools hidden and mutation attempts rejected at runtime.
- Rebuilt the public platform and comparison guides and added six in-browser tools for character counting, post previews, thread splitting, handle checks, LinkedIn formatting, and timezone-aware posting plans.
- Added email password recovery, authenticated password changes, account JSON exports, and permanent account deletion with billing, administration, shared-ownership, durable storage-cleanup, and re-authentication safeguards.
- Added versioned Terms of Service and Privacy Policy acceptance for hosted registration, with public legal pages and an operator support contact.
- Added Go and production-JavaScript vulnerability scans to CI and release preflight.
- Added database restore-drill tooling, hosted restore evidence, versioned media snapshots, and declarative daily backup and weekly restore verification for the hosted service.

### Changed

- Corrected the current stable line from `v1.1.22` to `v1.27.9` after replaying published release cohorts under SemVer. The previous code state maps to `v1.27.7`; the `v1.27.8` correction tag failed preflight before publication or deployment, so this release fixes forward. Historical tags remain unchanged.
- Simplified the README around product purpose, supported platforms, setup, automation, and maintained documentation, and removed duplicated or stale repository details.
- Consolidated CLI documentation in the maintained docs site and refreshed contributor, frontend, provider, upgrade, and release guidance against current code.
- Redesigned the mobile app shell and composer with a safe-area-aware More menu, compact post controls, circular rendition targets, and always-visible touch actions for media and thread editing.
- Made linked worktrees share the primary checkout's Go and pnpm caches, added a development doctor, installed pinned Chromium during setup, and made local browser suites use that reproducible runtime by default.
- Made every active composer save revision-aware and atomic across source content, thread parts, media, destinations, overrides, segments, and settings, with serialized autosave and explicit conflict recovery.
- Named the restored default authoring surface the text-and-thread composer to reflect its role as the fast path for Post and Thread.
- Simplified the Media hub and picker, replaced blank design cards with source previews, curated the starter templates, and rebuilt the mobile Brand editor.
- Kept one intent and capability model across composer flows while restoring the text-and-thread authoring surface.
- Stopped publishing Intel macOS CLI and MCP release binaries; macOS release assets now target Apple Silicon only.
- Moved destination-specific composer settings into account cog dialogs in the Publish to menu, with structured tag, category, and playlist controls for YouTube.
- Rewrote the landing, pricing, security, open-source, changelog, platform, comparison, and tools pages around current product behavior, and refreshed the canonical composer, accounts, media, and settings screenshots.
- Restored the OpenPost composer screenshot as the product-demo preview while keeping the recorded video behind the play action.
- Updated the project to Go 1.26.5 and current patched `x/image`, `x/net`, `x/text`, and `cookie` dependencies.
- Replaced broad provider maturity labels with implemented and preview statuses that state provider approval, quota, public-media, and live-account verification constraints.
- Added the recorded product demo to the public landing page, app profile menu, user docs, and repository overview.
- Consolidated account selection and per-account content customization into one icon-based composer menu across every post format.
- Simplified the calendar day drawer with shorter copy, tighter previews, and destination icons instead of platform names.
- Gave the public landing-page hero a warmer, shorter headline and removed the placeholder testimonial wall.
- Reworked the README around the current app, automation, deployment, and per-provider publishing capabilities.
- Unified authenticated page headers, section hierarchy, empty/error feedback, toasts, destructive confirmations, and content-shaped loading placeholders behind shared responsive components.
- Standardized compact desktop controls and 44-pixel portrait touch targets across shared buttons, selects, tabs, composer actions, and mobile navigation.
- Made the contextual sidebar brand and New post action exchange with a restrained push transition, including an instant reduced-motion fallback.
- Removed disconnected composer/comment prototypes and consolidated duplicate workspace bootstrap, standalone-page, and loading styles.
- Loaded Settings subsystems only when their section is opened instead of eagerly requesting every security, developer, team, billing, and schedule resource.
- Made MCP post scheduling accept atomic destination-specific renditions and made status/list readback authoritative for rendition content and media; the CLI can inspect renditions and replace or clear source media on post updates.
- Added restrained, optional interface sounds for publishing and media-upload outcomes, with a persistent mute control in the profile menu.
- Collapsed Mastodon connection choices into one consistent provider card that asks for the server address in a focused dialog.
- Replaced generic Instagram, Facebook, YouTube, and TikTok glyphs with their actual brand marks throughout the app.
- Restored a desktop planning sidebar with a compact schedule calendar, one-click autosaved draft resumption, and always-visible workspace navigation while preserving the mobile bottom navigation and collapsed icon rail.
- Reworked the authenticated app around persistent primary navigation, a focused Posts area, intent-based composer formats, clearer content customization language, compact social accounts, day drawers, and task-specific settings pages on desktop and mobile.
- Relicensed OpenPost from MIT to AGPL-3.0-only and restored clear open-source positioning across the project, marketing site, documentation, and authenticated app.
- Made the project-owned Devenv/direnv workflow durable across NAS/Hermes reboots with a committed environment lock, repo-local caches, frozen installs, non-destructive dotenv setup, explicit command gates, a tracked fast pre-push lint gate, and no shell execution of dotenv data.
- Documented the intended web, CLI, MCP, and HTTP API surface boundaries, corrected stale marketing automation examples, scoped heavy uploader styles to the uploader itself, and lazy-loaded the documentation API explorer outside its dedicated route.
- Added mixed-media carousel publishing for Threads and aligned public-media constraints with the publishing modes supported by Threads, Facebook, Instagram, and TikTok.
- Collapsed the MCP model-facing catalog from 24 operation descriptors to four compact tools (`search`, guaranteed read-only `query`, mutation-only `execute`, and the scheduler widget), with on-demand schema discovery, server-enforced safety routing, and compatibility for cached direct operation calls.
- Pointed marketing self-hosting CTAs at the dedicated self-hosting docs and exposed user/developer docs links separately.
- Split the docs sidebar into user, self-hosting, and development navigation groups with cleaner section labels.
- Corrected stale CLI/config/provider/settings/production-readiness docs so the documented automation env vars, file-backed config behavior, provider-app management paths, MCP setup/tool lists, callback URL guidance, frontend route docs, README/platform lists, homepage/media/scheduling/thread wording, provider capability notes, binary install steps, and cloud-readiness status match the current codebase.
- Added Windows amd64 server binary release support and documented Windows single-binary setup.
- Removed social media sets from the app, API, CLI, MCP tools, and docs; posting schedules now resolve at the workspace/account level with a migration that drops the legacy set tables.
- Updated CLI and MCP publication workflows for current post types, explicit account targeting, media roles, YouTube title/description/privacy, TikTok settings, and publication schedule/publish actions.
- Included the CLI in the repository's normal build, lint, test, and verification gates.
- Brought CLI and MCP format-first workflows to parity with the app by adding publication reads/updates, rendition replacement, explicit rendition replies, and provider comment reply/hide/delete actions.

### Fixed

- Made the documentation link check validate the generated `/openapi.json` route against its tracked source in clean CI checkouts.
- Fixed the scheduling dialog so its title and actions remain reachable while scrolling on mobile browsers.
- Aligned the product platform declaration with the responsive web app and Capacitor Android wrapper already shipped from the shared frontend.
- Rebuilt Studio editing around stable in-place canvas updates, serialized autosaves, reliable inline text persistence, current previews, correct Back navigation, resizable desktop panels, and an inspector that stays within the viewport.
- Scoped sidebar planner hover states to the exact calendar link or draft row so unrelated icons keep their color and only the active draft reveals its delete action.
- Restored the Schedule split button so its side action schedules the next free slot, or submits the selected date and time when one is already set.
- Routed linked Post and Thread publications back to the text-and-thread composer, removed their duplicate sidebar entries, and added quick draft deletion from the draft list.
- Resolved empty media-first drafts against their chosen Story or video format, and collapsed their shared media requirement into one clear composer warning instead of marking every destination as incompatible.
- Let the desktop draft list use and scroll through all available space above the fixed Workspace actions.
- Prevented repeated destination validation issues from crashing the Video and Short video composers and leaving their loading skeleton visible.
- Prevented focused publication drafts from reusing client placeholder segment IDs, remapped destination segments to server-owned IDs, and stopped exposing raw database errors when creation fails.
- Unified publish, delete, scheduling, and validation controls across both composer styles; restored deletion for Story and video drafts; and replaced the focused media prompt with a larger native drop zone.
- Captured feedback screenshots without the feedback dialog's dark, blurred backdrop.
- Kept generated embedded frontend output out of version control.
- Updated `brace-expansion` to its patched release after a new production dependency advisory.
- Stopped permanent validation, authentication, permission, billing, and duplicate-content failures from consuming generic job retries while preserving bounded retries and uploaded-media state for transient failures.
- Updated SvelteKit, PostCSS, and node-tar to patched releases after new production dependency advisories.
- Kept generic provider quota caveats from marking connected accounts as needing attention in the composer.
- Stopped unavailable X settings from requesting unsupported account-option endpoints and replaced their empty controls with concise availability details.
- Restored the compact Post and Thread controls, drag-and-drop editing, automatic drafts, full schedule picker, and next-queue action; made polls optional and removable; added an optional link field; preserved scoped destination settings through text-and-thread composer saves; accepted exact local ISO schedule input; and kept mobile media actions at 44px.
- Restored publication autosave, safe workspace switching, next-slot scheduling, legacy draft redirects, and canonical publication drafts in the planner after the composer update.
- Preserved segment and destination state through legacy draft migration and retries, and aligned X, Meta, LinkedIn, Mastodon, Bluesky, YouTube, and TikTok request payloads with their declared setting contracts.
- Sent the YouTube synthetic-media disclosure selected in composer settings with the video upload metadata.
- Prevented YouTube accounts from being selected for text, thread, link, image, carousel, or Story posts; YouTube remains available for Shorts and video uploads.
- Displayed connected account handles with exactly one `@` prefix, including YouTube handles that already include it.
- Clarified temporary account-selection deadlines, made empty Facebook and Instagram account results explain the Page requirements, and stopped requesting unused Instagram and TikTok permissions.
- Gave production frontend builds enough bounded Node heap to finish static asset generation on release runners.
- Loaded the embedded product video only after the tour opens and removed it again when the dialog closes.
- Kept keyboard focus inside the product-video dialog and returned it to the play control when the dialog closes.
- Aligned the Starter, Creator, and Pro seat entitlements with the public pricing catalog.
- Matched provider media validation and support copy to the implemented publishing paths.
- Corrected stale security and posting-schedule field descriptions.
- Kept legal acceptance copy in a natural inline reading flow on account review and registration screens instead of splitting each phrase into a separate flex column.
- Kept contract checks valid in clean CI checkouts by excluding ignored documentation build copies from tracked-file freshness checks.
- Made MCP tool discovery and execution agent-safe and protocol-correct with complete parameter documentation and examples, runtime input/output schema enforcement, refusal for out-of-scope searches, standard stdio framing, protocol-version forwarding, origin and request guards, and actionable scope errors.
- Kept password-reset responses enumeration-safe, reset all sessions after recovery, preserved only the current session after a password change, excluded shared workspace content from personal exports, and transferred shared organization ownership safely during deletion.
- Made custom composer destinations visible from the account picker, aligned selection marks with the shared checkbox style, and confirmed destructive custom-content resets and removals.
- Simplified the composer destination menu with a quieter icon summary, compact account rows, and one contextual menu for per-account content actions.
- Kept REST and MCP publication scheduling atomic and future-only, preserved reply/job history during reschedules, and made schedule clearing return publications and renditions to draft without erasing unrelated fields.
- Made built-in prompt seeding concurrency-safe and idempotent so simultaneous prompt and category requests cannot fail a fresh workspace.
- Enforced workspace-scoped token boundaries on post and calendar reads, and derived default calendar months and UTC bounds from each workspace timezone.
- Interpreted composer schedules, calendar grouping, drag-rescheduling, and date-filtered post queries in the active workspace timezone, including daylight-saving transitions and local-day UTC bounds.
- Separated onboarding and invitation recovery from creation and acceptance, and added portrait-calendar creation for empty dates in the displayed month.
- Kept developer-token and social-account/provider load failures distinct from real empty states, with localized retry controls.
- Kept the calendar in an agenda layout until the content pane is wide enough, replaced its per-cell loading storm with one stable placeholder, and restored a single page-heading scale.
- Made media selection and actions persistently reachable without hover, localized account callback and media workflows, and prevented stale or duplicate media, account, and Settings requests from winning after workspace or filter changes.
- Replaced clipped portrait Settings tabs and posting-schedule grids with a section picker and touch-safe schedule cards, while keeping save feedback above the mobile navigation safe area.
- Restored workspace switching in the mobile More menu, clarified icon-only schedule controls for assistive technology, and revealed desktop media actions on keyboard focus.
- Validated scheduled destination captions independently of publication profiles, kept X scheduling conservatively aligned at 280 characters without a verified premium entitlement, preserved comma-containing CLI media filenames, and kept direct-upload response metadata consistent for new and deduplicated media.
- Opened an existing post on its actual destination rendition when every destination is customized, restoring provider-specific character limits and rendition-only media; media upload responses now include the persisted alt text and original filename.
- Unified new and persisted draft composing: the first autosave now establishes the draft URL, draft editing keeps the normal schedule/publish controls, deletion lives in the composer toolbar, and the sidebar brand becomes the contextual New post action away from an empty homepage.
- Unified every composer format under the same compact publishing toolbar, removed duplicate workspace controls, kept the authenticated app shell mounted during navigation, restored the collapsed-sidebar logo, and tightened the Social accounts layout.
- Kept the active Settings section visible in the mobile tab strip, removed repeated section headings, and made status notifications properly announced and dismissible.
- Restored Link, Image, Carousel, and Story to the composer post-type picker, with grouped descriptions that keep all eight formats easy to distinguish on desktop and mobile.
- Documented the required R2 bucket CORS policy for direct browser media uploads.
- Bound MCP OAuth tokens to the MCP resource, protected remote client metadata fetches from SSRF, serialized first-admin bootstrap on PostgreSQL, and moved web sessions from persistent browser storage to revocable HttpOnly cookies.
- Made multi-worker job claims race-safe, kept long-running job locks alive, rejected unknown job types, and indexed due-job polling.
- Batched media-usage analysis and made reference deletion transactional before best-effort blob cleanup so media lists scale without leaving database records pointed at missing files.
- Kept the project Devenv shell evaluable on macOS by only adding the declarative Chromium test runtime on Linux, restoring cross-platform CLI release builds.
- Kept English and Portuguese message catalogs in lockstep with a build-time parity check, aligned PWA/browser colors with the product theme, and added global reduced-motion and coarse-pointer accessibility safeguards.
- Restricted workspace-scoped checkout and billing-portal mutations to workspace administrators.
- Stopped server startup when database schema initialization fails instead of serving against a partially initialized database.
- Allowed cross-origin `PATCH` requests so browser-based update flows work with configured external frontend origins.
- Rejected undocumented MCP operation arguments and surfaced failures to persist MCP tool-call audit records in server logs.
- Enforced workspace roles across mutations so viewers remain read-only, editors can manage publishing content and connected accounts, and workspace configuration stays admin-only.
- Made remote MCP `GET /mcp` return HTTP 405 instead of falling through to SPA HTML, restoring Streamable HTTP compatibility with clients such as Hermes.
- Added the frontend account-selection step for Facebook and Instagram OAuth callbacks so pending page/account choices are completed before showing success.
- Preserved finalized `Location` headers on Meta OAuth callback redirects by setting redirect targets before Huma commits the 307 status.
- Registered persisted and newly added dynamic Mastodon instance adapters with publishing and token refresh so custom instances can publish without manual server restarts.
- Centralized frontend bearer-token access so profile avatar uploads, removal, authentication restoration, and logout stay synchronized with the shared API client.
- Made failed-post activity explain every destination outcome and provider reason, with a credential-safe diagnostic report that users can copy for support.
- Removed redundant healthy-state copy from social account cards, surfaced developer shortcuts and Mastodon servers, widened the desktop sidebar calendar, tightened footer rhythm, and translated the redesigned publishing surfaces in English and Portuguese.

## [1.0.40] - 2026-07-06

### Changed

- Moved the composer post-type picker into the composer control row and made calendar-created posts prefill their schedule date.

### Fixed

- Aligned the composer Schedule/Publish actions with the app button system, made the split-arrow schedule the next free queue slot, and added a per-post random-delay override in the schedule dialog.
- Fixed the fullscreen calendar platform filter, day-level create actions, sidebar fullscreen shortcut, and dark-mode workspace filter styling.
- Updated composer e2e coverage for the post-type selector so release preflight follows the new UI.
- Kept release server-binary jobs out of the full frontend devenv shell after frontend assets are already built.

## [1.0.36] - 2026-07-06

### Changed

- Reworked the text-and-thread composer schedule control into a dialog with natural-language time input, quick picks, timezone context, and the existing calendar/time selector.
- Renamed the default composer mode to Post and kept the mode picker in sync when users add or remove thread posts.

### Fixed

- Detected X Premium long-post limits from account capabilities and metadata instead of relying only on a manual limit profile flag.

## [1.0.34] - 2026-07-06

### Changed

- Made commit and push hooks faster by keeping pre-commit to lightweight checks and trimming pre-push to backend format/lint plus frontend lint.
- Added the format-first publication/rendition publishing model, capability registry, composer, CLI/MCP publication commands, and profile-aware Facebook, Instagram, YouTube, and TikTok publishing paths.
- Added media analysis/public URL validation metadata and provider-readiness diagnostics for format-first publishing.
- Switched YouTube publishing to resumable uploads with retry/resume handling, thumbnail upload, playlist insertion, and post-upload processing-status checks.
- Added X quote-post, poll, reply-setting, paid-partnership, and AI-disclosure publishing settings with validation for mutually exclusive attachment modes.
- Added Mastodon visibility, content-warning, sensitive-media, language, poll, and native scheduling settings with poll/media conflict validation.
- Added Bluesky video capability metadata plus rich-text facets, external link cards, quote posts, quote-with-media embeds, and self-label settings.
- Added LinkedIn document/PDF carousel capability metadata and document upload/publishing support via the LinkedIn Documents API.
- Added TikTok Upload/Inbox video support with `FILE_UPLOAD` initialization and chunk transfer while keeping Direct Post on verified public media URLs.
- Added rendition comment inbox/moderation API routes with opaque OpenPost comment IDs, Facebook/Instagram/LinkedIn/Threads comment adapters, and explicit unsupported-provider responses.
- Added MCP provider-readiness, publication-validation, media-analysis metadata, publication lifecycle, and rendition comment workflows for automation clients.
- Added workspace image URLs and moved workspace-scoped navigation into the workspace switcher menu.
- Added a fullscreen month calendar with workspace/platform filtering, account badges, publication sets, and drag-and-drop rescheduling.
- Replaced the route-level unified composer with a focused old-shell composer picker that defaults to Short text and uses explicit output-role labels for rich publication modes.

### Fixed

- Made provider readiness use the effective registered provider adapters so env-configured X, LinkedIn, and Threads credentials are not reported as missing.
- Fixed Postgres migration normalization for numeric boolean defaults so hosted databases can apply the format-first schema migrations.
- Reworked existing-post editing so posts open in the full composer with explicit save/cancel controls instead of prompt-based rescheduling.
- Made publication rendition saves replace omitted account outputs instead of leaving stale renditions behind.
- Rendered a success page for completed OAuth account callbacks before returning users to Accounts.
- Stopped showing checkout CTAs for other plans when an organization already has an active hosted plan.

## [1.0.30] - 2026-07-03

### Fixed

- Removed the obsolete provider-app admin E2E coverage after the admin UI moved out of the app.

## [1.0.29] - 2026-07-03

### Changed

- Moved shared post scheduling, media validation, thread-draft, and thread cascade helpers out of the post API handler for reuse by MCP and tests.
- Made the account provider catalog UI consume the generated API type instead of maintaining a fallback provider list in the page.
- Extracted composer platform character-limit helpers into a tested compose module.
- Removed the in-app provider-app admin panel and sidebar shortcut so provider credentials stay operator-managed through deployment configuration.
- Removed the redundant schedule label above the sidebar calendar.

### Fixed

- Blocked social account connection attempts before provider redirects when the workspace has no remaining social-account entitlement.
- Corrected the frontend test command in the contributor guide.

## [1.0.28] - 2026-07-03

### Changed

- Replaced the marketing site with a minimal static SvelteKit index that reuses the main app theme and shared UI components.
- Removed the old marketing content routes from the public sitemap.

### Fixed

- Bridged the Paraglide Vite plugin type for the frontend Vite 7 config.
- Kept authenticated sidebar navigation inside the app shell without re-running the full onboarding loading state on every section change.
- Redirected OAuth callback failures back to Accounts with user-safe error messages instead of raw callback JSON pages.
- Encoded LinkedIn OAuth scopes with percent-escaped spaces so LinkedIn does not reject the scope string.
- Reused X OAuth request-token metadata through the callback token exchange so approved X connections can be saved.
- Dropped the legacy one-active-social-account workspace index from older databases.

## [1.0.26] - 2026-07-03

### Changed

- Moved Accounts, Media, Prompts, and Activity into the primary sidebar as workspace content and narrowed the avatar menu to account/session actions.
- Reworked settings entry points so Account, Workspace, Organization, and Instance Admin render as scoped destinations instead of sibling tabs.
- Clarified Mastodon provider app copy so normal users connect by entering an instance domain while manual provider credentials remain an instance-admin fallback.

### Fixed

- Loaded Uppy core, dashboard, webcam, and image editor styles globally so the profile picture picker renders with the expected uploader styling.
- Matched the theme toggle icon color to the rest of the avatar menu icons.

## [1.0.25] - 2026-07-03

### Fixed

- Made Postgres migration normalization use `ADD COLUMN IF NOT EXISTS` so fresh cloud databases created from models can still record column-add migrations cleanly.

## [1.0.24] - 2026-07-03

### Changed

- Aligned OpenPost Cloud plan links, environment examples, docs, and landing-page pricing with the full Starter/Creator/Pro/Team/Agency billing catalog.
- Switched OpenPost Cloud public and in-app pricing from dollar-denominated display to Euro source prices with locale-aware formatting.

### Fixed

- Fixed the pre-push lint hook's tag-push detection and no-devenv fallback directory handling.

## [1.0.23] - 2026-07-01

### Fixed

- Preserved safe same-origin login redirects after authentication so settings deep links survive the authenticated route guard.
- Made the workspace-switcher e2e test match the footer switcher behavior for alphabetically selected workspaces.

## [1.0.22] - 2026-07-01

### Added

- Added organization-backed workspace ownership, team listing APIs, organization-scoped billing routes, and team/agency Polar plan configuration for hosted accounts.
- Added authenticated profile updates and avatar upload/removal endpoints backed by existing media storage.
- Added an Account settings profile UI with Uppy-powered avatar upload/camera capture.

### Changed

- Removed the user-facing Publications surface from the web app, CLI, public API, MCP tools, and docs so drafts/posts plus per-platform renditions remain the canonical workflow.
- Split Settings into Workspace, Account, Organization, and Admin tabs so user-owned and workspace-owned preferences are clearer.
- Clarified user, self-hosting, and developer docs around Settings ownership, provider app management, and organization billing.
- Moved workspace switching into the sidebar footer and clarified Provider Apps settings around Mastodon custom instances and optional provider OAuth key overrides.
- Made billing subscription snapshots organization-scoped while preserving legacy workspace billing metadata for compatibility.

### Fixed

- Replaced raw browser User-Agent strings in active sessions with readable browser/device labels.

## [1.0.21] - 2026-07-01

### Fixed

- Installed Playwright Chromium in local, CI, and release frontend test gates before browser-backed Vitest and E2E checks run.

## [1.0.20] - 2026-07-01

### Fixed

- Fixed backend lint configuration drift between local macOS and Linux release runners by excluding noisy `goconst` findings.

## [1.0.19] - 2026-07-01

### Fixed

- Fixed release preflight backend lint failures in MCP and billing error responses.

## [1.0.18] - 2026-07-01

### Added

- Added `OPENPOST_POLAR_API_BASE_URL` and strict cloud-mode Polar billing config validation for hosted checkout, portal, and webhook readiness.
- Added a production-readiness implementation plan covering OpenPost Cloud, Postgres/S3 drivers, Polar billing, provider readiness, the publication model, MCP/ChatGPT app work, marketing/SEO, and verification.
- Rebuilt `marketing-site/` as a SvelteKit landing page for OpenPost Cloud with an agentic scheduler position, demo slot, pricing direction, platform grid, FAQ, and lower-page open-core trust section.
- Added backend edition, database-driver, and storage-driver configuration primitives, including Postgres Bun driver initialization and S3-compatible storage settings for upcoming cloud storage work.
- Added an S3-compatible media storage driver behind the `BlobStorage` interface for OpenPost Cloud and R2/S3-backed deployments.
- Added an entitlement service contract with self-hosted unlimited defaults and static plan-limit decisions for upcoming Polar billing and quota enforcement.
- Added Playwright smoke coverage for the OpenPost Cloud marketing landing page across desktop and mobile Chrome.
- Added an authenticated `/mcp` JSON-RPC foundation with MCP `initialize`, `tools/list`, and a read-only `list_workspaces` tool backed by existing Bearer JWT/API-token authentication.
- Added monthly `usage_counters` storage plus a usage accounting service for hosted quotas, and enforced the first entitlement boundary on workspace creation while keeping self-hosted defaults unlimited.
- Added media upload quota enforcement for monthly uploaded bytes and total stored media bytes, with successful new uploads recorded into monthly usage counters.
- Added scheduled-post quota enforcement for single posts and threads, with successful scheduled creates recorded into monthly usage counters.
- Added social account connection quota enforcement in the shared account saver used by OAuth and app-password provider flows.
- Added MCP `list_accounts` and `create_draft` tools so authenticated assistants can inspect connected accounts and create workspace-scoped draft posts.
- Added publishing-worker usage accounting for successful published posts and provider publish write calls.
- Added Polar billing webhook configuration, signature verification, idempotent webhook event storage, and local subscription snapshot tables for OpenPost Cloud.
- Added a subscription-backed entitlement service for cloud-mode workspace quotas using local Polar subscription snapshots.
- Added authenticated Polar checkout and customer portal API endpoints for OpenPost Cloud billing.
- Added a workspace billing status API and settings UI summary for current plans and monthly usage.
- Added publishing-worker quota enforcement for monthly published posts and provider write calls.
- Added a Playwright app smoke suite that boots the Go server and verifies the authenticated billing settings surface.
- Added MCP `schedule_post`, `get_post_status`, and `cancel_post` tools with workspace/account validation, scheduled-post quota enforcement, and publish-job queue integration.
- Added MCP `suggest_next_slot` so assistants can pick the next free configured posting slot before scheduling.
- Added an `openpost-mcp` CLI stdio proxy that reuses OpenPost CLI profiles and tokens to connect desktop MCP clients to the authenticated remote `/mcp` endpoint.
- Added MCP `upload_media_from_url` with shared media ingestion, upload quota accounting, dedupe, and private/local-address SSRF protection.
- Added persistent MCP tool-call auditing with user/workspace scope, status, error message, duration, and migration coverage.
- Added an authenticated MCP activity API and settings panel so users can inspect recent assistant/CLI tool calls, failures, durations, and workspace scope.
- Added Apps SDK-facing MCP protected-resource metadata, OAuth scope descriptors, and bearer challenges for ChatGPT/App client account-linking readiness.
- Added dedicated `mcp:full` API-token creation in settings and enforced MCP-compatible token scopes on `/mcp` while preserving existing CLI proxy tokens.
- Added a structured provider app registry that normalizes legacy provider env vars and optional `OPENPOST_PROVIDER_APPS` JSON before building platform adapters.
- Added database-backed provider app registry loading so hosted/operator deployments can keep OAuth app credentials encrypted in `provider_apps` rows while retaining env and JSON bootstrap config.
- Added instance-admin provider app registry APIs for listing, saving, and deleting encrypted provider app credentials without exposing stored secrets.
- Added an instance-admin Settings panel for managing database-backed provider app credentials and restart-required state.
- Added provider-readiness catalog details to `openpost instance diagnostics` support snapshots.
- Added billing plan and usage details to authenticated `openpost instance diagnostics` support snapshots.
- Added `openpost billing status`, `openpost billing checkout`, and `openpost billing portal` for hosted workspace billing flows from the CLI.
- Added an authenticated account-provider discovery endpoint so clients can distinguish configured provider apps from unavailable providers.
- Added provider-discovery rendering on the Accounts page, including unavailable states for provider apps that still need operator configuration.
- Added MCP `list_scheduled_posts` so assistant clients can inspect the upcoming publishing queue before scheduling or canceling posts.
- Added DB-backed dynamic Mastodon app registration so hosted and self-hosted deployments can connect user-supplied Mastodon instances without preconfigured server entries.
- Added Accounts UI support for custom Mastodon instance connection, including OOB exchange persistence and Playwright coverage.
- Added MCP `set_post_renditions` so assistants can write destination-specific post variants for draft and scheduled posts.
- Added MCP `list_drafts`, `update_draft`, and `schedule_draft` so assistant clients can review, revise, and queue existing draft posts without creating duplicates.
- Added MCP client attribution for tool-call activity by storing API-token client ID, name, scope, and token prefix and surfacing the client label in Settings.
- Added MCP OAuth authorization-code + PKCE account linking for ChatGPT-style clients, including authorization-server metadata, browser approval, client metadata redirect validation, and audience-bound MCP tokens.
- Added MCP prompt templates for common agentic scheduling workflows: planning a social post, adapting platform renditions, and reviewing the publishing queue.
- Added Apps SDK-friendly MCP tool invocation metadata and output schemas so ChatGPT-style clients can render progress states and validate structured tool results.
- Added direct browser-to-S3 media upload sessions with pending media reservations, presigned PUT targets, completion finalization, dedupe, and quota accounting.
- Wired web media uploads through direct S3 upload sessions with automatic multipart fallback for local/self-hosted storage.
- Added provider launch-status metadata to account-provider discovery, including Instagram, Facebook, YouTube, and TikTok entries for web, CLI, MCP, and ChatGPT App clients.
- Added MCP `list_provider_catalog` so assistant clients can inspect available, unconfigured, and planned social providers before choosing destinations.
- Added MCP `list_media` plus source `media_ids` support on draft and scheduling tools so assistant clients can reuse existing workspace media or attach uploaded assets to posts.
- Added MCP `ping` and Streamable HTTP notification handling, with `openpost-mcp` suppressing empty stdio frames for accepted notifications.
- Added an MCP Apps scheduler widget resource and `render_scheduler_widget` tool so ChatGPT-style clients can render OpenPost workspaces, accounts, media, providers, drafts, and queue data.
- Added the first Publication model schema foundation with `publications`, `publication_assets`, and optional `posts.publication_id` links for the upcoming source-idea → rendition workflow.
- Added MCP `list_publications` and `create_publication` tools so assistants can work from source ideas and assets before creating platform-specific drafts.
- Added authenticated publication API endpoints for creating, listing, reading, and updating source publications with media attachments.
- Linked source publications to post creation/update, thread creation, CLI API structs, and MCP draft/schedule workflows through `publication_id`.
- Added CLI publication commands plus `--publication` linking for post and thread workflows.
- Added a web Publications page for source ideas, source media, status changes, and handoff into the composer.
- Added user-facing web-app Publications docs that distinguish the UI workflow from CLI and MCP publication workflows.
- Added user-facing MCP docs and reorganized the docs navigation around user docs, self-hosting docs, and developer docs.
- Added a backend OpenAPI generator command so docs builds regenerate the checked-in Huma spec from the same route registrar used by the server.
- Added hosted pricing handoff from landing-page plan CTAs through registration, onboarding, and the app billing checkout flow.
- Added account-specific platform preview cards for Instagram, Facebook, YouTube, and TikTok compose views.
- Added a compact settings section navigator with stable anchors for billing, security, tokens, schedules, and workspace defaults.
- Added server-backed web session tracking with Settings UI revocation and Playwright coverage for active browser sessions.
- Added dedicated docs overview pages that separate user-facing web/CLI/MCP docs, self-hosting operations docs, and developer implementation docs.
- Added marketing SEO pages for free social post tools and publishing tips, including interactive character counting, thread splitting, and platform previews.
- Added a UTM campaign-link builder to the marketing tools page with Playwright coverage for generated tracking URLs.
- Added a source-publication context panel in the composer, including source brief metadata, source reuse, and publication media metadata hydration.
- Added crawlable marketing blog and comparison pages for agentic social media scheduling and publication-first workflows.
- Added static marketing-site `robots.txt` and `sitemap.xml` routes for the landing, tools, and tips pages.
- Added a cloud bootstrap entitlement so hosted users can create one workspace before checkout while paid workspace expansion uses active subscription snapshots.
- Added a database-backed `/api/v1/ready` endpoint for deployment readiness checks while keeping `/api/v1/health` as a liveness probe.
- Added `openpost instance health` for unauthenticated CLI liveness and readiness checks against the active instance.
- Added production-operator checklist coverage for self-hosted storage, cloud Postgres/S3/Polar readiness, provider launch gates, backup restores, and CLI readiness probes.
- Added stricter Apps SDK metadata coverage for the MCP scheduler widget, including standard `_meta.ui` CSP keys, legacy ChatGPT aliases, and model-only render-tool visibility.
- Added Playwright docs E2E coverage that verifies the user-facing, self-hosting, and developer docs entry points stay distinct and reachable.
- Added the docs E2E suite to CI and release preflight gates so docs audience separation stays verified automatically.
- Added the app Playwright E2E suite to CI and release preflight gates for billing, MCP, provider, and publication workflows.
- Added Playwright app E2E coverage for browser registration, first-workspace onboarding, and login redirects.
- Added Playwright app E2E coverage for media-library upload and listing through the local-storage multipart fallback.
- Added Playwright app E2E coverage for composer scheduling through suggested posting slots.
- Added the backend OAuth account-selection foundation for page/channel providers, including encrypted pending selection storage and completion APIs used by Facebook and Instagram plus future YouTube adapters.
- Added a first TikTok adapter slice with OAuth, provider discovery, one-video direct publishing through public HTTPS media URLs, media validation, app UI connection wiring, and provider docs.
- Added a first Facebook Pages adapter slice with Meta OAuth, Page account selection, Page-token saving, text/single-media publishing through public HTTPS media URLs, provider discovery, and docs.
- Added a first Instagram Business adapter slice with Meta OAuth, account selection, image/Reel publishing through public HTTPS media URLs, provider discovery, app UI wiring, and docs.
- Added a first YouTube adapter slice with Google OAuth, channel selection, refresh-token support, private one-video uploads, media validation, provider discovery, app UI wiring, and docs.
- Added destination-scoped provider media-state tracking so publish retries reuse already uploaded provider media without caching expiring public media URLs.
- Added optional workspace-scoped API and MCP OAuth tokens so ChatGPT/App clients, MCP clients, and automation can be limited to a single workspace.
- Added workspace team invitations with copyable accept links, authenticated accept/revoke APIs, Settings team management, and team-member quota enforcement that counts active members plus pending invites.
- Added shared frontend provider-media capability rules with tested composer warnings, size-aware metadata hydration, and provider-limited video labels in the media library.
- Added optional deployment/provider context and a redacted last-100-line log tail to `openpost instance diagnostics` support snapshots.
- Added provider-specific troubleshooting docs and docs E2E coverage for OAuth, permission, media URL, and publishing failure paths.
- Added offset pagination metadata for background jobs, including Activity load-more UI, CLI `jobs list --offset`, backend regression tests, and Playwright coverage.
- Added offset pagination metadata for post lists, including CLI `post list --offset` and backend regression coverage.
- Added release artifacts for the `openpost-mcp` stdio proxy alongside the main `openpost` CLI, with both binaries stamped with the release tag version.
- Added file-backed env var support through `<VARIABLE>_FILE` for cloud secrets, provider JSON bootstrap config, legacy aliases, and deploy-managed secret files.
- Added `--with-mcp` support to the release installer so desktop MCP clients can install `openpost` and `openpost-mcp` together.

### Changed

- Split the original hosted address into dedicated application, documentation, and marketing domains.
- Enabled registrations on hosted instance.
- Updated all documentation links from the original short domain to the public documentation site.
- Added `marketing-site/`, a minimal Astro landing page.
- Moved docs and marketing site deployment from VPS/GitHub Pages to Cloudflare Pages.
- Moved the JavaScript workspace to pnpm workspaces with Turborepo orchestration across the web app, docs site, and marketing site.
- Tightened cloud-mode CORS defaults so hosted deployments allow only `OPENPOST_APP_URL` plus explicit extra origins, while self-hosted installs keep local development and Capacitor defaults.
- Clarified developer and configuration docs so database, jobs, and media storage descriptions distinguish SQLite/local self-host defaults from Postgres/S3 cloud deployments.
- Added concise MCP server instructions during initialization and made the ChatGPT Apps widget render standard `ui/notifications/tool-input` events as well as tool results.
- Split settings-page static data and DTO types into a route-local module, reducing the Svelte page script and removing a mutable `Map` derived value from the posting-schedule grid.

### Fixed

- Made background-job workspace scoping, publish-job cancellation, MCP scheduling cleanup, stale processing-job recovery, and schedule overview date aggregation use database-portable expressions for Postgres-backed cloud deployments.
- Rejected MCP `schedule_post` and `schedule_draft` requests with provider/media combinations that cannot publish, including inherited draft media.
- Rejected scheduled posts and threads with provider/media combinations that cannot publish, while still allowing incomplete drafts to autosave.
- Hardened user-supplied remote URL fetches for dynamic Mastodon registration and MCP media uploads with shared private-address validation and guarded dial-time checks.
- Normalized embedded database migrations for Postgres so cloud deployments do not execute SQLite-only `BLOB`, `DATETIME`, or boolean predicates.
- Made the frontend instance connection check use the database-backed readiness probe instead of accepting liveness-only health responses.
- Return service-unavailable billing API errors for missing Polar server configuration instead of classifying operator setup problems as bad client requests.
- Enforced cloud-mode runtime validation so hosted deployments must boot with Postgres and S3-compatible media storage instead of local SQLite/filesystem defaults.
- Made app Playwright E2E runs start a freshly built Go server by default instead of silently reusing stale local servers.
- Removed duplicate Huma route registration from the Go binary startup path so app E2E runs and production boot no longer panic on repeated operation IDs.
- Wrapped the docs API reference OpenAPI renderer in client-only rendering so VitePress builds no longer emit a nonfatal SSR TypeError.
- Fixed release CLI cross-compilation by keeping `GOOS` and `GOARCH` out of `devenv` shell evaluation and applying them only to the Go build commands.

## [1.0.17] - 2026-06-27

## [1.0.16] - 2026-06-23

### Fixed

- Build release frontend assets once on Ubuntu and reuse them for server binary packaging, avoiding the macOS runner's post-build Node/libuv abort.

## [1.0.15] - 2026-06-23

### Fixed

- Run frontend unit tests from the devenv pre-push lint chain and trigger the Vitest pre-commit hook for frontend dependency/config changes.
- Pin `estree-walker` at the frontend root to the CommonJS-compatible version required by Rollup plugin utilities during the SvelteKit production build.

## [1.0.14] - 2026-06-23

### Fixed

- Pin `svelte-toolbelt` at the frontend root so `bits-ui` resolves the export required by the production build in CI.

## [1.0.13] - 2026-06-23

### Fixed

- Track the frontend Bun lockfile so CI and local hooks use the same formatter/build dependency graph.

## [1.0.12] - 2026-06-23

### Fixed

- Added the frontend production build to devenv-managed pre-commit and pre-push checks so Vite compiler failures are caught before release tags are pushed.
- Avoided optional-parameter syntax in the composer account loader to keep the Vite/PWA release build parser path happy.

## [1.0.11] - 2026-06-23

### Fixed

- Kept LinkedIn account icons clickable in the composer while moving the thread-reply warning to publish-time validation.

## [1.0.10] - 2026-06-17

### Added

- Scaffold for a new `cli/` Go module (`github.com/openpost/cli`) — a standalone HTTP client for a running OpenPost instance. Includes the config layer (XDG config dir, profile precedence, flag > env > file), the OS keyring token store with an explicit --insecure-storage fallback, a typed API client, a JSON/table output printer, an account-picker that resolves `--accounts x,x:@main,mastodon:server.example` to social_account IDs, a schedule parser that handles RFC3339 / absolute layouts / natural-language ("tomorrow 2pm", "in 3 hours", "next monday 9am") / `now` / `draft`, and Cobra-based `root` and `completion` commands. The CLI does not embed the server, does not open SQLite, and does not import `backend/internal/...`.
- First-class API tokens for the CLI and other long-lived automation clients. `api_tokens` table stores sha256-hashed opaque tokens with the format `op_cli_<8-hex-prefix>_<base64url-secret>`; the JWT web path is unchanged. New `Authenticator` interface and `CompositeService` (JWT → API token fallback) wrap the existing `*auth.Service`. Huma handlers now accept the interface; the Echo `JWTMiddleware` is preserved. `GET /api/v1/api-tokens`, `POST /api/v1/api-tokens`, and `DELETE /api/v1/api-tokens/{id}` let users manage tokens from web/CLI; the raw token is returned exactly once on create.
- `cli_auth_sessions` table for the device-flow authorization flow that will land in the next phase (RFC 8628-style). Both device code and user code are stored as sha256 hashes; only the plain user_code ever leaves the server. Migration 008 and 009 are idempotent and auto-applied on startup, matching the 007 pattern.
- CLI device-flow authorization endpoints under `/api/v1/cli/auth/`: `POST /start` (opens a session, returns device_code + user_code + verification_url, rate-limited per client IP), `POST /poll` (1 req/s minimum, slow-down + retry-after), `GET /session?user_code=…` (the web approval page), `POST /approve` (mints an `APIToken` via the existing apitokens service, raw token returned once), `POST /deny`. New `internal/services/cli_auth` package wraps the session lifecycle and `CleanupExpired`. The CLI never handles the user's password, TOTP, or passkey — the user approves in the web UI.
- `/cli/authorize` web page that gates on auth, fetches the pending session, and shows the client identity, requested scopes, and Approve/Deny buttons. Same-origin `?redirect=` support on `/login` so the page round-trips through login when needed. New shadcn-style `Badge` primitive used by the requested-scopes chips.
- CLI skeleton: `openpost auth login|status|logout`, `openpost auth token list|revoke`, `openpost instance add|list|use|remove`, `openpost workspace list|use|create`. Login flows through the device-flow endpoints (browser-open by default, `--device` for SSH/headless, `--with-token` for stdin paste, `--insecure-storage` to opt out of the OS keyring). Config lives in `~/.config/openpost/config.toml` (XDG-aware); tokens live in the OS keyring by default. `--json`, `--quiet`, `--yes`, `--no-color`, and shell completions for `bash`, `zsh`, `fish`, and `powershell` are wired in. The CLI does not embed the server, does not open SQLite, and does not import `backend/internal/...`.
- CLI account and media commands: `openpost account list|disconnect` and `openpost media upload|list`. The `--accounts` picker resolves platform aliases (`x`, `linkedin`, `x:@username`) and account IDs against the workspace's social accounts, with a friendly disambiguation hint when a platform has multiple accounts. Accountpicker has table-driven unit tests covering the empty / single / multiple-match paths.
- CLI posting commands: `openpost post create|list|view|update|delete` and `openpost thread create <file>`. `--schedule` accepts RFC3339, `now`, `draft`, or natural language (`tomorrow 2pm`, `in 3 hours`, `next monday 9am`) and resolves against the workspace's timezone with a friendly confirmation prompt for natural-language inputs. `--accounts` resolves platform aliases via the picker. `--media` accepts existing media IDs or local file paths (uploaded first). Thread files use front matter for metadata and `---` separators between posts; the splitter has table-driven tests for front-matter, embedded dashes, empty segments, and mixed CRLF/LF. `openpost jobs list` surfaces the server's job queue.
- Release artifacts and documentation for the CLI: GitHub releases now build `openpost-cli-*` binaries for Linux, macOS, and Windows alongside the unchanged `openpost-server-*` artifacts; `scripts/install-cli.sh` installs the latest release binary with `curl | sh`; and new CLI docs cover installation, authentication, posting, and automation.
- Generated CLI reference docs from the Cobra command tree. `scripts/sync-docs-openapi.mjs` now copies the Huma OpenAPI spec and regenerates `docs-site/reference/cli.md`, so command usage and flags stay in sync with the implementation.
- CLI social set management via `openpost set list|create|rename|default|add|remove|delete`. `post create`, `post update`, and `thread create` now accept `--set <name-or-id>`; `post create` and `thread create` fall back to the workspace default social set when neither `--accounts` nor `--set` is provided.
- CLI posting commands now accept `--schedule next-slot` (also `next slot` or `slot`) to schedule at the next available server-side posting slot. When a social set is selected or inherited as the default, the CLI passes that set to the next-slot lookup.
- Docs-site now has a full CLI section for installation, authentication, posting/social sets, automation, and command reference, plus a dedicated Android app installation/build page.
- Settings UI for CLI devices and API tokens, including token creation, one-time raw token display, token prefix/last-used metadata, and revocation. CLI device-flow approvals and manually-created automation tokens now share one visible management surface.
- Account slug management in the web Accounts page, backed by persisted `social_accounts.slug` values and a new `PATCH /api/v1/accounts/{account_id}` endpoint.
- Pre-commit hooks for the `cli/` Go module: `cli-gofmt`, `cli-golangci-lint`, and `cli-go-test` mirror the existing `backend/` hooks via the same `devenv`-generated `pre-commit-config.json` and run only for changes under `cli/`. The CLI's gofmt and golangci-lint were not previously gated at commit time; they are now.

### Changed

- Moved thread draft state out of `posts.content` (where it lived as a `__openpost_thread__:` JSON blob) into a dedicated `thread_drafts` table. The composer now sends the encoded draft as a typed `thread_draft` field on the create/update POST/PATCH and reads it back from the same field on get. The blob-in-content path is preserved as a fallback for data that was saved before the migration. Migration 007 is idempotent and runs automatically on startup.
- Replaced the `WHERE payload LIKE '%<uuid>%'` job-cancellation query in `posts.go` with a `type = 'publish_post' AND json_extract(payload, '$.post_id') = ?` match, so cancelling one post's jobs can no longer accidentally cancel other jobs (e.g. `media_cleanup`, `refresh_token`) whose payload happened to contain the post ID as a substring. Added a regression test in `posts_cancellation_test.go`.
- Made OAuth callback redirects absolute: the `Location` header on error and success paths now uses the configured `OPENPOST_APP_URL` as the base, so the redirect works correctly behind subpath reverse proxies and non-root mounts.
- Aligned the Go config's `*_REDIRECT_URI` defaults with `.env.example`: when an env var is unset the value is now derived from `OPENPOST_APP_URL` (with `urn:ietf:wg:oauth:2.0:oob` for Mastodon, matching the documented example).
- The Go binary now panics loudly at startup with a clear message if the embedded `index.html` is missing or empty. Previously a build that skipped the frontend step would silently serve a blank HTML page with HTTP 200.

### Removed

- Deleted the dead `frontend/messages/es.json` stub. Spanish was listed as a supported language in the docs and the ROADMAP, but the locale wasn't registered in Paraglide and the file only contained a single placeholder key. Both `frontend/README.md` and `ROADMAP.md` now reflect that Spanish is not yet shipped.
- Dropped `openpost account connect <platform>` from the CLI. Account connection is web-UI-only: provider credentials live on the server, the OAuth/Bluesky-app-password dance is server-side, and the CLI's only account-management surface is `list` and `disconnect`. The `account` cobra group has a `Long:` description pointing at `<instance>/accounts`, and `account list` against an empty workspace prints the URL to the web UI so the path stays discoverable. Unit tests cover the URL-construction and empty-state helpers.

### Fixed

- Fixed `GET /api/v1/posts` ordering so the Bun query builder treats `COALESCE(scheduled_at, created_at) DESC` as a SQL expression instead of parsing `created_at) DESC` as an invalid sort direction. This removes the `unsupported sort direction sort_dir="CREATED_AT) DESC"` backend log and preserves newest-first dashboard/post list ordering.
- CLI list/single-resource endpoints (`ListAccounts`, `ListMedia`, `ListPosts`, `ListJobs`, `GetWorkspaceSettings`, `CreatePost`, `GetPost`, `CreateAPIToken`) used to decode Huma responses into a `struct{ Body T }` envelope. Huma v2 flattens the `Body` field on the wire, so the decode failed with `cannot unmarshal array into Go value of type struct { Body … }` and the CLI silently lost media data on `media list` (decoding `null` into a nil slice, then rendering "no media uploaded"). All endpoints now decode the flat wire format directly. 8 new `httptest`-backed regression tests in `cli/internal/api/client_test.go` lock the format for the next refactor.
- Legacy Echo media routes (`/api/v1/media/upload`, `/api/v1/media/batch-upload`, `/api/v1/media/metadata`) only accepted JWT web sessions because they wired `middleware.JWTMiddleware(h.auth)`. CLI users got a 401 (`invalid or expired token`) on every upload. New `middleware.BearerMiddleware(Authenticator)` is the Echo-shaped counterpart of `AuthMiddleware` and accepts both JWT and `op_cli_…` tokens via the unified `CompositeService`. The three legacy routes now use it. The bare `"Bearer"` literal was lifted to a `bearerPrefix` const to satisfy `goconst` across all three middleware implementations. 4 new `httptest` tests in `backend/internal/api/middleware/auth_test.go` cover success, missing header, malformed header, and rejected-token paths.
- Fixed the account slug backend contract used by `openpost account rename`: social accounts now have migrated/backfilled slugs, list responses include `slug`, and duplicate active slugs are rejected per workspace.
- Fixed `POST /api/v1/sets` so the response includes the initial accounts supplied during creation, matching list/get/update responses and making CLI set summaries accurate.

### Changed

- Expanded the README launch messaging around the Typefully-like workflow, target users, support snapshot, and current limitations.
- Filled in the thin operator docs with a more complete quickstart, single-binary install guide, backup and restore process, provider support matrix, and stronger security guidance.

## [1.0.9] - 2026-05-16

### Fixed

- Corrected Bluesky video service auth to use the user's PDS DID from the access JWT audience instead of assuming `bsky.social`.
- Corrected LinkedIn video status polling to percent-encode video URNs as Rest.li path variables.

## [1.0.8] - 2026-05-16

### Changed

- Media library deletion now allows media that is unused or only attached to already published posts, while still blocking media needed by draft, scheduled, publishing, or failed posts.

### Added

- Added a media library download action for saved images and videos.

## [1.0.7] - 2026-05-16

### Fixed

- Corrected Bluesky video service auth to use the documented GET query endpoint, parse wrapped video job responses, and poll video jobs with the service token.
- Prevented LinkedIn video posts from sending image-only media overrides and waited for finalized videos to become available before creating the post.
- Allowed dropdown sub-menus to overflow the quick-settings menu surface so the language picker is not clipped in production builds.

## [1.0.6] - 2026-05-14

### Changed

- Clarified the README and docs to reflect the actual provider-by-provider video implementation state instead of treating video support as universally absent.

### Fixed

- Corrected the launch TODO and public docs after auditing the current X, Mastodon, Bluesky, LinkedIn, and Threads video code paths.
- Reduced repeated backend string literals called out by `golangci-lint` `goconst` checks so local Go linting passes again.
- Added a real Bluesky video embed path, MIME-aware Threads media publishing, and LinkedIn video upload finalization with required file sizes.
- Updated composer and social previews to render attached videos as videos and warn about provider-specific media limitations.

## [1.0.5] - 2026-05-10

### Changed

- Refactored composer preview rendering so desktop and mobile previews share the same derived Svelte state model.
- Extended account-specific post variants to track media attachments independently from the synced post media.

### Fixed

- Fixed stale composer preview and textarea sizing when switching between synced and account-specific social media variants.
- Prevented media that is only attached to account-specific variants from being deleted as unused media.

## [1.0.4] - 2026-05-09

### Added

- Documentation page explaining why to self-host OpenPost, plus clearer provider/platform limitations coverage.
- Capacitor app asset generation and refreshed Android launcher/splash assets derived from the project brand icon.
- PWA manifest configuration for the frontend build.

### Changed

- Refreshed launch messaging across the README and docs site around the self-hosted Buffer/Hootsuite positioning, target users, and current product limitations.
- Android release builds now use the consolidated `build:capacitor` flow so frontend build, Capacitor sync, and mobile asset generation stay in one path.
- Asset sync now prepares the frontend logo source used by Capacitor asset generation.

### Fixed

- Stopped tracking the repository root `TODO.md` while ignoring the local file, so personal launch notes can remain in the working directory without showing up in git.
- Corrected Bluesky token expiry handling by deriving expiry times from the JWT on login and refresh, which keeps automatic refresh jobs scheduled correctly instead of relying on a hardcoded login window or stale timestamps.

## [1.0.3] - 2026-05-04

### Fixed

- Restored authenticated media rendering in the frontend by allowing media image requests to authorize with the current JWT and updating UI image URLs to include that access token.

## [1.0.2] - 2026-05-04

### Fixed

- Restored Mastodon OAuth validation and callback state handling so missing `server_name` requests fail cleanly and browser redirects can complete without requiring the callback query to repeat the server selection.
- Corrected workspace-scoped job listing to apply visibility filtering before `limit`, so non-admin users get full pages of jobs from accessible workspaces.
- Signed Threads media URLs now target the app media endpoint by media ID instead of the underlying file basename.

## [1.0.1] - 2026-05-03

### Fixed

- Docker release builds now copy the repo `scripts/` directory so the frontend asset-sync step works in GitHub Actions and container releases complete successfully.

## [1.0.0] - 2026-05-03

### Added

- Account-level MFA with QR-based TOTP enrollment, passkey registration, and step-up login verification, plus settings UI for managing both methods.
- VitePress documentation site scaffold under `docs-site/`, including landing page, sidebar/navigation config, OpenPost-themed styling, and first-pass operator/contributor docs.
- Shared asset sync pipeline that copies canonical repo assets into frontend and docs public directories.
- GitHub Pages workflow for building and deploying the docs site.
- Token refresh job scheduling plus backend tests covering queued refresh execution and provider-specific refresh credentials.
- Dedicated account-connection success callback page for returning OAuth users to `/accounts`.
- Workspace migration scaffold for configurable draft gap minutes.
- Workspace setting for `draft_gap_minutes`, used by suggested queue times when a day's configured schedule slots are already occupied.

### Changed

- Settings now include account-security controls, while login can require a second factor when TOTP or passkeys are enabled.
- Optimized GitHub Actions CI by priming a shared Nix store cache before lint/test jobs, caching Go/lint/Bun dependencies, skipping unaffected backend/frontend jobs, and moving Go race tests off pull request runs.
- README reduced to a shorter front door that points detailed setup and operations content at the docs site.
- Docs site base-path handling now defaults to `/` for custom-domain hosting, with `OPENPOST_DOCS_BASE` available as an explicit override for repository-path deployments like `/openpost/`.
- README docs links now point at the custom docs domain `https://op.rgo.pt`.
- Docs now include a Nix module deployment page backed by a build-time sync of the production module from `rodrgds/nix-config`.
- Token refresh handling now declares platform capabilities explicitly, retries publish attempts on any supported expired account, and routes OAuth success redirects through the new callback screen.
- Workspace settings no longer auto-overwrite shared timezone and week-start values from the first browser locale that opens a workspace.
- Posting schedule settings now use a local-time weekly grid with per-day toggles and row-based time management instead of a flat UTC slot list.
- Suggested posting times now consider already scheduled posts and fall back to the configured minimum draft gap when a day has no unused schedule slots left.
- Weekly posting schedules now preserve the configured workspace-local time across DST changes instead of drifting by the current UTC offset.

### Fixed

- Mastodon accounts now persist their configured `instance_url` as the canonical provider key, avoiding publish/token-refresh mismatches after OAuth connection.
- The default Mastodon callback URI now matches the documented backend callback endpoint on `localhost:8080`.
- Mastodon server listings now avoid duplicate entries when adapters are registered with both UI labels and canonical instance-url keys.

## [0.4.4] - 2026-04-19

Changes since `v0.4.3`.

### Added

- X OAuth request store handler for temporary request-state persistence.
- Frontend OpenAPI snapshot and generated API TypeScript declarations tracked in-repo for CI consistency.
- Placeholder file in embedded web public directory to keep `go:embed` stable in clean checkouts.

### Changed

- X OAuth handler and platform integration flow refinements.
- Backend model and database updates supporting the latest auth/request-state behavior.
- Frontend pre-commit/devenv validation flow now runs deterministic generation/check steps for i18n and OpenAPI types.
- Frontend dashboard and media routes fixed strict TypeScript nullability errors found in CI.
- Frontend ignore/format rules adjusted to avoid generated-file drift during hooks.

## [0.4.3] - 2026-04-19

Changes since `v0.4.2`.

### Added

- Prompt management backend API (`/prompts`, `/prompts/random`, `/prompts/categories`, create/delete custom prompts).
- Built-in prompt catalog seeding and prompt category support.
- Posting schedule backend API (`/posting-schedules` list/create/update/delete).
- Prompt browsing UI at `/prompts` with category filtering, random prompt selection, and custom prompt creation.
- Compose flow integration for using prompts directly in new posts.
- Settings UI support for posting schedule slot management.

### Changed

- Post handler logic expanded for improved post management and scheduling workflows.
- Media handler behavior updated for media lifecycle and cleanup flow alignment.
- Authentication middleware updated for request auth handling refinements.
- Database/model layer updated with new scheduling and prompt entities.
- Queue worker updated to process scheduling-related jobs.
- Frontend layout refactors for improved page consistency (`PageContainer`, `EmptyState`, sidebar and dashboard updates).
- Favicon assets refreshed.

### Project And Docs

- Frontend page layout refactor and onboarding/UI refinements.
- Added AI agent skill definitions and repo agent guideline updates.
- Added/expanded roadmap and planning documentation updates.

### Commit Summary Since v0.4.2

- `681e3ab` refactor(frontend): unify page layouts with PageContainer and EmptyState components
- `bde9cc1` docs(agents): add conventional commits and branches requirement
- `a6f60ee` feat(frontend): add onboarding page and UI refinements
- `a53ef22` feat(agents): add AI agent skill definitions
- `7289963` feat: implement Phase 3 - Media Management & Cleanup
- `87a1901` feat: implement Phase 2 - Platform Customization & Social Media Sets
- `80c302c` feat: enhance post management features
- `cb8a110` feat: add comprehensive roadmap for OpenPost features and priorities
