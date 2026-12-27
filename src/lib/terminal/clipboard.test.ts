import { describe, expect, it } from "vitest";
import { readClipboard } from "./clipboard";

const clipboard = (text: string, ...types: string[]) => ({
  readText: async () => text,
  read: async () => [{ types }],
});

describe("readClipboard", () => {
  it("gives the text", async () => {
    expect(await readClipboard(clipboard("abc", "text/plain", "image/png"))).toEqual({ text: "abc", hasImage: false });
  });

  it("says that there is a picture when there is no text", async () => {
    expect(await readClipboard(clipboard("", "image/png"))).toEqual({ text: "", hasImage: true });
    expect(await readClipboard(clipboard("", "text/html"))).toEqual({ text: "", hasImage: false });
  });

  it("counts a clipboard it cannot look into as empty", async () => {
    const odd = { readText: async () => "", read: async () => Promise.reject(new Error("no")) };
    expect(await readClipboard(odd)).toEqual({ text: "", hasImage: false });
  });
});
