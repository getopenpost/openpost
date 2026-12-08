import * as ImagePicker from "expo-image-picker";
import type { ImagePickerAsset } from "expo-image-picker";
import {
  MAX_MOBILE_ATTACHMENT_COUNT,
  ORIGINAL_IMAGE_QUALITY,
  type PendingAttachment,
} from "./media";

export const CAMERA_PERMISSION_MESSAGE = "Allow camera access in Settings to take a photo.";

export interface PickMediaOptions {
  source: "library" | "camera";
  mediaTypes: ("images" | "videos")[];
  multiple?: boolean;
  limit?: number;
  quality?: number;
}

export type PickMediaResult = { canceled: true } | { canceled: false; assets: ImagePickerAsset[] };

/**
 * Single owner for mobile attachment picking. Screens pass what they need;
 * permission requests, media-type selection, the multi-select limit, and the
 * quality default live here. Rejects with CAMERA_PERMISSION_MESSAGE when the
 * camera permission is denied so the caller can report it directly.
 */
export async function pickMedia(options: PickMediaOptions): Promise<PickMediaResult> {
  const quality = options.quality ?? ORIGINAL_IMAGE_QUALITY;
  if (options.source === "camera") {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      throw new Error(CAMERA_PERMISSION_MESSAGE);
    }
    return ImagePicker.launchCameraAsync({
      mediaTypes: options.mediaTypes,
      quality,
    });
  }
  const multiple = options.multiple ?? false;
  return ImagePicker.launchImageLibraryAsync({
    mediaTypes: options.mediaTypes,
    allowsMultipleSelection: multiple,
    ...(multiple ? { selectionLimit: options.limit ?? MAX_MOBILE_ATTACHMENT_COUNT } : {}),
    quality,
  });
}

const mediaMimeByExtension: Readonly<Record<string, string>> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
  avif: "image/avif",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
};

function mediaExtension(path: string | null | undefined): string | undefined {
  const extension = path
    ?.split(/[?#]/, 1)[0]
    ?.match(/\.([a-z0-9]+)$/i)?.[1]
    ?.toLowerCase();
  return extension && Object.hasOwn(mediaMimeByExtension, extension) ? extension : undefined;
}

export function normalizePickedAttachments(result: PickMediaResult): PendingAttachment[] {
  if (result.canceled) return [];
  const pickedAt = Date.now();
  return result.assets.map((asset, index) => {
    const kind =
      asset.type === "video" || asset.type === "pairedVideo" ? "video" : asset.type && "image";
    const extension = [mediaExtension(asset.fileName), mediaExtension(asset.uri)].find((ext) => {
      const mime = ext && mediaMimeByExtension[ext];
      return mime && (!kind || mime.startsWith(kind + "/"));
    });
    const mimeType =
      asset.mimeType?.trim() ||
      (extension && mediaMimeByExtension[extension]) ||
      (kind === "video" ? "video/mp4" : "image/jpeg");
    const fallbackExtension =
      extension && mediaMimeByExtension[extension] === mimeType
        ? extension
        : Object.keys(mediaMimeByExtension).find((ext) => mediaMimeByExtension[ext] === mimeType);
    return {
      localId: `picker-${pickedAt}-${index}-${asset.assetId ?? asset.uri}`,
      uri: asset.uri,
      mimeType,
      filename:
        asset.fileName ||
        `attachment-${index + 1}${fallbackExtension ? "." + fallbackExtension : ""}`,
      size: asset.fileSize ?? null,
    };
  });
}
