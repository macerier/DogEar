// Reading the clipboard for a paste that no paste event brings.

export interface ReadableClipboard {
  readText(): Promise<string>;
  read(): Promise<readonly { types: readonly string[] }[]>;
}

/** The same two things a paste event tells. */
export async function readClipboard(clipboard: ReadableClipboard): Promise<{ text: string; hasImage: boolean }> {
  const text = await clipboard.readText();
  if (text) return { text, hasImage: false };
  const items = await clipboard.read().catch(() => []);
  return { text, hasImage: items.some((item) => item.types.some((type) => type.startsWith("image/"))) };
}
