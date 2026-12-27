import { describe, expect, it } from "vitest";
import { FakeView } from "../testing/fakeView";
import { WebglPool } from "./webglPool";

const view = () => new FakeView({ data() {}, resize() {}, paste() {} });

describe("WebglPool", () => {
  it("keeps WebGL only on the most recently shown terminals", () => {
    const pool = new WebglPool(2);
    const [a, b, c] = [view(), view(), view()];
    pool.shown("a", a);
    pool.shown("b", b);
    pool.shown("a", a);
    pool.shown("c", c);
    expect([a.webgl, b.webgl, c.webgl]).toEqual([true, false, true]);
    expect(a.webglAttached).toBe(1);
  });

  it("never uses WebGL with a limit of zero", () => {
    const a = view();
    new WebglPool(0).shown("a", a);
    expect(a.webglAttached).toBe(0);
  });

  it("falls back quietly on context loss and retries at the next show", () => {
    const pool = new WebglPool(2);
    const a = view();
    pool.shown("a", a);
    a.loseContext!();
    expect(a.webgl).toBe(false);
    pool.shown("a", a);
    expect(a.webgl).toBe(true);
  });

  it("frees the slot of a removed terminal", () => {
    const pool = new WebglPool(1);
    const a = view();
    pool.shown("a", a);
    pool.remove("a");
    expect(a.webgl).toBe(false);
  });

  it("survives a renderer that cannot start", () => {
    const a = view();
    a.attachWebgl = () => null as never;
    expect(() => new WebglPool(1).shown("a", a)).not.toThrow();
  });
});
