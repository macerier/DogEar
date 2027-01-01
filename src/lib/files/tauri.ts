// The file side of the boundary with Rust: the commands of `src-tauri/src/files.rs`.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { FilesBackend, FilesChanged, QuickOpenList } from "./contract";

export function createTauriFiles(): FilesBackend {
  // Commands may overtake each other off the main thread, and the last watch has to win.
  let watching: Promise<unknown> = Promise.resolve();

  // Rust may take an end that was sent before a start after it, and cancel the new list: a start
  // waits for the pending ends. An end waits for nothing, so that it stops a running listing.
  let ending: Promise<unknown> | null = null;
  let starts = 0;
  let ends = 0;
  function end() {
    ends++;
    const done = invoke<void>("quick_open_end");
    const settled: Promise<unknown> = Promise.all([ending, done.catch(() => {})]).then(() => {
      if (ending === settled) ending = null;
    });
    ending = settled;
    return done;
  }
  function start(root: string) {
    const mine = ++starts;
    const before = ends;
    const send = async () => {
      const list = await invoke<QuickOpenList>("quick_open_start", { root });
      // The end overtook this start, so nothing else would drop the list.
      if (ends !== before && mine === starts) void end();
      return list;
    };
    if (!ending) return send();
    return ending.then(() => (ends === before ? send() : Promise.reject("cancelled")));
  }

  return {
    dirList: (root, dir) => invoke("dir_list", { root, dir }),
    fileOpen: (path) => invoke("file_open", { path }),
    imageRead: (path) => invoke("image_read", { path }),
    fileStamp: (path) => invoke("file_stamp", { path }),
    fileSave: (path, text, format, expected) => invoke("file_save", { path, text, format, expected }),
    fileCreate: (dir, name) => invoke("file_create", { dir, name }),
    pathRename: (path, name) => invoke("path_rename", { path, name }),
    pathRecycle: (path) => invoke("path_recycle", { path }),
    pathReveal: (path) => invoke("path_reveal", { path }),
    pathOpenDefault: (path, run) => invoke("path_open_default", { path, run }),
    filesWatch(root, files, shown) {
      const send = () => invoke<void>("files_watch", { root, files, shown });
      const done = watching.then(send, send);
      watching = done;
      return done;
    },
    onFilesChanged: (handler) => listen<FilesChanged>("files-changed", (event) => handler(event.payload)),
    quickOpenStart: start,
    quickOpenQuery: (query, limit) => invoke("quick_open_query", { query, limit }),
    quickOpenEnd: end,
    pathsResolve: (cwd, candidates) => invoke("paths_resolve", { cwd, candidates }),
    draftLoad: (tabId) => invoke("draft_load", { tabId }),
    draftSave: (tabId, draft) => invoke("draft_save", { tabId, draft }),
    draftDelete: (tabId) => invoke("draft_delete", { tabId }),
  };
}
