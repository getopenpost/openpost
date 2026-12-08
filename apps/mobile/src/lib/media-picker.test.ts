import { beforeEach, expect, mock, test } from "bun:test";
import type { ImagePickerResult } from "expo-image-picker";
import "../../tests/fixtures/file-system";

mock.module("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));

let cameraGranted = true;
let nextLibraryResult: ImagePickerResult = { canceled: true, assets: null };
let nextCameraResult: ImagePickerResult = { canceled: true, assets: null };
const launchImageLibraryAsync = mock(
  async (_options: unknown): Promise<ImagePickerResult> => nextLibraryResult,
);
const launchCameraAsync = mock(
  async (_options: unknown): Promise<ImagePickerResult> => nextCameraResult,
);
mock.module("expo-image-picker", () => ({
  requestCameraPermissionsAsync: async () => ({ granted: cameraGranted }),
  launchImageLibraryAsync,
  launchCameraAsync,
}));

const { pickMedia, normalizePickedAttachments } = await import("./media-picker");
const { MAX_MOBILE_ATTACHMENT_COUNT } = await import("./media");

beforeEach(() => {
  cameraGranted = true;
  nextLibraryResult = { canceled: true, assets: null };
  nextCameraResult = { canceled: true, assets: null };
  launchImageLibraryAsync.mockClear();
  launchCameraAsync.mockClear();
});

test("library single selection maps images with the original quality default", async () => {
  const result = await pickMedia({ source: "library", mediaTypes: ["images"] });
  expect(result.canceled).toBe(true);
  expect(launchImageLibraryAsync).toHaveBeenCalledTimes(1);
  expect(launchImageLibraryAsync.mock.calls[0][0]).toEqual({
    mediaTypes: ["images"],
    allowsMultipleSelection: false,
    quality: 1,
  });
});

test.each([
  [3, 3],
  [undefined, MAX_MOBILE_ATTACHMENT_COUNT],
])("library multiple selection passes limit %s (effective %s)", async (limit, expected) => {
  await pickMedia({
    source: "library",
    mediaTypes: ["images", "videos"],
    multiple: true,
    limit,
  });
  expect(launchImageLibraryAsync).toHaveBeenLastCalledWith({
    mediaTypes: ["images", "videos"],
    allowsMultipleSelection: true,
    selectionLimit: expected,
    quality: 1,
  });
});

test("camera capture always sets media types", async () => {
  await pickMedia({ source: "camera", mediaTypes: ["images"] });
  expect(launchCameraAsync).toHaveBeenCalledTimes(1);
  const options = launchCameraAsync.mock.calls[0][0] as {
    mediaTypes: unknown;
    quality: number;
  };
  expect(options.mediaTypes).toEqual(["images"]);
  expect(options.quality).toBe(1);
});

test("picked attachments preserve supplied formats and identify videos with missing metadata", async () => {
  nextLibraryResult = {
    canceled: false,
    assets: [
      { uri: "file:///capture.MOV", type: "video", width: 100, height: 100 },
      { uri: "content://picker/clip", type: "video", width: 100, height: 100 },
      {
        uri: "file:///photo.jpg",
        mimeType: "image/heic",
        fileName: "photo.heic",
        fileSize: 345,
        width: 100,
        height: 100,
      },
      { uri: "content://picker/still", type: "image", width: 100, height: 100 },
    ],
  };
  const result = await pickMedia({
    source: "library",
    mediaTypes: ["images", "videos"],
  });
  expect(normalizePickedAttachments(result).map(({ localId: _, ...file }) => file)).toEqual([
    {
      uri: "file:///capture.MOV",
      mimeType: "video/quicktime",
      filename: "attachment-1.mov",
      size: null,
    },
    {
      uri: "content://picker/clip",
      mimeType: "video/mp4",
      filename: "attachment-2.mp4",
      size: null,
    },
    {
      uri: "file:///photo.jpg",
      mimeType: "image/heic",
      filename: "photo.heic",
      size: 345,
    },
    {
      uri: "content://picker/still",
      mimeType: "image/jpeg",
      filename: "attachment-4.jpg",
      size: null,
    },
  ]);
});

test("denied camera permission rejects with a showable message", async () => {
  cameraGranted = false;
  await expect(pickMedia({ source: "camera", mediaTypes: ["images"] })).rejects.toThrow(
    "Allow camera access in Settings",
  );
  expect(launchCameraAsync).not.toHaveBeenCalled();
});
