-- A post can go live without an extra part its network refused, such as a video
-- thumbnail. The upload remembers the parts it lost, and the destination keeps
-- them for its author.
--
-- The previous release names the columns it reads from both tables. It still
-- reads every column of provider_write_attempts, so nothing is added there.
ALTER TABLE renditions ADD COLUMN refused_parts TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE rendition_media_deliveries ADD COLUMN refused_parts TEXT[] NOT NULL DEFAULT '{}';
