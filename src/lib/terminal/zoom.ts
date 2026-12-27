// Zoom with the wheel and the keys: for this window and this run, never saved, as in Windows Terminal.
import type { Settings } from "../contract";

export type Zoom = "in" | "out" | "reset";

/** The limits of the backend. */
export const FONT_SIZE_MIN = 6;
export const FONT_SIZE_MAX = 72;
/** A notch of a mouse wheel is 100 or more; a touchpad adds up to this. */
const WHEEL_STEP = 50;

const clamp = (size: number) => Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, size));

export const zoomedSize = (size: number, zoom: "in" | "out") => clamp(size + (zoom === "in" ? 1 : -1));

export class WheelZoom {
  private turned = 0;

  /** One step at most for each event, so that a notch is one step. */
  turn(deltaY: number): Zoom | null {
    if (Math.sign(deltaY) !== Math.sign(this.turned)) this.turned = 0;
    this.turned += deltaY;
    if (Math.abs(this.turned) < WHEEL_STEP) return null;
    const zoom = this.turned < 0 ? "in" : "out";
    this.turned = 0;
    return zoom;
  }
}

/** What is added to the saved size. */
export class FontZoom {
  private offset = 0;

  /** Whether the size shown changes, given the saved one. */
  step(saved: number, zoom: Zoom): boolean {
    const shown = clamp(saved + this.offset);
    const next = zoom === "reset" ? saved : zoomedSize(shown, zoom);
    this.offset = next - saved;
    return next !== shown;
  }

  /** Another size saved takes over from the zoom. */
  follow(before: Settings, after: Settings): void {
    if (before.fontSize !== after.fontSize) this.offset = 0;
  }

  /** The settings as the terminals show them. */
  over(settings: Settings): Settings {
    return this.offset ? { ...settings, fontSize: clamp(settings.fontSize + this.offset) } : settings;
  }
}
