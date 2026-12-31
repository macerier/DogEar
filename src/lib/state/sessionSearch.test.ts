import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchMessage, SearchRequest, SearchResult, Snapshot } from "../contract";
import { leadIn, PAGE, searchable, scopeOf, SEARCH_PAUSE, SessionSearch } from "./sessionSearch";

const result = (session: string, project = "p1"): SearchResult => ({
  project,
  session,
  title: session,
  titleSpans: [],
  lastActivity: null,
  snippets: [],
  matches: 1,
});

const snapshot = (active: string, ...projects: [string, string | null][]) =>
  ({
    activeProjectId: active,
    projects: (projects.length ? projects : [["p1", null], ["p2", null]]).map(([id, projectGroupId]) => ({
      id,
      projectGroupId,
    })),
  }) as unknown as Snapshot;

function setup() {
  const asked: { id: number; request: SearchRequest; send: (m: SearchMessage) => void }[] = [];
  const cancelled: number[] = [];
  const search = new SessionSearch({
    sessionsSearch: async (id, request, send) => void asked.push({ id, request, send }),
    sessionsSearchCancel: async (id) => void cancelled.push(id),
  });
  search.setProject(snapshot("p1"));
  const type = (text: string) => {
    search.setText(text);
    vi.advanceTimersByTime(SEARCH_PAUSE);
  };
  const found = (session: string, of = asked.at(-1)!, project?: string) => {
    of.send({ kind: "found", id: of.id, result: result(session, project) });
    vi.advanceTimersByTime(50);
  };
  const done = (of = asked.at(-1)!) =>
    of.send({ kind: "done", id: of.id, unreadable: 0, unreadableFolders: 0, longLines: 0 });
  const state = () => get(search.state);
  const sessions = () => state().results.map((r) => r.session);
  return { search, asked, cancelled, type, found, done, state, sessions };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("SessionSearch", () => {
  it("asks only for a text that is long enough, after a pause", () => {
    const { search, asked, state } = setup();
    for (const text of ["", "a", ' " " ']) search.setText(text);
    vi.advanceTimersByTime(1000);
    expect(asked).toEqual([]);
    search.setText("po");
    vi.advanceTimersByTime(SEARCH_PAUSE - 1);
    search.setText("pon");
    vi.advanceTimersByTime(SEARCH_PAUSE - 1);
    expect(asked).toEqual([]);
    expect(state().status).toBe("searching");
    vi.advanceTimersByTime(1);
    expect(asked.map((a) => a.request)).toEqual([
      { query: "pon", projectId: "p1", scope: "project", toolOutput: false },
    ]);
    expect(searchable("a b")).toBe(true);
  });

  it("ends the running search with a new text and drops what comes late", () => {
    const { asked, cancelled, type, found, done, state, sessions } = setup();
    type("pond");
    found("a");
    found("b");
    expect(sessions()).toEqual(["a", "b"]);
    const first = asked[0];
    type("reed");
    expect(cancelled).toEqual([first.id]);
    expect(asked[1].id).toBeGreaterThan(first.id);
    found("late", first);
    done(first);
    // The earlier rows stay until the first of the new ones.
    expect([sessions(), state().status]).toEqual([["a", "b"], "searching"]);
    found("c");
    expect(sessions()).toEqual(["c"]);
    found("c");
    done();
    expect([sessions(), state().status]).toEqual([["c"], "done"]);
  });

  it("forgets everything when closed or when the text goes, and keeps the choices", () => {
    const { search, asked, cancelled, type, found, state } = setup();
    search.setToolOutput(true);
    search.setScope("all");
    expect(asked).toEqual([]);
    type("pond");
    found("a");
    search.close();
    expect(cancelled).toEqual([asked[0].id]);
    expect(state()).toMatchObject({ text: "", results: [], status: "idle", scope: "all", toolOutput: true });
    type("pond");
    found("a");
    search.setText("p");
    expect(state()).toMatchObject({ results: [], status: "idle" });
  });

  it("keeps on another project only what is within the scope", () => {
    const { search, type, found, done, state, sessions } = setup();
    type("pond");
    found("a");
    done();
    search.setProject(snapshot("p2"));
    expect([state().text, sessions()]).toEqual(["", []]);

    search.setScope("all");
    type("pond");
    found("b", undefined, "p2");
    search.setProject(snapshot("p1"));
    expect([state().text, sessions(), state().status]).toEqual(["pond", ["b"], "searching"]);
    search.setProject(snapshot("p1", ["p1", null]));
    expect(sessions()).toEqual([]);

    search.setProject(snapshot("p1", ["p1", "g"], ["p2", "g"], ["p3", null]));
    search.setScope("group");
    type("reed");
    found("c", undefined, "p2");
    search.setProject(snapshot("p2", ["p1", "g"], ["p2", "g"], ["p3", null]));
    expect(sessions()).toEqual(["c"]);
    search.setProject(snapshot("p3", ["p1", "g"], ["p2", "g"], ["p3", null]));
    expect([sessions(), scopeOf(state()), state().scope]).toEqual([[], "project", "group"]);
  });

  it("goes on when another project covers the same", () => {
    const { search, asked, cancelled, type, found, done, state, sessions } = setup();
    const at = (id: string) => snapshot(id, ["p1", "g"], ["p2", "g"], ["p3", null]);
    search.setProject(at("p1"));
    for (const [scope, to] of [["all", "p3"], ["group", "p2"]] as const) {
      search.setProject(at("p1"));
      search.setScope(scope);
      type(`pond ${scope}`);
      const before = [asked.length, cancelled.length];
      found(`${scope} 1`);
      search.setProject(at(to));
      found(`${scope} 2`, undefined, "p2");
      done();
      expect([sessions(), state().status]).toEqual([[`${scope} 1`, `${scope} 2`], "done"]);
      expect([asked.length, cancelled.length]).toEqual(before);
    }

    // Also while the pause after typing still runs.
    search.setProject(at("p1"));
    search.setText("reed");
    search.setProject(at("p2"));
    vi.advanceTimersByTime(SEARCH_PAUSE);
    expect([asked.at(-1)!.request.query, state().status]).toEqual(["reed", "searching"]);
    search.setProject(at("p3"));
    expect([state().text, state().status, cancelled.at(-1)]).toEqual(["", "idle", asked.at(-1)!.id]);
  });

  it("drops the results of a project that is gone or has left the scope, and starts nothing", () => {
    const { search, asked, cancelled, type, found, done, state, sessions } = setup();
    const group = (b: string | null, c: string | null = "g") =>
      snapshot("p1", ["p1", "g"], ["p2", b], ["p3", c]);
    search.setProject(group("g"));
    search.setScope("group");
    type("pond");
    found("a");
    found("b", undefined, "p2");
    search.setProject(group(null));
    expect([sessions(), state().status]).toEqual([["a"], "searching"]);
    // Found late in a project that has left.
    found("late", undefined, "p2");
    found("c", undefined, "p3");
    search.setProject(snapshot("p1", ["p1", "g"]));
    found("later", undefined, "p3");
    done();
    expect(sessions()).toEqual(["a"]);

    search.setProject(group("g"));
    search.setScope("all");
    type("reed");
    search.setProject(snapshot("p1", ["p1", "g"], ["p2", "g"]));
    found("gone", undefined, "p3");
    found("d", undefined, "p2");
    expect(sessions()).toEqual(["d"]);
    // The active project leaves its group: its own results are still within the scope.
    search.setScope("group");
    found("e");
    found("f", undefined, "p2");
    search.setProject(snapshot("p1", ["p1", null], ["p2", "g"]));
    expect([state().text, sessions()]).toEqual(["reed", ["e"]]);
    expect(cancelled).toHaveLength(asked.length - 2);
  });

  it("gives Enter the first result of the text in the field, never an earlier one", () => {
    const { search, type, found, done, state } = setup();
    const opened: string[] = [];
    const enter = () => search.first((r) => opened.push(r.session));
    type("pond");
    found("a");
    enter();
    expect(opened).toEqual(["a"]);
    search.setText("reed");
    expect(state().stale).toBe(true);
    enter();
    vi.advanceTimersByTime(SEARCH_PAUSE);
    expect(opened).toEqual(["a"]);
    found("b");
    found("c");
    expect(opened).toEqual(["a", "b"]);

    // Nothing comes, the text changes, or the search is closed: nothing is opened.
    type("sedge");
    enter();
    done();
    type("moss");
    enter();
    type("fern");
    found("d");
    type("alga");
    enter();
    search.close();
    enter();
    expect(opened).toEqual(["a", "b"]);
  });

  it("takes results into the page in batches, and less often once a page is full", () => {
    const { search, asked, type, sessions, state } = setup();
    type("pond");
    const send = (session: string) =>
      asked[0].send({ kind: "found", id: asked[0].id, result: result(session) });
    for (let i = 0; i < PAGE; i++) send(`s${i}`);
    expect(sessions()).toEqual([]);
    vi.advanceTimersByTime(30);
    expect(sessions()).toHaveLength(PAGE);
    send("more");
    vi.advanceTimersByTime(30);
    expect(sessions()).toHaveLength(PAGE);
    vi.advanceTimersByTime(220);
    expect([sessions().length, state().limit]).toEqual([PAGE + 1, PAGE]);
    search.more();
    expect(state().limit).toBe(2 * PAGE);
    type("reed");
    expect(state().limit).toBe(PAGE);
  });

  it("starts nothing by itself", () => {
    const { search, asked, type } = setup();
    type("pond");
    search.stop();
    search.setProject(snapshot("p2"));
    search.setProject(snapshot("p1"));
    vi.advanceTimersByTime(1000);
    expect(asked).toHaveLength(1);
  });

  it("does not repeat the words of an error", async () => {
    const search = new SessionSearch({
      sessionsSearch: async () => {
        throw "at: the secret pond";
      },
      sessionsSearchCancel: async () => {},
    });
    search.setProject(snapshot("p1"));
    search.setText("pond");
    await vi.advanceTimersByTimeAsync(SEARCH_PAUSE);
    expect(get(search.state).status).toBe("error");
    expect(JSON.stringify(get(search.state))).not.toContain("secret");
  });

  it("cuts a snippet so that its match is near the start, never inside a character", () => {
    const cut = leadIn({ source: "user", text: "one two three four five pond", spans: [{ start: 24, end: 28 }] });
    expect(cut.text).toBe("…four five pond");
    expect(cut.text.slice(cut.spans[0].start, cut.spans[0].end)).toBe("pond");
    const wide = `${"😀".repeat(20)}pond`;
    const emoji = leadIn({ source: "user", text: `x${wide}`, spans: [{ start: 41, end: 45 }] });
    expect(emoji.text.startsWith("…😀")).toBe(true);
    expect(emoji.text.slice(emoji.spans[0].start, emoji.spans[0].end)).toBe("pond");
  });
});
