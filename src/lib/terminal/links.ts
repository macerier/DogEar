// Link providers, one set per terminal.
import type { Disposable } from "./view";

export class LinkRegistry<Context> {
  private providers: ((context: Context) => Disposable)[] = [];

  register(provider: (context: Context) => Disposable): void {
    this.providers.push(provider);
  }

  attach(context: Context): Disposable {
    const attached = this.providers.map((provider) => provider(context));
    return { dispose: () => attached.forEach((a) => a.dispose()) };
  }
}

export function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url);
}

export function openOnCtrlClick(open: (url: string) => void) {
  return (event: MouseEvent, url: string): void => {
    if (event.ctrlKey && event.button === 0 && isWebUrl(url)) open(url);
  };
}
