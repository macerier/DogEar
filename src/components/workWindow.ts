// Opens a secondary window and draws in it from this page. Loaded with the first one.
import { mount, unmount } from "svelte";
import type { Backend } from "../lib/contract";
import type { FilesBackend } from "../lib/files/contract";
import type { AppController } from "../lib/state/controller";
import { listenOn } from "../lib/state/windowInput";
import type { LetGo } from "../lib/state/workWindows";
import WorkWindow from "./WorkWindow.svelte";

/** The page of a window hears of its size a little after the window has it. */
const SIZE_WAIT_MS = 1500;
const LOOK_MS = 10;

/** Resolves once they are in force, so that nothing is measured without them. */
export async function copyStyles(from: Document, to: Document): Promise<void> {
  const loading = [...from.querySelectorAll('link[rel="stylesheet"], style')].map((each) => {
    const copy = to.importNode(each, true);
    if (!copy.matches("link")) return void to.head.append(copy);
    const link = copy as HTMLLinkElement;
    link.href = (each as HTMLLinkElement).href;
    const loaded = new Promise((done) => (link.onload = link.onerror = done));
    to.head.append(link);
    return loaded;
  });
  await Promise.all(loading);
}

/** `width` and `height` in physical pixels. */
async function sized(own: Window, [width, height]: [number, number]): Promise<void> {
  const near = (css: number, wanted: number) => Math.abs(css * own.devicePixelRatio - wanted) <= 2;
  const limit = Date.now() + SIZE_WAIT_MS;
  while (!(near(own.innerWidth, width) && near(own.innerHeight, height)) && Date.now() < limit) {
    await new Promise((done) => setTimeout(done, LOOK_MS));
  }
}

export async function openWorkWindow(
  { app, backend, files }: { app: AppController; backend: Backend; files: FilesBackend },
  id: string,
  signal: AbortSignal,
): Promise<LetGo | null> {
  // The backend makes it only for an address of this form, with an id of the state.
  const own = window.open(`about:blank#${id}`, id, "popup");
  if (!own) throw new Error("the window was refused");
  const destroy = () => backend.windowDestroy(id);
  const dropped = async () => {
    await destroy();
    return null;
  };
  try {
    const page = own.document;
    page.documentElement.lang = document.documentElement.lang;
    await copyStyles(document, page);
    if (signal.aborted) return await dropped();
    // Asked late: the user may have pressed elsewhere since the window was asked for.
    await sized(own, await backend.windowReady(id, app.awaits(id)));
    if (signal.aborted) return await dropped();
    const stage = app.addStage(id);
    // The terminals are fitted as the component is mounted, once, to the size it will have.
    const shown = mount(WorkWindow, { target: page.body, props: { app, stage, files, page } });
    const stop = listenOn(own, app, stage);
    app.arrived(stage);
    return async () => {
      // In this order: the terminals would go with the document.
      app.removeStage(stage);
      stop();
      await unmount(shown);
      await destroy();
    };
  } catch (error) {
    await destroy().catch(() => {});
    throw error;
  }
}
