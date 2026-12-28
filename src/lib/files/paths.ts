// Windows paths as the backend gives them: compared without regard to case or slash.
export const pathKey = (path: string) => path.replaceAll("/", "\\").replace(/(?<=.)\\+$/, "").toLowerCase();

const lastSlash = (path: string) => Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));

export const nameOf = (path: string) => path.slice(lastSlash(path) + 1);

/** A drive keeps its backslash, so that it can be listed. */
export function parentOf(path: string): string {
  const parent = path.slice(0, Math.max(lastSlash(path), 0));
  return /^[a-z]:$/i.test(parent) ? `${parent}\\` : parent;
}

export function isInside(path: string, folder: string): boolean {
  return pathKey(path).startsWith(`${pathKey(folder).replace(/\\$/, "")}\\`);
}

/** To the folder, with `/`; the path itself when it is not inside. */
export function relativeTo(root: string, path: string): string {
  if (!isInside(path, root)) return path;
  return path.slice(root.replace(/[\\/]$/, "").length + 1).replaceAll("\\", "/");
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
