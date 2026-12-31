// Opening the legend from the sidebar and from the Sessions view, and closing it.
import { flushSync, mount, unmount } from "svelte";
import { get } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../App.svelte";
import { FakeBackend, makeProject, makeTab } from "../lib/testing/fakeBackend";
import { FakeFiles } from "../lib/testing/fakeFiles";
import { LEGEND_TITLE } from "./legend";
import { menu } from "./menu";

vi.hoisted(() => {
  HTMLCanvasElement.prototype.getContext = () => null;
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});
vi.mock("../lib/terminal/xtermView", async () => {
  const { FakeView } = await import("../lib/testing/fakeView");
  return { createXtermView: (events: never, size: never) => new FakeView(events, size) };
});

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((done) => setTimeout(done, 10));
  flushSync();
};

let mounted: ReturnType<typeof mount> | null = null;
afterEach(() => {
  if (mounted) void unmount(mounted);
  mounted = null;
  menu.set(null);
  document.body.innerHTML = "";
});

async function show() {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  const backend = new FakeBackend([makeProject("p1", [makeTab("t")])]);
  mounted = mount(App, { target: document.body, props: { backend, files: new FakeFiles({}) } });
  await settle();
  return backend;
}
const find = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const legend = () => document.querySelector("dialog.legend");
const cancel = async () => {
  legend()!.dispatchEvent(new Event("cancel", { cancelable: true }));
  await settle();
};

describe("opening the legend", () => {
  it("from the menu of the sidebar, asked for on the gear by key, and back to the gear", async () => {
    await show();
    const gear = find(".gear");
    gear.focus();
    gear.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await settle();
    expect(get(menu)!.items.at(-1)!.label).toBe(LEGEND_TITLE);
    [...document.querySelectorAll<HTMLElement>("[role=menu] button")]
      .find((b) => b.textContent!.includes(LEGEND_TITLE))!
      .click();
    await settle();
    expect(legend()).not.toBeNull();
    await cancel();
    expect(legend()).toBeNull();
    expect(document.activeElement).toBe(gear);
  });

  it("from the menu of a section heading", async () => {
    await show();
    find('[data-section="projects"] [data-section-head]').dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    await settle();
    expect(get(menu)!.items.at(-1)!.label).toBe(LEGEND_TITLE);
  });

  it("from the Sessions view, where Escape closes the legend alone", async () => {
    await show();
    find(".sidebar button.sessions").click();
    await settle();
    const help = find(`.sessions button[aria-label="${LEGEND_TITLE}"]`);
    help.focus();
    help.click();
    await settle();
    legend()!.querySelector("button")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await settle();
    expect(find(".sessions h2")).not.toBeNull();
    await cancel();
    expect(legend()).toBeNull();
    expect(find(".sessions h2")).not.toBeNull();
    expect(document.activeElement).toBe(help);
  });
});
