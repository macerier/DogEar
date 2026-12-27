import { describe, expect, it, vi } from "vitest";
import { isWebUrl, LinkRegistry, openOnCtrlClick } from "./links";

const click = (ctrlKey: boolean, button = 0) => ({ ctrlKey, button }) as MouseEvent;

describe("links", () => {
  it("opens web URLs on Ctrl+click only", () => {
    const open = vi.fn();
    openOnCtrlClick(open)(click(false), "https://example.com");
    openOnCtrlClick(open)(click(true, 2), "https://example.com");
    openOnCtrlClick(open)(click(true), "file:///c:/x");
    openOnCtrlClick(open)(click(true), "https://example.com");
    expect(open.mock.calls).toEqual([["https://example.com"]]);
    expect(isWebUrl("javascript:alert(1)")).toBe(false);
  });

  it("attaches every registered provider and disposes them together", () => {
    const dispose = vi.fn();
    const registry = new LinkRegistry<string>();
    registry.register(() => ({ dispose }));
    registry.register(() => ({ dispose }));
    registry.attach("terminal").dispose();
    expect(dispose).toHaveBeenCalledTimes(2);
  });
});
