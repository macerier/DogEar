// @vitest-environment node
// @ts-nocheck: a script of Node, whose types the page does not have.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { refusedConfigFolder } from "../../scripts/e2e/lib/config-folder.mjs";

describe("the configuration folder of a test run", () => {
  it("is refused when only the registry names it", () => {
    const folder = mkdtempSync(join(tmpdir(), "dogear-config-"));
    try {
      expect(refusedConfigFolder(folder, {}, () => [])).toBeNull();
      expect(refusedConfigFolder(folder, {}, () => [folder.toUpperCase()])).toContain("your own");
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});
