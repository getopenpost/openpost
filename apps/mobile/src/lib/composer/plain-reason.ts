/** What went wrong, for a person. Some failures arrive as the phone's own technical words. */
export function plainReason(error: Error): string {
  if (/^(fetch failed|network request failed)/i.test(error.message))
    return "Could not reach the server. Your words are still here.";
  if (/^ERR_FILESYSTEM/.test(error.message))
    return "Could not upload the media. Your words are still here.";
  return error.message;
}
