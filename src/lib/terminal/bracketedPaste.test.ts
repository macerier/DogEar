// The paste rule relies on the mode xterm tracks: on while Claude runs, off once it has left.
import { Terminal } from "@xterm/xterm";
import { describe, expect, it, vi } from "vitest";
import { decidePaste } from "./paste";

// jsdom has no canvas and says so loudly; xterm only probes it.
vi.hoisted(() => (HTMLCanvasElement.prototype.getContext = () => null));

describe("multi-line paste around Claude", () => {
  const terminal = new Terminal();
  const write = (data: string) => new Promise<void>((done) => terminal.write(data, done));
  const decide = () =>
    decidePaste({
      text: "a\nb",
      hasImage: false,
      confirmSetting: true,
      bracketed: terminal.modes.bracketedPasteMode,
    });

  it("asks in the shell, not while the program has bracketed paste on, and again after it", async () => {
    expect(decide()).toBe("confirm");
    await write("\x1b[?2004h");
    expect(decide()).toBe("paste");
    await write("\x1b[?2004l");
    expect(decide()).toBe("confirm");
  });
});
