// The pane tree of an area: which tabs are on screen and how they share it. Pure; a failed
// operation returns an error and changes nothing. The same rules as in dogear-core.

export type Direction = "row" | "column";
export type Side = "left" | "right" | "up" | "down";
export type PaneSplit = { split: Direction; children: PaneNode[]; sizes: number[] };
export type PaneNode = { tab: string } | PaneSplit;
/** Null: one pane that shows the active tab. */
export type Panes = PaneNode | null;

export interface Area {
  /** The tabs of the area, in its order. */
  tabs: string[];
  panes: Panes;
  active: string | null;
}

export type PaneError = "unknownTab" | "notShown" | "noOtherTab" | "onlyPane" | "badPath" | "badSizes";

export type PaneOp =
  | { type: "split"; target: string; side: Side; tab: string }
  | { type: "place"; target: string; tab: string }
  | { type: "closePane"; tab: string }
  | { type: "resize"; path: number[]; sizes: number[] }
  | { type: "activate"; tab: string }
  | { type: "leave"; tab: string };

export type PaneResult = { panes: Panes; active: string | null } | { error: PaneError };

export const isSplit = (node: PaneNode): node is PaneSplit => "split" in node;

export const leaves = (node: PaneNode): string[] =>
  isSplit(node) ? node.children.flatMap(leaves) : [node.tab];

/** The tabs on screen. */
export const visibleTabs = ({ panes, active }: Pick<Area, "panes" | "active">): string[] =>
  panes ? leaves(panes) : active === null ? [] : [active];

export function nodeAt(node: PaneNode, path: number[]): PaneNode | null {
  let at: PaneNode | undefined = node;
  for (const index of path) {
    at = at && isSplit(at) ? at.children[index] : undefined;
  }
  return at ?? null;
}

/** The tree with the sizes of the split at `path` replaced, unchecked and not rescaled. */
export function withSizes(node: PaneNode, path: number[], sizes: number[]): PaneNode {
  if (!isSplit(node)) return node;
  const [head, ...rest] = path;
  return head === undefined
    ? { ...node, sizes }
    : { ...node, children: node.children.map((c, i) => (i === head ? withSizes(c, rest, sizes) : c)) };
}

/** Two or more children, and no child split of the direction of its parent. */
function canonical(node: PaneNode): PaneNode {
  if (!isSplit(node)) return node;
  const children: PaneNode[] = [];
  const sizes: number[] = [];
  node.children.forEach((child, i) => {
    const made = canonical(child);
    if (isSplit(made) && made.split === node.split) {
      children.push(...made.children);
      sizes.push(...made.sizes.map((s) => s * node.sizes[i]));
    } else {
      children.push(made);
      sizes.push(node.sizes[i]);
    }
  });
  return children.length === 1 ? children[0] : { split: node.split, children, sizes };
}

const stored = (tree: PaneNode): Panes => (isSplit(tree) ? tree : null);

const replaceLeaf = (node: PaneNode, tab: string, by: PaneNode): PaneNode =>
  isSplit(node)
    ? { ...node, children: node.children.map((c) => replaceLeaf(c, tab, by)) }
    : node.tab === tab
      ? by
      : node;

const swapLeaves = (node: PaneNode, a: string, b: string): PaneNode =>
  isSplit(node)
    ? { ...node, children: node.children.map((c) => swapLeaves(c, a, b)) }
    : { tab: node.tab === a ? b : node.tab === b ? a : node.tab };

/**
 * Takes the leaf out of the tree. Its share goes to the sibling before it, or after it when it was
 * first; `near` is the leaf of that sibling next to where it was.
 */
function removeLeaf(node: PaneNode, tab: string): { tree: PaneNode; near: string } | null {
  if (!isSplit(node)) return null;
  const at = node.children.findIndex((c) => !isSplit(c) && c.tab === tab);
  if (at >= 0) {
    const heir = at > 0 ? at - 1 : 1;
    const inHeir = leaves(node.children[heir]);
    const sizes = [...node.sizes];
    sizes[heir] += sizes[at];
    sizes.splice(at, 1);
    const children = node.children.filter((_, i) => i !== at);
    return {
      tree: canonical({ split: node.split, children, sizes }),
      near: at > 0 ? inHeir[inHeir.length - 1] : inHeir[0],
    };
  }
  for (const [i, child] of node.children.entries()) {
    const removed = removeLeaf(child, tab);
    if (!removed) continue;
    const children = node.children.map((c, j) => (j === i ? removed.tree : c));
    return { tree: canonical({ ...node, children }), near: removed.near };
  }
  return null;
}

/** The leaf `target` splits in half, `tab` (not in the tree) on `side` of it. */
function insert(node: PaneNode, target: string, side: Side, tab: string): PaneNode {
  const direction: Direction = side === "left" || side === "right" ? "row" : "column";
  const before = side === "left" || side === "up";
  const pair = (rest: PaneNode) => (before ? [{ tab }, rest] : [rest, { tab }]);
  const walk = (at: PaneNode): PaneNode => {
    if (!isSplit(at)) {
      return at.tab === target ? { split: direction, children: pair(at), sizes: [0.5, 0.5] } : at;
    }
    const index = at.children.findIndex((c) => !isSplit(c) && c.tab === target);
    if (index < 0 || at.split !== direction) return { ...at, children: at.children.map(walk) };
    const half = at.sizes[index] / 2;
    const children = [...at.children];
    const sizes = [...at.sizes];
    children.splice(index, 1, ...pair(at.children[index]));
    sizes.splice(index, 1, half, half);
    return { ...at, children, sizes };
  };
  return walk(node);
}

/** The first tab of the area not on screen, looking from `tab` forward and then from the start. */
function nextHidden(tabs: string[], shown: string[], tab: string): string | undefined {
  const at = tabs.indexOf(tab);
  return [...tabs.slice(at + 1), ...tabs.slice(0, at + 1)].find((t) => t !== tab && !shown.includes(t));
}

export function split(area: Area, target: string, side: Side, tab: string): PaneResult {
  const shown = visibleTabs(area);
  if (!area.tabs.includes(target) || !area.tabs.includes(tab)) return { error: "unknownTab" };
  if (!shown.includes(target)) return { error: "notShown" };
  let tree: PaneNode = area.panes ?? { tab: target };
  let beside = target;
  if (tab === target) {
    // The hidden tabs are all but those on screen; with no tree, all but this one.
    const rest = nextHidden(area.tabs, shown, tab);
    if (rest === undefined) return { error: "noOtherTab" };
    tree = replaceLeaf(tree, tab, { tab: rest });
    beside = rest;
  } else if (shown.includes(tab) && area.panes) {
    tree = removeLeaf(tree, tab)!.tree;
  }
  return { panes: canonical(insert(tree, beside, side, tab)), active: tab };
}

export function place(area: Area, target: string, tab: string): PaneResult {
  const shown = visibleTabs(area);
  if (!area.tabs.includes(target) || !area.tabs.includes(tab)) return { error: "unknownTab" };
  if (!shown.includes(target)) return { error: "notShown" };
  if (!area.panes || target === tab) return { panes: area.panes, active: tab };
  const panes = shown.includes(tab)
    ? swapLeaves(area.panes, target, tab)
    : replaceLeaf(area.panes, target, { tab });
  return { panes, active: tab };
}

export function closePane(area: Area, tab: string): PaneResult {
  if (!area.panes) return { error: "onlyPane" };
  if (!leaves(area.panes).includes(tab)) return { error: "notShown" };
  const removed = removeLeaf(area.panes, tab);
  if (!removed) return { error: "onlyPane" };
  return { panes: stored(removed.tree), active: area.active === tab ? removed.near : area.active };
}

export function resize(area: Area, path: number[], sizes: number[]): PaneResult {
  const node = area.panes && nodeAt(area.panes, path);
  if (!node || !isSplit(node)) return { error: "badPath" };
  const sum = sizes.reduce((a, b) => a + b, 0);
  const scaled = sizes.map((s) => s / sum);
  const fits = (s: number) => Number.isFinite(s) && s > 0;
  if (sizes.length !== node.children.length || !sizes.every(fits) || !scaled.every(fits)) {
    return { error: "badSizes" };
  }
  return { panes: withSizes(area.panes!, path, scaled), active: area.active };
}

/** A tab added to the area counts as a hidden one of it. */
export function activate(area: Area, tab: string): PaneResult {
  if (!area.tabs.includes(tab)) return { error: "unknownTab" };
  const { panes, active } = area;
  if (!panes || leaves(panes).includes(tab)) return { panes, active: tab };
  return { panes: replaceLeaf(panes, active!, { tab }), active: tab };
}

/** `gone` are closed or moved away; `area.tabs` still has them. */
export function leave(area: Area, ...gone: string[]): PaneResult {
  const { tabs, panes } = area;
  let { active } = area;
  const stays = (t: string) => !gone.includes(t);
  if (!panes) {
    // The next tab that stays takes over, else the one before.
    const at = active === null || stays(active) ? -1 : tabs.indexOf(active);
    if (at >= 0) active = tabs.slice(at).find(stays) ?? tabs.slice(0, at).reverse().find(stays) ?? null;
    return { panes, active };
  }
  let tree = panes;
  for (const tab of tabs.filter((t) => !stays(t))) {
    const shown = leaves(tree);
    if (!shown.includes(tab)) continue;
    let takes = nextHidden(tabs.filter((t) => t === tab || stays(t)), shown, tab);
    if (takes !== undefined) tree = replaceLeaf(tree, tab, { tab: takes });
    else {
      const removed = removeLeaf(tree, tab);
      // The last pane, and no tab is left to show.
      if (!removed) return { panes: null, active: null };
      tree = removed.tree;
      takes = removed.near;
    }
    if (active === tab) active = takes;
  }
  return { panes: stored(tree), active };
}

export function apply(area: Area, op: PaneOp): PaneResult {
  switch (op.type) {
    case "split":
      return split(area, op.target, op.side, op.tab);
    case "place":
      return place(area, op.target, op.tab);
    case "closePane":
      return closePane(area, op.tab);
    case "resize":
      return resize(area, op.path, op.sizes);
    case "activate":
      return activate(area, op.tab);
    case "leave":
      return leave(area, op.tab);
  }
}
