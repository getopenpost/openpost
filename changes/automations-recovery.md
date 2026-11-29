### Added

- Failed workflow runs can be retried from the failed step, keeping the results of steps that already finished, or run again with the saved workflow. Each retry is a new run, so the failed run keeps its history.
- "Test this step" on Build draft with AI writes the posts from test data and shows a preview for each account without creating a draft.
- Automations flags steps that cannot run yet, such as AI steps on a server without AI or accounts that are no longer connected, and asks before publishing or running such a workflow.
- Workflow lists show when the last live run failed, and the Runs list shows the failed step and reason with a filter for failed runs and runs waiting for review.

### Changed

- Run failures read as sentences and link to the fix, such as the AI setup guide or Accounts.
- Publish changes is disabled until the workflow has unpublished changes, and the editor shows when saved changes are not yet published.
- `/automations` opens Automations, whose tabs are now links, so Back and shared links keep the tab.
- Node cards summarize their setup, saved default step names follow the reader's language, and the node picker leads with content steps and hides comment actions outside comment workflows.
- Templates are grouped into publishing, comment replies and reposts with readable repost descriptions.
- The schedule trigger offers fixed intervals from every 15 minutes to every week.

### Fixed

- The node settings dialog fits the screen on phones and in right-to-left languages.
- Insert buttons between workflow steps no longer sit under the connecting line.
