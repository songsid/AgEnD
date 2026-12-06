/** Fields added to an owned-message row only by the conversation's read authorization. */
export interface OwnerMessagePreview {
  preview: { kind: "text"; text: string } | { kind: "unavailable" | "empty" | "attachment" | "removed" };
  roomTitle?: string;
  questionAt?: number;
}

export function firstPreviewLine(text: string): string | undefined {
  for (const line of text.split(/\r\n?|\n/)) {
    const start = line.trim();
    if (/^(?:`{3,}|~{3,})/.test(start) || /^(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(start)) continue;
    const words = start.replace(/^(?:[#>\-*`~]+\s*)+/, "");
    if (/[\p{L}\p{N}]/u.test(words)) return Array.from(words).slice(0, 160).join("");
  }
}

export function ownerPreview(text: string | undefined, hasFiles: boolean): OwnerMessagePreview["preview"] {
  if (text === undefined) return { kind: "removed" };
  const snippet = firstPreviewLine(text);
  if (snippet) return { kind: "text", text: snippet };
  return { kind: hasFiles && !text.trim() ? "attachment" : "empty" };
}
