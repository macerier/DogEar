import { describe, expect, it } from "vitest";
import { matchName, prepare, rank, termsOf } from "./nameMatch";

const match = (query: string, name: string, others: string[] = [], needName = false) =>
  matchName(prepare(name, others), termsOf(query), needName);

/** The name with the matched letters in brackets. */
function marked(text: string, places: number[]): string {
  let out = "";
  for (let i = 0; i < text.length; i++) out += places.includes(i) ? `[${text[i]}]` : text[i];
  return out.replaceAll("][", "");
}

const order = (query: string, names: string[]) =>
  rank(
    names.map((name) => ({ item: name, candidate: prepare(name) })),
    query,
    10,
  ).map((found) => found.item);

describe("nameMatch", () => {
  it("ignores case", () => {
    expect(marked("WebShop", match("webs", "WebShop")!.name)).toBe("[WebS]hop");
    expect(match("SHOP", "shop")).not.toBeNull();
  });

  it.each([
    ["composed", "\u0219edin\u021b\u0103"],
    ["decomposed", "s\u0326edint\u0326a\u0306"],
    ["cedilla", "\u015fedin\u0163\u0103"],
    ["decomposed cedilla", "s\u0327edint\u0327a\u0306"],
  ])("ignores %s diacritics, in the name and in the query", (_, name) => {
    const found = match("sedinta", name)!;
    // Marks written on their own are marked with their letter.
    expect(found.name).toEqual([...name].map((_c, i) => i));
    expect(match(name, "sedinta")).not.toBeNull();
    expect(match("\u0219edin\u021ba", name)).not.toBeNull();
  });

  it("gives positions in the original string, past characters of two units", () => {
    expect(match("ab", "\u{1F600} ab")!.name).toEqual([3, 4]);
    expect(match("\u{1F600}", "x\u{1F600}")!.name).toEqual([1, 2]);
  });

  it("needs every word, in any order", () => {
    expect(match("shop web", "web shop")).not.toBeNull();
    expect(match("web blog", "web shop")).toBeNull();
  });

  it("looks in the other texts, a path with either slash", () => {
    const found = match("shop client/s", "shop", ["Acme", "C:\\client\\shop"])!;
    expect(marked("shop", found.name)).toBe("[shop]");
    expect(marked("C:\\client\\shop", found.others[1])).toBe("C:\\[client\\s]hop");
    expect(match("acme", "shop", ["Acme"])!.others[0]).toEqual([0, 1, 2, 3]);
  });

  it("takes scattered letters in a name, but in another text only from word to word", () => {
    expect(match("wsp", "workshop")).not.toBeNull();
    expect(match("wsp", "x", ["workshop"])).toBeNull();
    expect(match("shop", "x", ["workshop"])).not.toBeNull();
    expect(match("cws", "x", ["C:\\work\\shop"])).not.toBeNull();
  });

  it("can require a word to be found in the name", () => {
    expect(match("acme", "build", ["Acme"], true)).toBeNull();
    expect(match("acme build", "build", ["Acme"], true)).not.toBeNull();
  });

  it("ranks the start of a name, then starts of words, then runs, then scattered letters", () => {
    expect(order("ab", ["cacb", "cab", "x-a-b", "abc"])).toEqual(["abc", "x-a-b", "cab", "cacb"]);
    expect(order("shop", ["workshop", "web shop", "shop"])).toEqual(["shop", "web shop", "workshop"]);
  });

  it("keeps the given order with nothing typed, and stops at the limit", () => {
    const entries = ["b", "a", "c"].map((name) => ({ item: name, candidate: prepare(name) }));
    expect(rank(entries, "  ", 2).map((found) => found.item)).toEqual(["b", "a"]);
  });

  it("answers fast over a few thousand entries", () => {
    const entries = Array.from({ length: 5000 }, (_, i) => ({
      item: i,
      candidate: prepare(`project number ${i}`, ["Some group", `C:\\work\\folder-${i % 40}\\project-${i}`]),
    }));
    const before = performance.now();
    for (const query of ["p", "proj", "number 42", "zzz", "work folder"]) rank(entries, query, 50);
    // Far above what it takes, for a busy machine.
    expect(performance.now() - before).toBeLessThan(2000);
  });
});
