// Go's strings.TrimSpace uses Unicode White_Space, which includes NEL and excludes BOM.
export function trimUnicodeSpace(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && /\p{White_Space}/u.test(text[start])) start++;
  while (end > start && /\p{White_Space}/u.test(text[end - 1])) end--;
  return text.slice(start, end);
}
