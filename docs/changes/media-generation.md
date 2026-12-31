### Added

- Generate videos, images and audio in OpenPost with your own Studio Router key. An admin adds the key once under **Settings → General → AI generation**, then everyone who edits the workspace finds **Generate** wherever media is added: the composer, the Media page and the Video Editor, which can start from the current frame and place the clip at the playhead. The price shows before you start, and finished files stay in Media.
- The Image Editor's **AI images** panel offers the same key's image models for generating and editing pictures.
- The built-in Assistant makes clips, pictures and sound in the Video Editor, and pictures in the Image Editor. It can start from the current frame, a clip, a page or a picture. You see the price and choose **Generate**, keep editing while it works, and the result adds itself as a step you can undo.
- Connected agents can list models, estimate a price, generate media and use the result in a post or an open video project.
- Self-hosted operators can set one Studio Router key for every workspace with `OPENPOST_STUDIOROUTER_API_KEY` or in **Settings → Instance → Configuration → Features**. It is off by default, a workspace's own key is used first, and **AI spend** shows the costs reported for the server's key.
