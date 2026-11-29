### Changed

- Editing a scheduled post shows when it goes out next to Save changes. Pick a new time with the same Schedule dialog, or use the menu to publish now or move the post back to drafts. The preview shows the scheduled time instead of "Now".
- "Queue next slot" names the slot it will use, for example "Queue · Tomorrow 09:00".
- A new post no longer preselects destinations that need media, such as YouTube, while the post has none. The destination picker marks them "Needs a video" or "Needs media".
- A blocked primary action stays focusable and lists what stops it. Activating it takes you to the first problem, and Publish now and Schedule in the menu say why they are unavailable.
- Threads show every post in the X, Threads and Bluesky tabs and in the side preview. Networks that join a thread into one post say so in one line. Thread posts are numbered, and Cmd or Ctrl+Enter adds a post (add Shift to queue or save).
- The side preview has a network picker and follows the open destination tab, so the editor column no longer jumps.
- Destination tabs scroll with faded edges and arrows instead of clipping. Accounts with the same handle show their network. Each tab's issues appear in its accessible name, in a tooltip and in a notice inside the tab.
- When an edit on All does not reach a customized destination, a notice says so and offers "Apply too" or "Keep separate".
- Failed posts lead with the reason. Validation failures offer "Edit and retry", each failure group has one action, and engine codes move to the diagnostic report.
- Published and failed post pages show real account avatars, show the post text once, link to each live post and keep secondary actions in one menu.
- The calendar's month chips keep the time and icons visible, and the week view fits all seven days, shows a short time-zone name and opens at the current hour. List, Grid and Calendar keep the view switch in the same place.
- The media picker's Library tab uses one row with search and a Filters menu.

### Fixed

- Composer and post page errors show translated reasons inline instead of raw server text, and error toasts no longer cover the header actions.
- Copy fixes: "Publish now", "Custom selection", "1 account" and "Attempt 1".
