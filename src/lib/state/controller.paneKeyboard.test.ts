// Moving from pane to pane by keyboard: a key typed meanwhile must have somewhere to go.
import { afterEach, describe, expect, it } from "vitest";
import { get } from "svelte/store";
import type { PaneNode } from "../panes/tree";
import { FakeBackend, makeFileTab, makeProject, makeTab } from "../testing/fakeBackend";
import { FakeFiles } from "../testing/fakeFiles";
import { FakeView } from "../testing/fakeView";
import { AppController } from "./controller";

const flush = async () => {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
};
const row = (...tabs: string[]): PaneNode => ({
  split: "row",
  children: tabs.map((tab) => ({ tab })),
  sizes: tabs.map(() => 1 / tabs.length),
});

afterEach(() => (document.body.innerHTML = ""));

/** As xterm: a box with the tab's id around a field, which takes focus only once it is shown. */
class PageView extends FakeView {
  private box = document.body.appendChild(document.createElement("div"));
  readonly field = this.box.appendChild(document.createElement("textarea"));
  takes = true;
  constructor(id: string, ...args: ConstructorParameters<typeof FakeView>) {
    super(...args);
    this.box.dataset.tab = id;
  }
  focus(): void {
    super.focus();
    if (this.visible && this.takes) this.field.focus();
  }
}

async function setup() {
  const project = makeProject("p", [makeTab("a"), makeTab("b"), makeTab("c")], { panes: row("a", "b") });
  const views = new Map<string, PageView>();
  const app = new AppController(
    new FakeBackend([project]),
    (id, events, size) => {
      const view = new PageView(id, events, size);
      views.set(id, view);
      return view;
    },
    new FakeFiles(),
  );
  app.setArea({ width: 1001, height: 626 });
  await app.boot();
  await flush();
  const [a, b] = [views.get("a")!, views.get("b")!];
  a.field.focus();
  /** How often the keyboard was left with no field. */
  let nowhere = 0;
  document.addEventListener("focusout", (e) => void (e.relatedTarget ?? nowhere++));
  const move = () => app.run({ type: "focusPane", side: "right" });
  return { app, a, b, move, gaps: () => nowhere, active: () => get(app.state).snapshot!.projects[0].activeTabId };
}

describe("the keyboard between panes", () => {
  it("is in the next pane in the same task, never in none", async () => {
    const all = await setup();
    const done = all.move();
    expect(document.activeElement).toBe(all.b.field);
    expect(all.gaps()).toBe(0);
    await done;
    await flush();
    expect(document.activeElement).toBe(all.b.field);
    expect(all.gaps()).toBe(0);
  });

  it("leaves the old pane at once and comes later to one that cannot take it yet", async () => {
    const all = await setup();
    all.b.takes = false;
    const done = all.move();
    expect(document.activeElement).toBe(document.body);
    all.b.takes = true;
    await done;
    await flush();
    expect(document.activeElement).toBe(all.b.field);
  });

  it("is not taken past an open menu", async () => {
    const all = await setup();
    document.body.insertAdjacentHTML("beforeend", "<div role='menu'></div>");
    const done = all.move();
    expect(document.activeElement).toBe(document.body);
    await done;
    await flush();
    expect(document.activeElement).toBe(document.body);
  });

  it.each(["settingsOpen", "sessionsOpen"] as const)("is not taken while %s", async (open) => {
    const all = await setup();
    all.app.state.update((s) => ({ ...s, [open]: true }));
    // Not through `run`, which leaves the Sessions view first.
    all.app.apply(await all.app["backend"].tabActivate("b"));
    await flush();
    expect(document.activeElement).not.toBe(all.b.field);
  });

  it("goes to an editor already shown, from a field of another editor too", async () => {
    const F = "00000000-0000-4000-8000-00000000000f";
    const project = makeProject("p", [makeFileTab("x", "C:\\p\\x.txt"), makeFileTab(F, "C:\\p\\y.txt")], {
      panes: row("x", F),
      activeTabId: "x",
    });
    const app = new AppController(new FakeBackend([project]), (_, events) => new FakeView(events), new FakeFiles());
    app.setArea({ width: 1001, height: 626 });
    await app.boot();
    await flush();
    document.body.innerHTML = `
      <div class="editing" data-tab="x"><input /></div>
      <div class="editing" data-tab="${F}"><textarea></textarea></div>`;
    const next = document.querySelector("textarea")!;
    app.main.editorFocus = () => next.focus();
    document.querySelector("input")!.focus();
    const done = app.run({ type: "focusPane", side: "right" });
    expect(document.activeElement).toBe(next);
    await done;
  });
});
