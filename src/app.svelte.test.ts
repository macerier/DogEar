// The whole page with the real terminals: that each part of the main window is given to the others.
import { flushSync, mount, tick, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App.svelte";
import { FakeBackend, makeProject, makeTab } from "./lib/testing/fakeBackend";
import { FakeFiles } from "./lib/testing/fakeFiles";
import { menu } from "./components/menu";

vi.hoisted(() => (HTMLCanvasElement.prototype.getContext = () => null));
const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
  await tick();
  flushSync();
};
class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", Observer);
  const query = { matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} };
  vi.stubGlobal("matchMedia", () => query);
  Element.prototype.scrollIntoView ??= () => {};
});
let mounted: Record<string, unknown> | undefined;
afterEach(async () => {
  if (mounted) await unmount(mounted);
  mounted = undefined;
  menu.set(null);
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("starts with the terminal of the active tab in its host, and takes keys, menus and the focus", async () => {
  const backend = new FakeBackend([makeProject("p", [makeTab("a"), makeTab("b")])]);
  mounted = mount(App, { target: document.body, props: { backend, files: new FakeFiles({}) } });
  await flush();
  const terminals = () => [...document.querySelectorAll<HTMLElement>(".host > .terminal")];
  const visible = () => terminals().filter((t) => t.style.display !== "none").map((t) => t.dataset.tab);
  expect(terminals().map((t) => t.dataset.tab)).toEqual(["a", "b"]);
  expect(visible()).toEqual(["a"]);
  expect(backend.ptys.map((p) => p.tabId)).toEqual(["a", "b"]);
  const field = (tab: string) => document.querySelector<HTMLElement>(`[data-tab="${tab}"] textarea`)!;
  expect(document.activeElement).toBe(field("a"));

  const key = new KeyboardEvent("keydown", { key: "Tab", code: "Tab", ctrlKey: true, bubbles: true, cancelable: true });
  field("a").dispatchEvent(key);
  await flush();
  expect([key.defaultPrevented, visible(), document.activeElement]).toEqual([true, ["b"], field("b")]);

  const tab = document.querySelector("[data-key='tab:a']")!;
  tab.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 9, clientY: 9 }));
  await flush();
  expect(get(menu)).not.toBeNull();
  expect(document.querySelectorAll("[role=menu]")).toHaveLength(1);
  window.dispatchEvent(new Event("blur"));
  await flush();
  expect(document.querySelector("[role=menu]")).toBeNull();
});
