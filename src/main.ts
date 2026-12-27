import { mount } from "svelte";
import App from "./App.svelte";
import { tauriBackend, type Backend } from "./lib/contract";

async function chooseBackend(): Promise<Backend> {
  // `npm run dev`, then http://localhost:1420/?fake; left out of production builds.
  if (import.meta.env.DEV && new URLSearchParams(location.search).has("fake")) {
    return (await import("./lib/testing/devBackend")).createDevBackend();
  }
  return tauriBackend;
}

void chooseBackend().then((backend) =>
  mount(App, { target: document.getElementById("app")!, props: { backend } }),
);
