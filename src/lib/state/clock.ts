// The time the idle times are worked out from. Ticks only while something shows them.
import { readable } from "svelte/store";

export const clock = readable(Date.now(), (set) => {
  set(Date.now());
  const timer = setInterval(() => set(Date.now()), 15_000);
  return () => clearInterval(timer);
});
