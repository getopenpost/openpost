import type { components } from "@openpost/api-contract";
import { platformLabel } from "./format";

type Rendition = components["schemas"]["RenditionResponse"];

const MISSING: Record<NonNullable<Rendition["refused_parts"]>[number], string> = {
  thumbnail: "did not accept the thumbnail. Add it there.",
  captions: "did not accept the captions. Add them there.",
  translations: "did not accept the translations. Add them there.",
  playlist: "did not add the video to the playlist. Add it there.",
  reply_limit: "did not accept the reply limit. Set it there.",
};

/** What a live post is missing because its network refused it, one sentence per part. */
export function refusedPartMessages(
  rendition: Pick<Rendition, "platform" | "refused_parts">,
): string[] {
  return (rendition.refused_parts ?? [])
    .filter((part) => part in MISSING)
    .map((part) => `${platformLabel(rendition.platform)} ${MISSING[part]}`);
}
