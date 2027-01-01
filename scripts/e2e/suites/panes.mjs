// Split panes in the running application, driven by the mouse and the keyboard.
//
// Nothing here reads or writes the clipboard: what a copy would put there is recorded instead,
// and a paste arrives as an event carrying its own text.
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as app from "../lib/app.mjs";
import {
  claudeProfile, claudeSetup, newClaudeTab, nextStart, quit, savedState, say, starts, startWith, tabOf,
} from "../lib/claude.mjs";
import { check, gone, onScreen, sleep, tree, until, waitExit, win } from "../lib/harness.mjs";
import {
  activeProject, at, barTab, boxOf, choose, chord, click, clickOn, countResizes, doubleClick, drag,
  focusPane, handle, header, hears, insert, layoutOf, line, menuItems, middle, mouse, openMenu,
  paneOf, resized, shows, sizesOf, sizesTold, textOf, told, treeOf, treeTab, zoneBox,
} from "../lib/panes.mjs";
import { hexProgram, node } from "../lib/terminal.mjs";
import { addProject, cmdState, folders } from "./basic.mjs";
import { drag as fileDrag, outward, says } from "./drop.mjs";
import { moveBack, moveOut } from "./windows.mjs";

const json = JSON.stringify;
const js = app.evaluate;

/** A running application with one project of `count` shell tabs, named a, b, c... */
async function setUp(dir, count, folder = "alpha") {
  const state = cmdState(dir);
  const one = await app.start(state);
  return { ...(await inProject(one, dir, count, folder)), one, state };
}

async function inProject(one, dir, count, folder) {
  const [path] = folders(dir, folder);
  const project = await addProject(one, path, count);
  const ids = project.tabs.map((t) => t.id);
  const names = Object.fromEntries(ids.map((id, i) => [id, "abcdefg"[i]]));
  const tab = Object.fromEntries(ids.map((id, i) => ["abcdefg"[i], id]));
  await app.sees(one, />/);
  return { path, project, ids, names, tab };
}

/** Two by two: row(column(last,b), column(a,c)). */
async function quad({ one, names, tab }) {
  const last = Object.values(tab).at(-1);
  await chord(one, "Ctrl+Shift+E");
  await shows(one, names, `row(${names[last]},a)`);
  await focusPane(one, last);
  await chord(one, "Ctrl+Shift+O");
  await shows(one, names, `row(column(${names[last]},b),a)`);
  await focusPane(one, tab.a);
  await chord(one, "Ctrl+Shift+O");
  await shows(one, names, `row(column(${names[last]},b),column(a,c))`);
}

const near = (a, b, what) =>
  check(["x", "y", "width", "height"].every((k) => Math.abs(a[k] - b[k]) <= 2), `${what}: ${json(a)} is not ${json(b)}`);

/** Header and content of a pane together. */
async function wholePane(one, tab) {
  const { headers, terminals, editors } = await layoutOf(one);
  const content = terminals[tab] ?? editors[tab];
  const head = headers[tab];
  check(content && head, "the tab is in no pane");
  return { x: head.x, y: head.y, width: head.width, height: content.y + content.height - head.y };
}

async function splitting(dir) {
  const ctx = await setUp(dir, 4);
  const { one, names, tab } = ctx;

  // From the menu: a hidden tab goes beside the focused pane.
  await openMenu(one, barTab(tab.c));
  await choose(one, "Split right");
  await shows(one, names, "row(d,c)", "after the menu");
  await until("the keyboard in the new pane", async () => (await layoutOf(one)).keyboard === tab.c);

  // From a shortcut, on a visible tab: it stays and the next hidden one comes beside it.
  await focusPane(one, tab.d);
  await chord(one, "Ctrl+Shift+O");
  await shows(one, names, "row(column(d,a),c)", "after the shortcut");

  // A drag given up with Escape.
  const below = async (id) => at(await wholePane(one, id), 0.5, 0.92);
  await drag(one, await handle(one, barTab(tab.b)), await below(tab.c), {
    release: false,
    async during() {
      check(await zoneBox(one), "no zone while dragging");
      await chord(one, "Escape");
      await sleep(100);
      check(!(await zoneBox(one)), "a zone after Escape");
    },
  });
  await mouse(one, "mouseReleased", await below(tab.c));
  await sleep(200);
  check((await treeOf(one, names)) === "row(column(d,a),c)", "Escape changed the panes");
  check(!(await textOf(one, tab.c)).includes("^["), "Escape reached the program");

  // From the bar to an edge.
  const target = await wholePane(one, tab.c);
  await drag(one, await handle(one, barTab(tab.b)), await below(tab.c), {
    async during() {
      const zone = await zoneBox(one);
      check(zone && Math.abs(zone.y - (target.y + target.height / 2)) <= 3 && Math.abs(zone.width - target.width) <= 2,
        `the zone is ${json(zone)} over ${json(target)}`);
    },
  });
  await shows(one, names, "row(column(d,a),column(c,b))", "after the drag from the bar");
  await until("the keyboard in the dropped pane", async () => (await layoutOf(one)).keyboard === tab.b);

  // A header onto the centre of another pane: they change places.
  await drag(one, await handle(one, header(tab.d)), middle(await paneOf(one, tab.b)));
  await shows(one, names, "row(column(b,a),column(c,d))", "after a header onto the centre");

  // The button of a header closes its pane.
  await clickOn(one, `.frame[data-pane="${tab.c}"] [aria-label="Close pane"]`);
  await shows(one, names, "row(column(b,a),d)", "after closing a pane");
  check((await activeProject(one)).tabs.length === 4, "closing a pane closed its tab");

  // From the tree to an edge.
  await drag(one, await handle(one, treeTab(tab.c)), at(await wholePane(one, tab.d), 0.5, 0.08));
  await shows(one, names, "row(column(b,a),column(c,d))", "after the drag from the tree to an edge");

  // From the tree to the centre: a hidden tab takes the pane.
  await clickOn(one, `.frame[data-pane="${tab.a}"] [aria-label="Close pane"]`);
  await shows(one, names, "row(b,column(c,d))");
  await drag(one, await handle(one, treeTab(tab.a)), middle(await paneOf(one, tab.b)));
  await shows(one, names, "row(a,column(c,d))", "after the drag from the tree to the centre");

  // A header to an edge.
  await drag(one, await handle(one, header(tab.a)), at(await wholePane(one, tab.d), 0.5, 0.92));
  await shows(one, names, "column(c,d,a)", "after a header to an edge");

  // Down to one pane; there the active tab itself can be split off.
  await focusPane(one, tab.a);
  await chord(one, "Ctrl+Shift+Q");
  await shows(one, names, "column(c,d)");
  await chord(one, "Ctrl+Shift+Q");
  await shows(one, names, "-");
  const shown = (await activeProject(one)).activeTabId;
  const area = (await layoutOf(one)).area;
  await drag(one, await handle(one, barTab(shown)), at(area, 0.95, 0.5));
  await until("two panes", async () => /^row\([a-d],[a-d]\)$/.test(await treeOf(one, names)));
  check((await treeOf(one, names)).endsWith(`,${names[shown]})`), "the dragged tab is not on the right");
  await gone(await app.quit(one));
  return "menu, shortcut, Escape, bar and tree to edge and centre, header to centre and edge, one pane";
}

async function refused(dir) {
  const ctx = await setUp(dir, 3);
  const { one, names, tab } = ctx;
  await win("sizes", one.window.hwnd, "660x430");
  await sleep(500);
  const area = (await layoutOf(one)).area;
  check(area.width < 441 && area.height >= 241, `the area is ${area.width}x${area.height}`);

  await openMenu(one, barTab(tab.a));
  const items = await menuItems(one);
  const right = items.find((i) => i.label === "Split right");
  const down = items.find((i) => i.label === "Split down");
  check(right.disabled && right.title === "Not enough room: a pane would get too small", json(right));
  check(!down.disabled && !down.title, json(down));
  await chord(one, "Escape");

  await focusPane(one, tab.c);
  await chord(one, "Ctrl+Shift+E");
  await sleep(300);
  check((await treeOf(one, names)) === "-", "a refused shortcut split the area");
  await drag(one, await handle(one, barTab(tab.a)), at(area, 0.95, 0.5), {
    async during() {
      check(!(await zoneBox(one)), "a zone for a refused split");
    },
  });
  await sleep(200);
  check((await treeOf(one, names)) === "-", "a refused drop split the area");

  await focusPane(one, tab.c);
  await chord(one, "Ctrl+Shift+O");
  await shows(one, names, "column(c,a)");
  await openMenu(one, barTab(tab.b));
  check((await menuItems(one)).find((i) => i.label === "Split down").disabled, "a third pane fits");
  await chord(one, "Escape");
  await win("sizes", one.window.hwnd, "1200x800");
  await gone(await app.quit(one));
  return `area ${Math.round(area.width)}x${Math.round(area.height)}: right refused with its reason, down until the panes are low`;
}

async function sizes(dir) {
  const ctx = await setUp(dir, 4);
  const { one, names, tab, ids } = ctx;
  await quad(ctx);
  const each = async () => {
    const out = [];
    for (const id of ids) out.push(`${names[id]} ${await told(one, dir, id)}`);
    return out.join(", ");
  };
  const first = await each();
  await countResizes(one);
  const once = async (what) => {
    await sleep(500);
    const got = (await resized(one)).map((id) => names[id]).sort().join("");
    check(got === "abcd", `${what}: sizes were told to ${got || "nobody"}`);
  };
  const upright = async () => (await layoutOf(one)).separators.find((s) => s.height > s.width);

  const before = await layoutOf(one);
  const line = await upright();
  const from = at(line, 0.5, 0.25);
  await drag(one, from, { x: from.x - 100, y: from.y }, {
    async during() {
      // Only a size that rests is told while the separator is held.
      check((await resized(one)).length === 0, "a program was told while the separator moved");
    },
  });
  await until("the sizes to be stored", async () => (await sizesOf(one))[0] < 0.45);
  await once("after the drag");
  near((await paneOf(one, tab.d)), { ...before.terminals[tab.d], width: before.terminals[tab.d].width - 100 }, "the left pane");
  const dragged = await each();
  // A snapshot in the middle of a drag leaves it as it is.
  const again = at(await upright(), 0.5, 0.25);
  await drag(one, again, { x: again.x + 30, y: again.y }, {
    async during() {
      const wide = (await paneOf(one, tab.d)).width;
      await app.command(one, "tabRename", tab.a, "renamed");
      await sleep(300);
      check((await paneOf(one, tab.d)).width === wide, "a snapshot undid the drag");
    },
  });
  await sleep(300);
  await resized(one);

  // Clear of the middle, where the other separators meet it.
  const handleAt = at(await upright(), 0.5, 0.25);
  await click(one, handleAt);
  await click(one, handleAt, { clickCount: 2 });
  await until("even panes after a double click", async () => Math.abs((await sizesOf(one))[0] - 0.5) < 1e-6);
  await once("after the double click");

  // By keyboard: from the project list on, to the separator.
  await focusPane(one, tab.a);
  const on = () => js(one, `document.activeElement?.getAttribute("role") === "separator" && document.activeElement.getAttribute("aria-orientation")`);
  const reached = await tabBack(one, async () => (await on()) === "vertical", "the separator");
  await resized(one);
  const width = (await paneOf(one, tab.d)).width;
  await chord(one, "Left");
  await until("a narrower pane", async () => Math.abs((await paneOf(one, tab.d)).width - (width - 16)) <= 1);
  await chord(one, "Right");
  await chord(one, "Right");
  await until("a wider pane", async () => Math.abs((await paneOf(one, tab.d)).width - (width + 16)) <= 1);
  await chord(one, "Enter");
  await until("even panes after Enter", async () => Math.abs((await sizesOf(one))[0] - 0.5) < 1e-6);
  await sleep(500);
  check((await resized(one)).length > 0, "the arrow keys told no program");
  await each();

  // "Even out panes" of a header menu.
  await drag(one, at(await upright(), 0.5, 0.25), { x: from.x - 80, y: from.y });
  await until("uneven panes", async () => (await sizesOf(one))[0] < 0.45);
  await openMenu(one, header(tab.a));
  await choose(one, "Even out panes");
  await until("even panes from the menu", async () => Math.abs((await sizesOf(one))[0] - 0.5) < 1e-6);
  await gone(await app.quit(one));
  return `${first}; after the drag ${dragged}; separator reached by F6 and ${reached} Shift+Tabs`;
}

const editorText = (one, id) => js(one, `__dogear.workspace.document(${json(id)})?.text() ?? null`);

async function openFile(one, path, text) {
  writeFileSync(path, text);
  await js(one, `__dogear.openFile(${json(path)}).then(() => 0)`);
  const id = await until("the file tab", async () => (await activeProject(one)).tabs.find((t) => t.file?.path === path)?.id);
  await until("the editor", async () => (await editorText(one, id)) !== null);
  await until("the editor to have the keyboard", async () => (await layoutOf(one)).keyboard === id);
  return id;
}

/** One pane: the program hears the arrows with Ctrl+Alt, and the editor adds a cursor. */
async function onePaneKeys(dir) {
  const ctx = await setUp(dir, 2);
  const { one, path, names, tab } = ctx;
  const program = await hexProgram(one, join(dir, "hex.txt"));
  const heard = [];
  for (const words of ["Ctrl+Alt+Left", "Ctrl+Alt+Up", "Ctrl+Alt+Right", "Ctrl+Alt+Down", "Ctrl+Alt+Shift+Left", "Ctrl+Alt+Shift+Down"]) {
    await chord(one, words);
    const got = await program.next();
    check(got.startsWith("1b5b"), `${words} sent ${got || "nothing"}`);
    heard.push(Buffer.from(got, "hex").toString().slice(1));
  }
  await program.end();
  check((await treeOf(one, names)) === "-", "a key split the area");

  const file = await openFile(one, join(realpathSync.native(path), "cursors.txt"), "one\ntwo\nthree\n");
  await chord(one, "Ctrl+Home");
  await chord(one, "Down");
  await chord(one, "Ctrl+Alt+Up");
  await insert(one, "Q");
  await until("two cursors upwards", async () => (await editorText(one, file)).startsWith("Qone\nQtwo\nthree"));
  await chord(one, "Escape");
  await chord(one, "Ctrl+Home");
  await chord(one, "Ctrl+Alt+Down");
  await insert(one, "W");
  await until("two cursors downwards", async () => (await editorText(one, file)).startsWith("WQone\nWQtwo\nthree"));
  await js(one, `__dogear.workspace.save(${json(file)})`);
  await gone(await app.quit(one));
  return `one pane: the program got ${heard.join(" ")}; Ctrl+Alt+Up and Down add a cursor`;
}

/**
 * To the project list and backwards from it: forwards, a terminal keeps Tab for its program.
 */
async function tabBack(one, there, what) {
  await chord(one, "F6");
  let presses = 0;
  const walked = [];
  while (!(await there())) {
    if (presses >= 40) {
      const at = await js(one, `JSON.stringify([document.activeElement?.tagName, document.activeElement?.className, document.activeElement?.closest("[data-tab]")?.dataset.tab])`);
      throw new Error(`${what} is not reached by Shift+Tab; the keyboard is on ${at}, after ${JSON.stringify(walked)}`);
    }
    walked.push(await js(one, `document.activeElement?.tagName + "." + String(document.activeElement?.className).split(" ")[0]`));
    // A focus the app still had to give, after a click or a split, can land after F6. A terminal
    // keeps Shift+Tab, so the walk starts again.
    await chord(one, walked.at(-1) === "TEXTAREA.xterm-helper-textarea" ? "F6" : "Shift+Tab");
    presses += 1;
  }
  return presses;
}

/** The keyboard on the header of a pane. */
async function onHeader(one, tab) {
  await focusPane(one, tab);
  await tabBack(one, async () => (await layoutOf(one)).header === tab, "the header");
}

async function shortcutsFrom(one, dir, kind, folder) {
  const ctx = await inProject(one, dir, 3, `from-${kind}`);
  const { names, tab } = ctx;
  const file = await openFile(one, join(realpathSync.native(ctx.path), "words.txt"), "some words\n");
  names[file] = "f";
  // row(f, column(a, b)), with c hidden.
  await chord(one, "Ctrl+Shift+E");
  await shows(one, names, "row(f,a)");
  await focusPane(one, tab.a);
  await chord(one, "Ctrl+Shift+O");
  await shows(one, names, "row(f,column(a,b))");

  const [mine, beside, away, back] =
    kind === "editor" ? [file, "a", "Right", "Left"] : [tab.a, "f", "Left", "Right"];
  const origin = {
    terminal: () => focusPane(one, tab.a),
    editor: () => focusPane(one, file),
    header: () => onHeader(one, tab.a),
  }[kind];
  const key = async (words) => {
    await origin();
    await chord(one, words);
  };
  const focused = (name) =>
    until(`the focus in ${name}`, async () => {
      const id = (await activeProject(one)).activeTabId;
      return names[id] === name && (await layoutOf(one)).keyboard === id;
    }, 5000);
  const count = async () => Object.keys((await layoutOf(one)).headers).length;

  await key(`Ctrl+Alt+${away}`);
  await focused(beside);
  if (kind !== "editor") {
    await key("Ctrl+Alt+Down");
    await focused("b");
    await chord(one, "Ctrl+Alt+Up");
    await focused("a");
    await key("Ctrl+Alt+Shift+Down");
    await shows(one, names, "row(f,column(b,a))", "moved down");
    await chord(one, "Ctrl+Alt+Shift+Up");
    await shows(one, names, "row(f,column(a,b))", "moved back");
  } else {
    await key("Ctrl+Alt+Shift+Right");
    await shows(one, names, "row(a,column(f,b))", "moved right");
    await focused("f");
    await chord(one, "Ctrl+Alt+Shift+Left");
    await shows(one, names, "row(f,column(a,b))", "moved back");
  }

  await key("Ctrl+Shift+X");
  await until("one pane maximised", async () => (await count()) === 1);
  await chord(one, "Ctrl+Shift+X");
  await until("all panes again", async () => (await count()) === 3);

  const line = (await layoutOf(one)).separators.find((s) => s.height > s.width);
  await drag(one, at(line, 0.5, 0.25), { x: line.x + 60, y: at(line, 0.5, 0.25).y });
  await until("uneven panes", async () => (await sizesOf(one))[0] > 0.52);
  await key("Ctrl+Shift+U");
  await until("even panes", async () => Math.abs((await sizesOf(one))[0] - 0.5) < 1e-6);

  await key(kind === "editor" ? "Ctrl+Shift+O" : "Ctrl+Shift+E");
  await until("a fourth pane", async () => (await count()) === 4, 5000);
  const split = await treeOf(one, names);
  await key("Ctrl+Shift+Q");
  await until("the pane to close", async () => (await count()) === 3, 5000);
  check((await activeProject(one)).tabs.length === 4, "closing a pane closed a tab");

  if (kind === "editor") {
    // The search field of the editor is part of it.
    const shown = (await activeProject(one)).activeTabId;
    const now = await layoutOf(one);
    if (!now.editors[file]) await js(one, `__dogear.placeTab(${json(shown)}, ${json(file)}).then(() => 0)`);
    await focusPane(one, file);
    await chord(one, "Ctrl+F");
    await until("the search field", () => js(one, `!!document.activeElement.closest(".cm-search")`));
    await chord(one, "Ctrl+Shift+X");
    await until("one pane maximised", async () => (await count()) === 1);
    await chord(one, "Ctrl+Shift+X");
    await until("all panes again", async () => (await count()) === 3);
  }
  return `${kind}: ${split}${folder}`;
}

async function shortcuts(dir) {
  const state = cmdState(dir);
  const one = await app.start(state);
  for (const kind of ["terminal", "editor", "header"]) await shortcutsFrom(one, dir, kind, "");

  // Not from Settings or the Sessions view.
  const before = await activeProject(one);
  const unchanged = async (where) => {
    for (const words of ["Ctrl+Shift+Q", "Ctrl+Shift+E", "Ctrl+Shift+X", "Ctrl+Alt+Left"]) await chord(one, words);
    await sleep(400);
    const now = await activeProject(one);
    check(json(now.panes) === json(before.panes) && now.activeTabId === before.activeTabId, `a shortcut worked from ${where}`);
  };
  await js(one, "__dogear.openSettings()");
  await unchanged("Settings");
  await js(one, "__dogear.closeSettings()");
  await js(one, "__dogear.showSessions()");
  await unchanged("the Sessions view");
  await js(one, "__dogear.hideSessions()");
  await gone(await app.quit(one));
  return "every shortcut from a terminal, an editor and its search field, and a header; none from Settings or Sessions";
}

/** The row of a pane's terminal that starts with `words`, as points at its two ends. */
const rowIn = (one, tab, words) =>
  js(
    one,
    `(() => { const e = document.querySelector('.terminal[data-tab="${tab}"]'); const t = e.__terminal; const b = t.buffer.active;
      let row = 0;
      while (row < t.rows && !b.getLine(b.viewportY + row).translateToString(true).startsWith(${json(words)})) row++;
      if (row === t.rows) return null;
      const r = e.querySelector(".xterm-screen").getBoundingClientRect();
      const y = r.y + (r.height / t.rows) * (row + 0.5), cell = r.width / t.cols;
      return { from: { x: r.x + 1, y }, to: { x: r.x + cell * ${words.length} + 1, y }, inside: { x: r.x + cell * 2.5, y } }; })()`,
  );

async function typingCopyPaste(dir) {
  const ctx = await setUp(dir, 4);
  const { one, names, tab, ids } = ctx;
  await quad(ctx);
  await app.evaluate(one, "window.__copied = []; navigator.clipboard.writeText = async (text) => { __copied.push(text); }; 0");
  const only = async (words, id) => {
    await hears(one, id, new RegExp(`^${words}`, "m"));
    for (const other of ids) if (other !== id) check(!(await textOf(one, other)).includes(words), `${words} also in ${names[other]}`);
  };
  for (const id of ids) {
    await click(one, middle(await paneOf(one, id)));
    await line(one, `echo clicked-${names[id]}`);
    await only(`clicked-${names[id]}`, id);
  }
  // A key sent within a few milliseconds of a move finds neither pane focused; no hand is that fast.
  const keyboardIn = (id) =>
    until(`the keyboard in ${names[id]}`, async () => (await layoutOf(one)).keyboard === id, 4000).catch(async (error) => {
      const now = await layoutOf(one);
      throw new Error(`${error.message}; it is in ${names[now.keyboard]}, the focus in ${names[(await activeProject(one)).activeTabId]}`);
    });
  // row(column(d,b), column(a,c)); the last click was in d.
  let now = tab.d;
  for (const [words, to] of [["Right", tab.a], ["Down", tab.c], ["Left", tab.b], ["Up", tab.d]]) {
    await chord(one, `Ctrl+Alt+${words}`);
    await keyboardIn(to);
    await line(one, `echo key-${words}`);
    await only(`key-${words}`, to);
    now = to;
  }
  // Two quick clicks and typing with no wait between.
  await click(one, middle(await paneOf(one, tab.a)));
  await click(one, middle(await paneOf(one, tab.b)));
  await line(one, "echo quick-b");
  await only("quick-b", tab.b);

  for (const id of [tab.a, tab.d]) {
    const row = await rowIn(one, id, `clicked-${names[id]}`);
    await drag(one, row.from, row.to);
  }
  const copied = async (wanted) => {
    await chord(one, "Ctrl+Shift+C");
    await until(`a copy of ${wanted}`, async () => (await js(one, "__copied.at(-1) ?? ''")) === wanted, 4000);
  };
  await copied("clicked-d");
  // To the other selection by key, which touches neither.
  await chord(one, "Ctrl+Alt+Right");
  await keyboardIn(tab.a);
  await copied("clicked-a");
  check((await js(one, "__copied.length")) === 2, "copied more than twice");

  const paste = (text) =>
    js(one, `(() => { const data = new DataTransfer(); data.setData("text/plain", ${json(text)});
      document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })); })()`);
  await chord(one, "Ctrl+Alt+Down");
  await keyboardIn(tab.c);
  await paste("echo pasted-c");
  await chord(one, "Enter");
  await only("pasted-c", tab.c);
  await chord(one, "Ctrl+Alt+Left");
  await keyboardIn(tab.b);
  await paste("echo pasted-b");
  await chord(one, "Enter");
  await only("pasted-b", tab.b);
  await gone(await app.quit(one));
  return "typing after clicks and shortcuts, copy (recorded, clipboard untouched) and paste (event) by pane";
}

async function closingAndMaximising(dir) {
  const ctx = await setUp(dir, 5);
  const { one, names, tab, project } = ctx;
  const other = await inProject(one, dir, 1, "beta");
  await clickOn(one, `[data-drop-zone="projects"] [data-row="project:${project.id}"]`);
  await until("the first project", async () => (await activeProject(one)).id === project.id);
  await focusPane(one, tab.e);
  await chord(one, "Ctrl+Shift+E");
  await shows(one, names, "row(e,a)");
  await focusPane(one, tab.e);
  await chord(one, "Ctrl+Shift+O");
  await shows(one, names, "row(column(e,b),a)");

  const closeTab = async (id) => {
    // The button shows under the pointer.
    await mouse(one, "mouseMoved", await handle(one, barTab(id)));
    await until("the close button", async () => (await boxOf(one, `.bar [data-row="tab:${id}"] .close`))?.width);
    await clickOn(one, `.bar [data-row="tab:${id}"] .close`);
  };
  await closeTab(tab.b);
  await shows(one, names, "row(column(e,c),a)", "a closed tab gives its pane to the next hidden one");
  await closeTab(tab.c);
  await shows(one, names, "row(column(e,d),a)");
  await closeTab(tab.d);
  await shows(one, names, "row(e,a)", "with no hidden tab the pane closes");
  check((await activeProject(one)).tabs.length === 2, "the wrong tabs closed");

  // A new tab takes the focused pane, which leaves e hidden.
  await focusPane(one, tab.e);
  const snapshot = await app.command(one, "tabCreate", project.id, null);
  const f = snapshot.projects.find((p) => p.id === project.id).activeTabId;
  names[f] = "f";
  await shows(one, names, "row(f,a)");
  await app.running(one, [f]);

  const count = async () => {
    const now = await layoutOf(one);
    return `${Object.keys(now.terminals).length}/${Object.keys(now.headers).length}`;
  };
  const is = (wanted, what) => until(`${what}: ${wanted} terminals/headers`, async () => (await count()) === wanted, 5000);
  const maximiseOf = (id) => clickOn(one, `.frame[data-pane="${id}"] .maximise`);

  await maximiseOf(tab.a);
  await is("1/1", "maximised");
  const full = await layoutOf(one);
  check(Math.abs(full.terminals[tab.a].width - (full.area.width - 8)) <= 1, "not the whole width");
  await told(one, dir, tab.a);
  // A hidden tab takes the pane and stays maximised.
  await clickOn(one, barTab(tab.e));
  await shows(one, names, "row(f,e)", "a hidden tab while maximised");
  await is("1/1", "still maximised");

  await clickOn(one, `[data-drop-zone="projects"] [data-row="project:${other.project.id}"]`);
  await until("the other project", async () => (await activeProject(one)).id === other.project.id);
  await is("1/0", "the other project, not split");
  await clickOn(one, `[data-drop-zone="projects"] [data-row="project:${project.id}"]`);
  await is("1/1", "maximised after the switch");
  await maximiseOf(tab.e);
  await is("2/2", "restored");

  await doubleClick(one, header(f));
  await is("1/1", "maximised by a double click");
  await doubleClick(one, header(f));
  await is("2/2", "restored by a double click");

  // A tab in another pane ends it.
  await maximiseOf(f);
  await is("1/1", "maximised");
  await clickOn(one, barTab(tab.e));
  await is("2/2", "a tab of another pane");

  // Back to one pane by the header button.
  await clickOn(one, `.frame[data-pane="${f}"] [aria-label="Close pane"]`);
  await shows(one, names, "-");
  await is("1/0", "one pane");
  await told(one, dir, tab.e);
  await gone(await app.quit(one));
  return "closed pane, closed tab, last hidden tab, maximise by button and double click, across a project switch";
}

async function ctrlClick(one, tab, words) {
  const row = await until(`${words} in the pane`, () => rowIn(one, tab, words));
  const point = row.inside;
  await mouse(one, "mouseMoved", { x: point.x + 1, y: point.y }, { modifiers: 2 });
  await mouse(one, "mouseMoved", point, { modifiers: 2 });
  await sleep(400);
  await mouse(one, "mousePressed", point, { buttons: 1, modifiers: 2 });
  await mouse(one, "mouseReleased", point, { modifiers: 2 });
}

async function filesFromATerminal(dir) {
  const ctx = await setUp(dir, 2);
  const { one, names, tab, path } = ctx;
  const root = realpathSync.native(path);
  for (const name of ["note.txt", "other.txt"]) writeFileSync(join(root, name), `${name}\n`);
  await chord(one, "Ctrl+Shift+E");
  await shows(one, names, "row(b,a)");
  await focusPane(one, tab.b);
  await line(one, "cls && echo note.txt&& echo other.txt");
  await hears(one, tab.b, /^other\.txt/m);
  const fileTab = async (name) => {
    const found = await until(`the tab of ${name}`, async () =>
      (await activeProject(one)).tabs.find((t) => t.file?.path.endsWith(name)));
    names[found.id] = name[0] === "n" ? "n" : "o";
    return found.id;
  };

  await ctrlClick(one, tab.b, "note.txt");
  const note = await fileTab("note.txt");
  await shows(one, names, "row(b,n)", "beside the clicked terminal");
  await until("the keyboard in the editor", async () => (await layoutOf(one)).keyboard === note);

  await ctrlClick(one, tab.b, "other.txt");
  await fileTab("other.txt");
  await shows(one, names, "row(b,o)", "the pane with a file first");

  await ctrlClick(one, tab.b, "note.txt");
  await shows(one, names, "row(b,n)", "a hidden file");

  await focusPane(one, tab.b);
  await chord(one, "Ctrl+Shift+X");
  await until("maximised", async () => Object.keys((await layoutOf(one)).headers).length === 1);
  await ctrlClick(one, tab.b, "other.txt");
  await shows(one, names, "row(b,o)", "from a maximised pane");
  await until("both panes again", async () => Object.keys((await layoutOf(one)).headers).length === 2);

  await js(one, "__dogear.saveSettings({ ...__ui().settings, openFilesBeside: false }).then(() => 0)");
  await until("the setting", async () => (await app.ui(one)).settings.openFilesBeside === false);
  await ctrlClick(one, tab.b, "note.txt");
  await shows(one, names, "row(n,o)", "with the setting off");
  await gone(await app.quit(one));
  return "beside, the file pane first, a hidden file, maximised, the setting off";
}

const point = (p) => `(${json(p)})`;

async function filesDropped(dir) {
  const ctx = await setUp(dir, 2);
  const { one, names, tab } = ctx;
  const [outside] = folders(dir, "outside");
  const plain = join(realpathSync.native(outside), "dropped.txt");
  const second = join(realpathSync.native(outside), "second.txt");
  writeFileSync(plain, "dropped\n");
  writeFileSync(second, "second\n");
  await chord(one, "Ctrl+Shift+E");
  await shows(one, names, "row(b,a)");
  await focusPane(one, tab.b);

  const over = async (label, id, spot, paths) => {
    await fileDrag(one, "enter", "content", paths, point(spot));
    await fileDrag(one, "over", "content", [], point(spot));
    await says(one, label);
    near(await boxOf(one, ".drop-target"), await wholePane(one, id), "the outline");
    await fileDrag(one, "drop", "content", paths, point(spot));
  };
  await over("Insert path", tab.a, middle(await paneOf(one, tab.a)), [plain]);
  await hears(one, tab.a, /dropped\.txt/);
  check(!(await textOf(one, tab.b)).includes("dropped.txt"), "the path also went to the other pane");
  await until("the focus where the file landed", async () => (await layoutOf(one)).keyboard === tab.a);

  await focusPane(one, tab.a);
  await over("Open", tab.b, middle(await boxOf(one, header(tab.b))), [plain]);
  const opened = async (path) => {
    const found = await until("the file tab", async () => (await activeProject(one)).tabs.find((t) => t.file?.path === path));
    names[found.id] = path === plain ? "d" : "s";
    return found.id;
  };
  const d = await opened(plain);
  await shows(one, names, "row(d,a)", "a file dropped on a header");

  await focusPane(one, tab.a);
  await until("the editor", () => js(one, `!!document.querySelector('.editing[data-tab="${d}"] .cm-content')`));
  await over("Open", d, middle(await paneOf(one, d)), [second]);
  await opened(second);
  await shows(one, names, "row(s,a)", "a file dropped on an editor");
  await gone(await app.quit(one));
  return "a terminal, a header and an editor of a second pane, the outline over that pane only";
}

async function fileTabDragged(dir) {
  const ctx = await setUp(dir, 2);
  const { one, names, tab, path } = ctx;
  const file = await openFile(one, join(realpathSync.native(path), "carried.txt"), "carried\n");
  names[file] = "f";
  await clickOn(one, barTab(tab.b));
  await until("the keyboard in b", async () => (await layoutOf(one)).keyboard === tab.b);
  await chord(one, "Ctrl+Shift+E");
  await shows(one, names, "row(b,f)");
  await focusPane(one, tab.b);
  await chord(one, "Ctrl+Shift+O");
  await shows(one, names, "row(column(b,a),f)");
  // Out of its pane, so that where it goes can be seen.
  await clickOn(one, `.frame[data-pane="${file}"] [aria-label="Close pane"]`);
  await shows(one, names, "column(b,a)");

  await drag(one, await handle(one, barTab(file)), middle(await paneOf(one, tab.a)));
  await shows(one, names, "column(b,f)", "without Ctrl a file tab is shown there");

  const from = await handle(one, barTab(file));
  const to = middle(await paneOf(one, tab.b));
  const driven = await outward(one, point(from), point(to), { through: [{ x: from.x, y: from.y + 60 }], modifiers: 2 });
  if (driven) await hears(one, tab.b, /carried\.txt/);
  check((await treeOf(one, names)) === "column(b,f)", "a drag with Ctrl moved the panes");
  await gone(await app.quit(one));
  return driven ? "without Ctrl shown in the pane, with Ctrl its path typed" : "SKIPPED the Ctrl part: a real pointer";
}

async function restart(dir) {
  const folder = claudeSetup(dir);
  let one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const names = {};
  const sessions = {};
  for (const name of ["x", "y", "z"]) {
    const made = await newClaudeTab(one, folder, project);
    names[made.tab] = name;
    sessions[name] = made;
    await say(one, made.tab, `from ${name}`);
  }
  const shell = await app.command(one, "tabCreate", project.id, "shell");
  const s = shell.projects.find((p) => p.id === project.id).activeTabId;
  names[s] = "s";
  await app.running(one, [s]);
  const [x, y] = [sessions.x.tab, sessions.y.tab];
  await clickOn(one, barTab(x));
  await until("the keyboard in x", async () => (await layoutOf(one)).keyboard === x);
  await chord(one, "Ctrl+Shift+E");
  await shows(one, names, "row(x,y)");
  await focusPane(one, y);
  await openMenu(one, barTab(s));
  await choose(one, "Split down");
  await shows(one, names, "row(x,column(y,s))");
  const file = join(realpathSync.native(folder.work), "kept.txt");
  writeFileSync(file, "kept\n");
  await js(one, `__dogear.openFile(${json(file)}, {}, { split: { target: ${json(x)}, side: "down" } }).then(() => 0)`);
  const f = await until("the file tab", async () => (await activeProject(one)).tabs.find((t) => t.file)?.id);
  names[f] = "f";
  await shows(one, names, "row(column(x,f),column(y,s))");
  const line = (await layoutOf(one)).separators.find((q) => q.height > q.width);
  await drag(one, at(line, 0.5, 0.2), { x: line.x - 90, y: at(line, 0.5, 0.2).y });
  await focusPane(one, y);
  const before = await activeProject(one);
  check(before.panes.sizes[0] < 0.45, "the separator did not move");
  const count = starts(folder).length;
  await quit(one);

  one = await startWith(folder);
  await app.running(one, [x, y, s]);
  for (const name of ["x", "y"]) {
    const started = await nextStart(folder, sessions[name].tab, count);
    check(started.source === "resume" && started.id === sessions[name].id, `${name} did not resume: ${json(started)}`);
  }
  const now = await activeProject(one);
  check(json(now.panes) === json(before.panes), `the panes differ: ${json(now.panes)}`);
  check(json(now.tabs.map((t) => t.id)) === json(before.tabs.map((t) => t.id)), "the tabs differ");
  check(now.activeTabId === y, "another pane has the focus");
  await until("every pane on screen", async () => {
    const shown = await layoutOf(one);
    return Object.keys(shown.terminals).length === 3 && Object.keys(shown.editors).length === 1;
  });
  await until("the keyboard in the focused pane", async () => (await layoutOf(one)).keyboard === y);
  // A narrow pane wraps the line.
  for (const [name, id] of [["x", x], ["y", y]]) {
    await until(`${name} to say it resumed`, async () => (await textOf(one, id)).replaceAll("\n", "").includes(`session ${sessions[name].id} resumed`), 30_000);
  }
  // Each program hears the size of its own pane.
  await told(one, dir, s);
  await quit(one);
  return `tree, sizes, focus, a file and ${Object.keys(sessions).length - 1} sessions back`;
}

/** A state as 0.2.1 wrote it: no windows and no panes. */
async function olderState(dir) {
  const state = cmdState(dir);
  const [work] = folders(dir, "orchard");
  const tabs = [1, 2, 3].map((n) => ({
    id: `dddddddd-0000-4000-8000-00000000001${n}`, profileId: "shell", cwd: work, title: `tab ${n}`,
    claudeSessionId: null, sessionTitle: null, hadConversation: false, groupId: null, seen: null, file: null,
  }));
  const id = "dddddddd-0000-4000-8000-000000000001";
  const old = `${JSON.stringify({
    version: 3, activeProjectId: id,
    projects: [{ id, name: "orchard", path: work, activeTabId: tabs[1].id, tabs, groups: [], lastClaudeProfileId: null }],
    window: null,
    panels: { sidebarWidth: 240, bottomVisible: false, bottomHeight: 200 },
  }, null, 4)}\r\n`;
  writeFileSync(join(state, "state.json"), old);
  const one = await app.start(state);
  await app.running(one, tabs.map((t) => t.id));
  const project = await activeProject(one);
  check(!project.panes && project.activeTabId === tabs[1].id && project.tabs.length === 3, json(project).slice(0, 300));
  const now = await layoutOf(one);
  check(Object.keys(now.terminals).join() === tabs[1].id && !Object.keys(now.headers).length && !now.separators.length, "not one pane");
  near(now.terminals[tabs[1].id], { x: now.area.x + 8, y: now.area.y + 6, width: now.area.width - 8, height: now.area.height - 6 }, "the box of 0.2.1");
  const { notices } = await app.ui(one);
  check(notices.every((n) => n.code === "whats_new"), `notices: ${json(notices)}`);
  check(readFileSync(join(state, "state.v3.json"), "utf8") === old, "no copy of the old state");
  await gone(await app.quit(one));
  const saved = JSON.parse(readFileSync(join(state, "state.json"), "utf8"));
  check(Array.isArray(saved.windows) && !saved.projects[0].panes, "the new state");
  return "one pane, state.v3.json is the old file byte for byte";
}

async function seenInAPane(dir) {
  const folder = claudeSetup(dir);
  const one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const x = await newClaudeTab(one, folder, project);
  const y = await newClaudeTab(one, folder, project);
  const names = { [x.tab]: "x", [y.tab]: "y" };
  await chord(one, "Ctrl+Shift+E");
  await shows(one, names, "row(y,x)");
  const status = async (id) => (await app.ui(one)).statuses[id];
  /** Whether the wait the session is in now was marked as seen. */
  const seen = async (id) => ((await tabOf(one, id)).seen?.at ?? 0) >= (await status(id)).since;

  // y waits while the window is away and x has the focus.
  await focusPane(one, y.tab);
  await line(one, "!turn 1500");
  await until("y at work", async () => (await status(y.tab))?.state === "working");
  await focusPane(one, x.tab);
  await app.windowFocus(one, false);
  await until("y to wait", async () => (await status(y.tab))?.state === "waiting");
  await sleep(2500);
  check(!(await seen(y.tab)), "seen with the window away");
  await app.windowFocus(one, true);
  await until("y to be seen", () => seen(y.tab), 10_000);
  check((await activeProject(one)).activeTabId === x.tab, "the focus moved");

  // Not while another pane is maximised.
  await focusPane(one, y.tab);
  await line(one, "!turn 1500");
  await until("y at work", async () => (await status(y.tab))?.state === "working");
  await focusPane(one, x.tab);
  await chord(one, "Ctrl+Shift+X");
  await until("y to wait", async () => (await status(y.tab))?.state === "waiting");
  await sleep(2500);
  check(!(await seen(y.tab)), "seen behind a maximised pane");
  await chord(one, "Ctrl+Shift+X");
  await until("y to be seen", () => seen(y.tab), 10_000);
  await quit(one);
  return "a wait in the pane without the focus becomes seen; not with the window away or behind a maximised pane";
}

async function closingFour(dir) {
  const profiles = (claude) => [
    claudeProfile(claude, "claude", "Claude"),
    claudeProfile(claude, "stays", "Stays", [], { env: { FAKE_CLAUDE_DIR: claude, FAKE_CLAUDE_STAYS: "1" } }),
  ];
  const folder = claudeSetup(dir, profiles);
  const one = await startWith(folder);
  const project = await addProject(one, folder.work, 0);
  const made = [];
  for (const profile of ["claude", "claude", "claude", "stays"]) {
    const next = await newClaudeTab(one, folder, project, profile);
    await say(one, next.tab, `tab ${made.length}`);
    made.push(next);
  }
  const names = Object.fromEntries(made.map((m, i) => [m.tab, "abcd"[i]]));
  const tab = Object.fromEntries(made.map((m, i) => ["abcd"[i], m.tab]));
  await quad({ one, names, tab });

  app.checkPage(one);
  const all = await tree(one.pid);
  const started = Date.now();
  await app.askToClose(one);
  await until("the exit or the question", async () => one.exitCode !== null || (await app.ui(one)).dialog?.type === "closeApp", 5000, 30);
  if (one.exitCode === null) await js(one, "__dogear.confirmDialog(); 0").catch(() => {});
  check((await waitExit(one)) === 0, `exit code ${one.exitCode}`);
  const took = Date.now() - started;
  await gone(all);
  const closed = existsSync(join(folder.claude, "closed.log"))
    ? readFileSync(join(folder.claude, "closed.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
    : [];
  check(closed.length === 4, `${closed.length} of 4 consoles were closed`);
  for (const { saved } of closed) {
    const kept = saved.state.projects[0];
    check(kept.tabs.length === 4 && kept.panes?.children.length === 2, "the panes were not saved before the close");
  }
  check(savedState(folder).projects[0].panes?.children.length === 2, "the panes are gone from the state");
  check(took >= 1500 && took < 5000, `closing took ${took} ms with a program that does not leave`);
  return `four consoles told, gone in ${took} ms with one that stays`;
}

/** How far each editor on screen is scrolled, by tab. */
const scrolled = (one) =>
  js(one, `Object.fromEntries([...document.querySelectorAll(".editing:not(.off)")]
    .map((e) => [e.dataset.tab, Math.round(e.querySelector(".cm-scroller").scrollTop)]))`);

async function scrolledFiles(dir) {
  const ctx = await setUp(dir, 2);
  const { names, tab, path, project, state } = ctx;
  let { one } = ctx;
  const root = realpathSync.native(path);
  const long = (name) => Array.from({ length: 400 }, (_, i) => `${name} line ${i + 1}`).join("\n");
  const first = await openFile(one, join(root, "first.txt"), long("first"));
  names[first] = "f";
  await chord(one, "Ctrl+Shift+E");
  await until("two panes", async () => Object.keys((await layoutOf(one)).headers).length === 2);
  const beside = (await activeProject(one)).panes.children.map((c) => c.tab).find((id) => id !== first);
  // The second file takes the other pane.
  await focusPane(one, beside);
  const second = await openFile(one, join(root, "second.txt"), long("second"));
  names[second] = "s";
  await until("two files in two panes", async () => Object.keys((await layoutOf(one)).editors).length === 2);
  for (const [id, by] of [[first, 3000], [second, 4200]]) {
    const where = middle(await paneOf(one, id));
    await one.page.send("Input.dispatchMouseEvent", { type: "mouseWheel", ...where, deltaX: 0, deltaY: by });
    await until("the text to scroll", async () => (await scrolled(one))[id] > by - 800);
  }
  await sleep(700);
  const before = await scrolled(one);
  const still = (what) =>
    until(`both texts where they were ${what}`, async () => {
      const now = await scrolled(one);
      return [first, second].every((id) => Math.abs(now[id] - before[id]) <= 20);
    }, 8000).catch(async () => {
      throw new Error(`${what}: ${json(await scrolled(one))}, not ${json(before)}`);
    });

  const other = await inProject(one, dir, 1, "beta");
  await clickOn(one, `[data-drop-zone="projects"] [data-row="project:${project.id}"]`);
  await until("the first project", async () => (await activeProject(one)).id === project.id);
  await sleep(500);
  await still("after another project");
  await clickOn(one, `[data-drop-zone="projects"] [data-row="project:${other.project.id}"]`);
  await clickOn(one, `[data-drop-zone="projects"] [data-row="project:${project.id}"]`);
  await sleep(500);
  await gone(await app.quit(one));
  one = await app.start(state);
  await until("the two editors", async () => Object.keys((await layoutOf(one)).editors).length === 2);
  await sleep(700);
  await still("after a restart");
  await gone(await app.quit(one));
  return `two files at ${Object.values(before).join(" and ")} px, after another project and after a restart`;
}

async function belowTheBar(dir) {
  const ctx = await setUp(dir, 3);
  const { one, names, tab } = ctx;
  const bar = await boxOf(one, ".bar");
  const last = await boxOf(one, barTab(tab.c));
  await drag(one, await handle(one, barTab(tab.a)), { x: last.x + last.width + 10, y: bar.y + bar.height + 25 });
  await sleep(400);
  const order = (await activeProject(one)).tabs.map((t) => names[t.id]).join("");
  check((await treeOf(one, names)) === "-", `25 px below the bar split the area: ${await treeOf(one, names)}`);
  check(order === "bca", `the tabs are ${order}, not bca`);

  // Low panes, with room for a third.
  await win("sizes", one.window.hwnd, "660x520");
  await sleep(500);
  await focusPane(one, tab.c);
  await chord(one, "Ctrl+Shift+O");
  await until("two panes", async () => Object.keys((await layoutOf(one)).headers).length === 2);
  const panes = (await activeProject(one)).panes.children.map((c) => c.tab);
  const top = await wholePane(one, panes[0]);
  // In the upper quarter, past the slack a low pane leaves the bar.
  const bottom = (await boxOf(one, ".bar")).y + (await boxOf(one, ".bar")).height;
  const to = { x: top.x + top.width / 2, y: top.y + 36 };
  // The tab of the lower pane: it leaves that one first, so there is room.
  await drag(one, await handle(one, barTab(panes[1])), to, {
    async during() {
      const zone = await zoneBox(one);
      check(zone && zone.height < top.height, `no up zone ${Math.round(to.y - bottom)} px below the bar, in a pane ${json(top)}: ${json(zone)}`);
    },
  });
  await until("the up zone to take the tab", async () => (await activeProject(one)).panes?.children[0]?.tab === panes[1], 5000);
  await win("sizes", one.window.hwnd, "1200x800");
  await gone(await app.quit(one));
  return `25 px below the bar only reorders; the up zone of a pane ${Math.round(top.height)} px high is reached`;
}

async function closeFromAHeader(dir) {
  const ctx = await setUp(dir, 2);
  const { one, names, tab } = ctx;
  await chord(one, "Ctrl+Shift+E");
  await shows(one, names, "row(b,a)");
  await focusPane(one, tab.a);
  await tabBack(one, async () => (await layoutOf(one)).header === tab.b, "the other header");
  await chord(one, "Ctrl+Shift+Q");
  await shows(one, names, "-");
  await sleep(300);
  const left = Object.keys((await layoutOf(one)).terminals);
  check(left.join() === tab.a, `the pane left is that of ${left.map((id) => names[id])}: the header's pane did not close`);
  await gone(await app.quit(one));
}

/** One resize of the window tells each program one size at most, also those of hidden tabs. */
async function oneResize(dir) {
  const ctx = await setUp(dir, 5);
  const { names, tab, ids, state } = ctx;
  let { one } = ctx;
  await chord(one, "Ctrl+Shift+E");
  await shows(one, names, "row(e,a)");
  const counted = async (label, size) => {
    await sleep(800);
    await countResizes(one);
    await win("sizes", one.window.hwnd, size);
    await sleep(1500);
    const got = await resized(one);
    const sizes = await sizesTold(one);
    const per = ids.map((id) => [names[id], got.filter((g) => g === id).length]);
    return { label, per, text: `${label}: ${per.map(([n, c]) => `${n}=${c}`).join(" ")} (${got.map((g, i) => `${names[g]} ${sizes[i]}`).join(", ")})` };
  };
  // Never shown: after a restart only the two panes were on screen.
  await gone(await app.quit(one));
  one = await app.start(state);
  await app.running(one, ids);
  const fresh = await counted("hidden never shown", "1000x700");
  // Shown once, in turn, then hidden again.
  for (const id of [tab.b, tab.c, tab.d, tab.a]) {
    await clickOn(one, barTab(id));
    await sleep(300);
  }
  const seen = await counted("hidden shown before", "1150x780");
  await gone(await app.quit(one));
  const text = `${fresh.text}; ${seen.text}`;
  check([...fresh.per, ...seen.per].every(([, c]) => c <= 1), `more than one size to a program: ${text}`);
  return text;
}

/** What of a terminal is on screen: its rows, how far it is from its end, the first and last line. */
const viewOf = (one, id) =>
  js(one, `(() => {
    const t = document.querySelector('.terminal[data-tab="${id}"]').__terminal;
    const b = t.buffer.active;
    const line = (y) => Number(/^L(\\d+)/.exec(b.getLine(y)?.translateToString(true) ?? "")?.[1] ?? NaN);
    return { rows: t.rows, length: b.length, below: b.baseY - b.viewportY, first: line(b.viewportY), last: line(b.viewportY + t.rows - 1) };
  })()`);

/**
 * Two terminals that write all the time, one at its end and one scrolled up, through every way of
 * changing the height: the first follows its output, the second stays at the text being read.
 */
async function sameEnd(dir) {
  const ctx = await setUp(dir, 3);
  const { one, names, tab } = ctx;
  const { a, b, c } = tab;
  const wrong = [];
  const steps = [];
  for (const id of [a, b]) {
    await clickOn(one, barTab(id));
    await until("the keyboard", async () => (await layoutOf(one)).keyboard === id);
    await line(one, node("lines.mjs", "12000", "1", "25"));
    await until("some screens of text", async () => (await viewOf(one, id)).length > 200, 30_000);
  }
  await js(one, `document.querySelector('.terminal[data-tab="${b}"]').__terminal.scrollLines(-120)`);
  const only = async (id) => {
    await clickOn(one, barTab(id));
    await until("it alone on screen", async () => Object.keys((await layoutOf(one)).terminals).join() === id);
  };
  const resize = async (height) => {
    await win("sizes", one.window.hwnd, `1200x${height}`);
    await sleep(300);
  };

  /** `act` changes the height of the terminal and says where it is then. */
  const step = async (what, id, act, { fewer = true, from = one } = {}) => {
    await sleep(200);
    const before = await viewOf(from, id);
    const where = (await act()) ?? one;
    await sleep(400);
    const now = await viewOf(where, id);
    steps.push(what);
    const name = `${what}, ${id === a ? "at the end" : "scrolled up"} (${before.rows} to ${now.rows} rows)`;
    if (fewer ? now.rows >= before.rows : now.rows === before.rows) wrong.push(`${name}: the height did not change as meant`);
    if (id === a) {
      await until("more output", async () => (await viewOf(where, id)).length > now.length + 3);
      const later = await viewOf(where, id);
      if (now.below || later.below) wrong.push(`${name}: ${now.below}, then ${later.below} lines below the screen`);
    } else {
      // Lower, a part of what was on screen; higher, all of it. xterm.js keeps the last line when
      // it gets lower, less the rows that were empty under the output.
      const [small, large] = now.rows < before.rows ? [now, before] : [before, now];
      if (!(small.first >= large.first - 1 && small.last <= large.last + 1) || !now.below) wrong.push(`${name}: from ${json(before)} to ${json(now)}`);
    }
    return where;
  };

  for (const id of [a, b]) {
    await only(id);
    await only(c);
    await step("split", id, async () => {
      await openMenu(one, barTab(id));
      await choose(one, "Split down");
      await shows(one, names, `column(c,${names[id]})`);
    });
    const maximise = async (of) => {
      await clickOn(one, `.frame[data-pane="${of}"] .maximise`);
      await until("one pane", async () => Object.keys((await layoutOf(one)).terminals).join() === of);
    };
    const restore = async (of) => {
      await clickOn(one, `.frame[data-pane="${of}"] .maximise`);
      await until("two panes", async () => Object.keys((await layoutOf(one)).terminals).length === 2);
    };
    await step("maximised", id, () => maximise(id), { fewer: false });
    await step("restored", id, () => restore(id));
    await step("restored in a shorter window", id, async () => {
      await maximise(c);
      await resize(680);
      await restore(c);
    });
    await resize(800);
    await step("separator", id, async () => {
      const at = middle((await layoutOf(one)).separators[0]);
      await drag(one, at, { x: at.x, y: at.y + 90 });
    });
    await focusPane(one, id);
    await chord(one, "Ctrl+Shift+Q");
    await shows(one, names, "-");
    await only(id);
    await only(c);
    await step("window shorter while hidden", id, async () => {
      await resize(560);
      await only(id);
    });
    await step("window shorter", id, () => resize(480));
    await resize(800);
    await only(c);
    const zoom = (key, code, vk) => app.press(one, key, code, vk, { modifiers: 2 });
    await step("zoom while hidden", id, async () => {
      for (let i = 0; i < 4; i++) await zoom("=", "Equal", 187);
      await only(id);
    });
    await zoom("0", "Digit0", 48);
    await sleep(300);
    await step("zoom", id, async () => {
      for (let i = 0; i < 4; i++) await zoom("=", "Equal", 187);
    });
    await zoom("0", "Digit0", 48);
    const there = await step("to another window", id, () => moveOut(one, id));
    await step("back into a shorter one", id, async () => {
      await resize(480);
      await moveBack(one, there, id);
    }, { from: there });
    await resize(800);
  }
  check(!wrong.length, `${wrong.length} of ${steps.length} wrong: ${wrong.join("; ")}`);
  // Nothing is left running, so nothing is asked.
  for (const id of [a, b]) {
    await only(id);
    await app.ctrlC(one);
    await until("the prompt", async () => (await textOf(one, id)).trimEnd().endsWith(">"));
  }
  await gone(await app.quit(one));
  return `${steps.length} changes of height, two terminals`;
}

export default [
  ["panes: split from the menu, a shortcut and by dragging a tab or a header", splitting],
  ["panes: a split is refused in a small window", onScreen(refused)],
  ["panes: every program hears its own size, separators by mouse and keyboard", sizes],
  ["panes: with one pane the program and the editor keep Ctrl+Alt+arrows", onePaneKeys],
  ["panes: shortcuts from a terminal, an editor and a header", shortcuts],
  ["panes: typing, copy and paste go to the pane with the focus", typingCopyPaste],
  ["panes: closing panes and tabs, maximise and restore", closingAndMaximising],
  ["panes: Ctrl+click on a path opens the file beside", filesFromATerminal],
  ["panes: files dropped on a second pane", onScreen(filesDropped)],
  ["panes: a file tab dragged over the panes, with Ctrl as a file", onScreen(fileTabDragged)],
  ["panes: a restart brings them back and Claude resumes", restart],
  ["panes: a state of 0.2 opens with one pane and is copied", olderState],
  ["panes: a session waiting in a pane becomes seen", seenInAPane],
  ["panes: closing the application with four panes", closingFour],
  ["panes: two scrolled files stay where they were", scrolledFiles],
  ["panes: a drag just below the bar reorders, the top zone is reached", onScreen(belowTheBar)],
  ["panes: Ctrl+Shift+Q on the header of the other pane closes that one", closeFromAHeader],
  ["panes: one resize of the window tells each program one size", onScreen(oneResize)],
  ["panes: close the others and all tabs, with one question", closingMany],
  ["panes: at its end a terminal stays there at every height, scrolled up at its text", onScreen(sameEnd)],
];

async function closingMany(dir) {
  const { one, names, tab, project } = await setUp(dir, 5);
  const other = await inProject(one, dir, 4, "beta");
  await clickOn(one, `[data-drop-zone="projects"] [data-row="project:${project.id}"]`);
  await until("the first project", async () => (await activeProject(one)).id === project.id);
  await focusPane(one, tab.e);
  await chord(one, "Ctrl+Shift+E");
  await shows(one, names, "row(e,a)");

  // No native scrollbar of the viewport, whose arrow showed below the last row.
  const bars = await js(one, `[...document.querySelectorAll(".terminal .xterm-viewport")]
    .filter((v) => v.offsetWidth).map((v) => v.offsetWidth - v.clientWidth)`);
  check(bars.length >= 2 && bars.every((w) => w === 0), `native scrollbars: ${json(bars)}`);

  // Four of the five close, two of them in panes: more than three, so it asks.
  await openMenu(one, barTab(tab.a));
  await choose(one, "Close other tabs");
  await until("the question", async () => (await app.ui(one)).dialog?.type === "closeTabs");
  await js(one, "__dogear.confirmDialog()");
  await shows(one, names, "-", "after closing the others");
  check((await activeProject(one)).tabs.map((t) => t.id).join() === tab.a, "the wrong tabs closed");
  await until("the keyboard in the pane left", async () => (await layoutOf(one)).keyboard === tab.a);

  // The project that is not on screen, from the button of its row, with a process in one tab.
  await app.command(one, "tabActivate", other.ids[0]);
  await clickOn(one, `[data-drop-zone="projects"] [data-row="project:${other.project.id}"]`);
  await until("the other project", async () => (await activeProject(one)).id === other.project.id);
  await app.type(one, "ping -n 200 127.0.0.1");
  await app.sees(one, /127\.0\.0\.1: bytes/);
  await clickOn(one, `[data-drop-zone="projects"] [data-row="project:${project.id}"]`);
  await until("the first project again", async () => (await activeProject(one)).id === project.id);
  const before = await tree(one.pid);
  await js(one, `document.querySelector('.tree [aria-label="Close all tabs of beta"]').click()`);
  const dialog = await until("the question", async () => (await app.ui(one)).dialog);
  check(dialog.tabs === 4 && dialog.kinds.some((k) => k.kind === "processes"), json(dialog));
  await js(one, "__dogear.confirmDialog()");
  await until("the tabs to close", async () => app.project((await app.ui(one)).snapshot, "beta").tabs.length === 0);
  check((await activeProject(one)).id === project.id, "the project came up");
  await gone(before.filter((p) => /^ping\.exe$/i.test(p.name)));
  await gone(await app.quit(one));
  return "close others from a tab in a pane, close all tabs of a project not on screen, one question each";
}
