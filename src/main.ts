import { mount } from "svelte";
import App from "./App.svelte";
import { tauriBackend, type Backend } from "./lib/contract";
import type { FilesBackend } from "./lib/files/contract";
import { createTauriFiles } from "./lib/files/tauri";

async function chooseBackends(): Promise<{ backend: Backend; files: FilesBackend }> {
  // `npm run dev`, then http://localhost:1420/?fake; left out of production builds.
  if (import.meta.env.DEV && new URLSearchParams(location.search).has("fake")) {
    return (await import("./lib/testing/devBackend")).createDevBackend();
  }
  return { backend: tauriBackend, files: createTauriFiles() };
}

void chooseBackends().then((props) => mount(App, { target: document.getElementById("app")!, props }));
