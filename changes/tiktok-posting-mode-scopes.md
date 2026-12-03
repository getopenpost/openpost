### Added

- Self-hosted TikTok apps can enable Direct Post and inbox upload independently. Set `OPENPOST_DISABLE_TIKTOK_INBOX_UPLOAD=true` to stop requesting `video.upload` and offer only Direct Post, or `OPENPOST_DISABLE_TIKTOK_DIRECT_POST=true` to stop requesting `video.publish` and offer only Upload. Previously OpenPost always requested both scopes, preventing Direct Post-only apps from dropping `video.upload` before TikTok app review. The composer now lists only the enabled posting mode, and posts saved with a disabled mode surface a clear validation error instead of failing at TikTok.
