// The version is written in two files that can not read each other, and in their lock files.
import { describe, expect, it } from "vitest";
import pkg from "../../package.json";
import lock from "../../package-lock.json";
import tauri from "../../src-tauri/tauri.conf.json";
import cargo from "../../src-tauri/Cargo.toml?raw";
import cargoLock from "../../src-tauri/Cargo.lock?raw";
import claude from "../../src-tauri/crates/dogear-claude/Cargo.toml?raw";
import core from "../../src-tauri/crates/dogear-core/Cargo.toml?raw";
import files from "../../src-tauri/crates/dogear-files/Cargo.toml?raw";
import pty from "../../src-tauri/crates/dogear-pty/Cargo.toml?raw";

const section = (toml: string, name: string) =>
  toml.replaceAll("\r\n", "\n").split(`\n[${name}]\n`)[1]?.split("\n[")[0] ?? "";

describe("the version", () => {
  it("is the same in package.json, the Cargo workspace and the lock files", () => {
    const workspace = section(`\n${cargo}`, "workspace.package");
    expect(workspace).toContain(`version = "${pkg.version}"\n`);
    expect([lock.version, lock.packages[""].version]).toEqual([pkg.version, pkg.version]);
    for (const name of ["dogear", "dogear-claude", "dogear-core", "dogear-files", "dogear-pty"]) {
      expect(cargoLock.replaceAll("\r\n", "\n")).toContain(`name = "${name}"\nversion = "${pkg.version}"\n`);
    }
  });

  it("is inherited by every crate and read by Tauri from package.json", () => {
    for (const toml of [cargo, claude, core, files, pty]) {
      expect(section(`\n${toml}`, "package")).toContain("version.workspace = true");
    }
    expect(tauri.version).toBe("../package.json");
  });
});
