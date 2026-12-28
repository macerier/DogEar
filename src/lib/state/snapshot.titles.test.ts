import { describe, expect, it } from "vitest";
import { makeFileTab, makeProject, makeSettings, makeTab } from "../testing/fakeBackend";
import { tabTitles } from "./snapshot";

describe("tabTitles with session names", () => {
  const profiles = makeSettings().profiles;
  const claude = (id: string, extra = {}) => makeTab(id, { profileId: "claude", ...extra });

  it("prefers the user's title, then the session's name, then the numbered profile name", () => {
    const project = makeProject("p", [
      claude("a", { title: "Mine", sessionTitle: "From rename" }),
      claude("b", { sessionTitle: "Fix login" }),
      claude("c"),
      claude("d"),
    ]);
    expect(tabTitles(project, profiles)).toEqual({ a: "Mine", b: "Fix login", c: "Claude 1", d: "Claude 2" });
  });

  it("ignores the session's name outside Claude profiles", () => {
    const project = makeProject("p", [
      makeTab("a", { sessionTitle: "Left over" }),
      makeTab("b", { profileId: "gone", sessionTitle: "Left over" }),
    ]);
    expect(tabTitles(project, profiles)).toEqual({ a: "Shell 1", b: "Shell 2" });
  });
});

describe("tabTitles of file tabs", () => {
  const profiles = makeSettings().profiles;

  it("is the file name, with its folder when two names are equal, and takes no number", () => {
    const project = makeProject("p", [
      makeTab("s"),
      makeFileTab("a", "C:\\w\\routes\\index.ts"),
      makeFileTab("b", "C:\\w\\lib\\Index.ts"),
      makeFileTab("c", "C:\\w\\notes.md"),
      makeTab("t"),
    ]);
    expect(tabTitles(project, profiles)).toEqual({
      s: "Shell 1",
      a: "routes\\index.ts",
      b: "lib\\Index.ts",
      c: "notes.md",
      t: "Shell 2",
    });
  });
});
