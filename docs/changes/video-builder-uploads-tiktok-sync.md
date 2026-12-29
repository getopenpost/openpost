### Fixed

- Generating posts from a video with direct OpenAI models now samples keyframes from the clip instead of failing with a request error.
- Direct media uploads retry temporary server errors when finishing an upload, clean up failed single-file uploads, and no longer leave stuck unfinalized files in the Media library.
- TikTok comment sync waits until TikTok assigns a video ID instead of failing repeatedly on publish receipts, and uses the video link once it is available.
- Opening `/video-editor/new` or Quick trim in a workspace without an active plan now falls back to a local folder on this device instead of failing to create a Cloud project.
