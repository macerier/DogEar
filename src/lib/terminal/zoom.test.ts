import { describe, expect, it } from "vitest";
import { makeSettings } from "../testing/fakeBackend";
import { FontZoom, WheelZoom, zoomedSize } from "./zoom";

describe("zoomedSize", () => {
  it("steps by a pixel within what the backend takes", () => {
    expect(zoomedSize(14, "in")).toBe(15);
    expect(zoomedSize(14, "out")).toBe(13);
    expect(zoomedSize(72, "in")).toBe(72);
    expect(zoomedSize(6, "out")).toBe(6);
    expect(zoomedSize(71.5, "in")).toBe(72);
  });
});

describe("WheelZoom", () => {
  it("takes one step for a notch of a mouse, whatever its size", () => {
    const wheel = new WheelZoom();
    expect(wheel.turn(-100)).toBe("in");
    expect(wheel.turn(-400)).toBe("in");
    expect(wheel.turn(133)).toBe("out");
  });

  it("adds up the small steps of a touchpad", () => {
    const wheel = new WheelZoom();
    const turns = Array.from({ length: 6 }, () => wheel.turn(-20));
    expect(turns).toEqual([null, null, "in", null, null, "in"]);
    wheel.turn(-40);
    // Turning back starts over.
    expect(wheel.turn(20)).toBeNull();
    expect(wheel.turn(0)).toBeNull();
  });
});

describe("FontZoom", () => {
  const saved = makeSettings({ fontSize: 16 });

  it("shows the saved size moved by the steps taken", () => {
    const zoom = new FontZoom();
    expect(zoom.over(saved)).toBe(saved);
    expect(zoom.step(16, "in")).toBe(true);
    expect(zoom.step(16, "in")).toBe(true);
    expect(zoom.over(saved).fontSize).toBe(18);
    expect(saved.fontSize).toBe(16);
  });

  it("goes back to the saved size, not to the default one", () => {
    const zoom = new FontZoom();
    zoom.step(16, "out");
    expect(zoom.step(16, "reset")).toBe(true);
    expect(zoom.over(saved).fontSize).toBe(16);
    expect(zoom.step(16, "reset")).toBe(false);
  });

  it("does not count steps past a limit", () => {
    const zoom = new FontZoom();
    expect(zoom.step(72, "in")).toBe(false);
    zoom.step(71, "in");
    zoom.step(71, "in");
    zoom.step(71, "out");
    expect(zoom.over(makeSettings({ fontSize: 71 })).fontSize).toBe(71);
  });

  it("forgets the steps when another size is saved, and only then", () => {
    const zoom = new FontZoom();
    zoom.step(16, "in");
    zoom.follow(saved, makeSettings({ fontSize: 16, scrollback: 10 }));
    expect(zoom.over(saved).fontSize).toBe(17);
    zoom.follow(saved, makeSettings({ fontSize: 20 }));
    expect(zoom.over(makeSettings({ fontSize: 20 })).fontSize).toBe(20);
  });
});
