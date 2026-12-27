// Writes THIRD-PARTY-NOTICES.md: the licenses of everything the shipped app contains, taken
// from the packages on disk. Needs `npm ci` and a filled Cargo cache; works offline.
// `--check` writes nothing and exits 1 when the file is out of date.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = join(root, "THIRD-PARTY-NOTICES.md");
const target = "x86_64-pc-windows-msvc";
// The packages whose executables are shipped: dogear.exe and dogear-hook.exe.
const shipped = ["dogear", "dogear-claude"];
// Dev dependencies of which code ends up in the frontend bundle all the same: the Svelte
// runtime, and the module preload polyfill of Vite. Their own dependencies do not. Check
// this list against the module list of `vite build` when the build setup changes.
const bundledDev = ["svelte", "vite"];

const read = (file) =>
  readFileSync(file, "utf8").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byName = (a, b) => compare(a.name, b.name) || compare(a.version, b.version);

function cargo(...args) {
  const result = spawnSync("cargo", [...args, "--offline", "--locked"], {
    cwd: join(root, "src-tauri"),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(result.error?.message ?? result.stderr);
  return result.stdout;
}

// --- License expressions ---

// Which side of an `OR` is taken, best first.
const preference = ["MIT", "MIT-0", "BSD-2-Clause", "BSD-3-Clause", "Zlib", "Apache-2.0"];

// How the text of a license is recognised.
const wording = {
  MIT: /Permission is hereby granted, free of charge/i,
  "BSD-2-Clause": /Redistribution and use in source and binary forms/i,
  "BSD-3-Clause": /Redistribution and use in source and binary forms/i,
  Zlib: /provided 'as-is'/i,
  "Apache-2.0": /Apache License/i,
  "MPL-2.0": /Mozilla Public License/i,
  "Unicode-3.0": /UNICODE LICENSE/i,
  "CC0-1.0": /CC0 1\.0 Universal/i,
};
const holds = (text, id) => wording[id]?.test(text.replace(/\s+/g, " ")) ?? false;

/**
 * The SPDX ids that apply once every choice in the expression is made. A choice whose text
 * the package ships (`shippedText`) goes before one it only names.
 */
function choose(expression, shippedText) {
  // Old crates write `A/B` for `A OR B`.
  const tokens = expression.replace(/\s*\/\s*/g, " OR ").match(/\(|\)|[^\s()]+/g) ?? [];
  let at = 0;
  const rank = (ids) =>
    Math.max(
      ...ids.map((id) => {
        const order = preference.includes(id) ? preference.indexOf(id) : 99;
        return shippedText && !holds(shippedText, id) ? order + 100 : order;
      }),
    );
  function either() {
    let best = all();
    while (tokens[at] === "OR") {
      at++;
      const other = all();
      if (rank(other) < rank(best)) best = other;
    }
    return best;
  }
  function all() {
    let ids = one();
    while (tokens[at] === "AND") {
      at++;
      ids = [...ids, ...one()];
    }
    return ids;
  }
  function one() {
    if (tokens[at] !== "(") {
      let id = tokens[at++];
      if (tokens[at] === "WITH") {
        id += ` WITH ${tokens[at + 1]}`;
        at += 2;
      }
      return [id];
    }
    at++;
    const ids = either();
    at++;
    return ids;
  }
  return [...new Set(either())];
}

// --- License files ---

const licenseName = /^(licen[cs]e|copying|copyright|notice|unlicense)([-._].*)?$/i;
const marks = {
  MIT: /mit/i,
  "Apache-2.0": /apache/i,
  "BSD-2-Clause": /bsd/i,
  "BSD-3-Clause": /bsd/i,
  "Unicode-3.0": /unicode/i,
  Zlib: /zlib/i,
};

function packageFiles(folder) {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && licenseName.test(entry.name))
    .map((entry) => entry.name)
    .filter((name) => !/\.spdx$/i.test(name))
    .sort();
}

/** The files of a package that carry the terms of the chosen ids. */
function licenseFiles(folder, ids) {
  const found = packageFiles(folder);
  const notice = found.filter((name) => /^(notice|copyright)/i.test(name));
  const terms = found.filter((name) => !notice.includes(name));
  const wanted = new Set();
  for (const id of ids) {
    const named = terms.filter((name) => marks[id]?.test(name));
    // Without a file named after the id, the general ones hold its text.
    const others = Object.values(marks);
    const general = terms.filter((name) => !others.some((mark) => mark.test(name)));
    for (const name of named.length ? named : general.length ? general : terms) wanted.add(name);
  }
  return terms.length ? [...[...wanted].sort(), ...notice] : [];
}

// --- Texts for packages that ship none ---

const mit = (holder) => `MIT License

${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const bsd3 = (holder, names) => `${holder}

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

   * Redistributions of source code must retain the above copyright notice,
this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above copyright notice,
this list of conditions and the following disclaimer in the documentation
and/or other materials provided with the distribution.
   * ${names} may not be used to endorse or promote products derived from this
software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`;

/** The standard text of an id, with the authors the manifest names as holders. */
function standardText(entry, id) {
  const authors = entry.authors.map((author) => author.replace(/\s*<[^>]*>/g, "")).join(", ");
  const holder = `Copyright (c) ${authors || `the authors of ${entry.name}`}`;
  if (id === "MIT") return mit(holder);
  if (id === "BSD-3-Clause") {
    return bsd3(holder, "The names of the copyright holders and contributors");
  }
  throw new Error(`${entry.name} ships no license file and there is no standard text for ${id}`);
}
// --- What is shipped ---

function rustEntries() {
  const metadata = JSON.parse(
    cargo("metadata", "--format-version", "1", "--filter-platform", target),
  );
  const own = new Set(metadata.workspace_members);
  // `cargo tree` resolves features as a build does; `no-proc-macro` leaves out what only
  // runs inside the compiler, and `normal` what only build scripts and tests use.
  const linked = new Set(
    cargo(
      "tree",
      "--target",
      target,
      ...shipped.flatMap((name) => ["-p", name]),
      "-e",
      "normal,no-proc-macro",
      "--prefix",
      "none",
      "-f",
      "{p}",
    )
      .split("\n")
      .map((line) => line.split(" ").slice(0, 2).join(" ").trim()),
  );
  return metadata.packages
    .filter((p) => !own.has(p.id) && linked.has(`${p.name} v${p.version}`))
    .map((p) => ({
      name: p.name,
      version: p.version,
      license: p.license,
      repository: p.repository ?? `https://crates.io/crates/${p.name}`,
      authors: p.authors,
      folder: dirname(p.manifest_path),
    }))
    .sort(byName);
}

function npmEntries() {
  const manifest = JSON.parse(read(join(root, "package.json")));
  const lock = JSON.parse(read(join(root, "package-lock.json"))).packages;
  const paths = new Set(bundledDev.map((name) => `node_modules/${name}`));
  const queue = Object.keys(manifest.dependencies).map((name) => `node_modules/${name}`);
  while (queue.length) {
    const path = queue.pop();
    if (paths.has(path)) continue;
    paths.add(path);
    for (const name of Object.keys(lock[path].dependencies ?? {})) {
      const nested = `${path}/node_modules/${name}`;
      queue.push(lock[nested] ? nested : `node_modules/${name}`);
    }
  }
  return [...paths]
    .map((path) => {
      const folder = join(root, path);
      const own = JSON.parse(read(join(folder, "package.json")));
      if (own.version !== lock[path].version) {
        throw new Error(`${own.name} on disk is not the locked version; run npm ci`);
      }
      const url = own.repository?.url ?? own.repository ?? "";
      return {
        name: own.name,
        version: own.version,
        license: own.license,
        repository: url.replace(/^git\+/, "").replace(/\.git$/, "") ||
          `https://www.npmjs.com/package/${own.name}`,
        authors: own.author ? [own.author.name ?? own.author] : [],
        folder,
      };
    })
    .sort(byName);
}

/** The license texts of a package, and what has to be said about them. */
function texts(entry) {
  if (!entry.license) throw new Error(`${entry.name} declares no license`);
  const shippedText = packageFiles(entry.folder)
    .map((file) => read(join(entry.folder, file)))
    .join("\n");
  entry.ids = choose(entry.license, shippedText);
  const files = licenseFiles(entry.folder, entry.ids);
  if (!files.length) {
    entry.note = "ships no license file; standard text";
    return entry.ids.map((id) => standardText(entry, id));
  }
  const result = files.map((file) => {
    let text = read(join(entry.folder, file));
    // Vite lists the licenses of its own build tools after its own; only Vite's polyfill
    // is in the bundle.
    if (entry.name === "vite") text = text.split("# Licenses of bundled dependencies")[0];
    return text;
  });
  const missing = entry.ids.find((id) => !result.some((text) => holds(text, id)));
  if (missing) throw new Error(`${entry.name}: none of ${files.join(", ")} holds ${missing}`);
  return result;
}

/** Code inside a package that has a copyright holder its license file does not name. */
function embedded(entry) {
  if (entry.name !== "@xterm/xterm" || !existsSync(join(entry.folder, "src", "vs"))) return [];
  entry.note = "contains code from Visual Studio Code (Microsoft, MIT)";
  return [mit("Copyright (c) Microsoft Corporation. All rights reserved.")];
}

// --- The file ---

function render() {
  const rust = rustEntries();
  const npm = npmEntries();
  const groups = new Map();
  function add(entry, text) {
    const clean = text.replace(/[ \t]+$/gm, "").replace(/^\n+|\s+$/g, "");
    // Copies that differ only in wrapping or indentation are one text.
    const key = clean.replace(/\s+/g, " ");
    if (!groups.has(key)) groups.set(key, { text: clean, users: new Set() });
    const group = groups.get(key);
    group.users.add(`${entry.name} ${entry.version}`);
    (entry.groups ??= new Set()).add(group);
  }

  const vendor = join(root, "src-tauri", "vendor", "conpty");
  const version = /Version of both files: ([\d.]+?)\.\s/.exec(read(join(vendor, "PROVENANCE.md")));
  if (!version) throw new Error("PROVENANCE.md does not state the ConPTY version");
  const conpty = {
    name: "ConPTY (conpty.dll, OpenConsole.exe)",
    version: version[1],
    license: "MIT",
    repository: "https://github.com/microsoft/terminal",
    ids: ["MIT"],
    note: "unmodified binaries, taken from the npm package node-pty 1.1.0; [Microsoft's own notices](https://github.com/microsoft/terminal/blob/main/NOTICE.md)",
  };
  add(conpty, read(join(vendor, "LICENSE")));
  add(conpty, read(join(vendor, "LICENSE.node-pty")));

  const loader = rust.find((entry) => entry.name === "webview2-com-sys");
  const webview = loader && {
    name: "Microsoft WebView2 Loader (WebView2LoaderStatic.lib)",
    version: `from webview2-com-sys ${loader.version}`,
    license: "BSD-3-Clause",
    repository: "https://www.nuget.org/packages/Microsoft.Web.WebView2",
    ids: ["BSD-3-Clause"],
    note: "linked statically; the crate ships no text of Microsoft's license",
  };
  if (webview) {
    add(
      webview,
      bsd3(
        "Copyright (C) Microsoft Corporation. All rights reserved.",
        "The name of Microsoft Corporation, or the names of its contributors",
      ),
    );
  }

  const std = {
    name: "Rust standard library",
    version: "of the toolchain that built the app",
    license: "MIT OR Apache-2.0",
    repository: "https://github.com/rust-lang/rust",
    ids: ["MIT"],
    note: "linked statically",
  };
  add(std, mit("Copyright (c) The Rust Project Developers (see https://thanks.rust-lang.org)"));

  for (const entry of [...rust, ...npm]) {
    for (const text of [...texts(entry), ...embedded(entry)]) add(entry, text);
  }

  const sorted = [...groups.entries()].sort((a, b) => compare(a[0], b[0])).map(([, g]) => g);
  sorted.forEach((group, index) => (group.number = index + 1));

  const table = (entries) => [
    "| Name | Version | License | Used under | Source | Texts | Note |",
    "|---|---|---|---|---|---|---|",
    ...entries.map((entry) => {
      const numbers = [...entry.groups].map((g) => g.number).sort((a, b) => a - b);
      const links = numbers.map((n) => `[${n}](#text-${n})`).join(", ");
      return `| ${entry.name} | ${entry.version} | ${entry.license} | ${entry.ids.join(" AND ")} | ${entry.repository} | ${links} | ${entry.note ?? ""} |`;
    }),
  ];

  const mplEntries = rust.filter((entry) => entry.ids.includes("MPL-2.0"));
  const lines = [
    "# Third-party notices",
    "",
    "DogEar contains the third-party software listed here, each part under its own license.",
    "Where a package offers a choice of licenses, DogEar takes it under the one in the",
    '"Used under" column: MIT wherever MIT is offered (as in "MIT OR Apache-2.0").',
    "",
    "This file is generated by `node scripts/third-party-notices.mjs`. Do not edit it.",
    "",
    "## Source code of the MPL-2.0 components",
    "",
    "These are included unmodified, in executable form, under the Mozilla Public License 2.0.",
    "Their source code is available at the addresses below, under that license.",
    "",
    ...mplEntries.map(
      (e) => `- ${e.name} ${e.version}: https://crates.io/api/v1/crates/${e.name}/${e.version}/download`,
    ),
    "",
    "## Binaries and libraries shipped with the app",
    "",
    "The colour schemes built into DogEar, other than its own, come from `defaults.json` of",
    "Windows Terminal (MIT, Copyright (c) Microsoft Corporation).",
    "",
    ...table([conpty, ...(webview ? [webview] : []), std]),
    "",
    "## The installer",
    "",
    "The installer is made with [NSIS](https://nsis.sourceforge.io), Copyright (C) 1999-2026",
    "Contributors, under the zlib/libpng license. Its LZMA module is under the Common Public",
    "License 1.0, with an exception that allows linking it into an installer. The",
    "[nsis_tauri_utils](https://github.com/tauri-apps/nsis-tauri-utils) plugin is used under",
    "the MIT license, Copyright (c) 2019 - 2022 Tauri Programme within The Commons Conservancy.",
    "",
    "## Rust crates",
    "",
    ...table(rust),
    "",
    "## npm packages in the frontend",
    "",
    ...table(npm),
    "",
    "## License texts",
  ];
  for (const group of sorted) {
    // A fence longer than any run of backticks inside the text.
    const fence = "`".repeat(
      Math.max(3, ...(group.text.match(/`+/g) ?? []).map((run) => run.length + 1)),
    );
    lines.push(
      "",
      `### Text ${group.number}`,
      "",
      `Used by: ${[...group.users].sort().join(", ")}`,
      "",
      `${fence}text`,
      group.text,
      fence,
    );
  }
  return `${lines.join("\n")}\n`;
}

const next = render();
if (process.argv.includes("--check")) {
  // A checkout may have turned the line ends into CRLF.
  if (!existsSync(output) || read(output) !== next) {
    console.error("THIRD-PARTY-NOTICES.md is out of date: run node scripts/third-party-notices.mjs");
    process.exit(1);
  }
} else {
  writeFileSync(output, next);
}
