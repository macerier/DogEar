// Plain URLs and OSC 8 hyperlinks, one per line.
const osc8 = (url, text) => `\x1b]8;;${url}\x1b\\${text}\x1b]8;;\x1b\\`;
process.stdout.write(
  [
    "http://example.com/plain?q=1&x=%20#frag",
    osc8("https://example.com/osc/target", "OSC-WEB"),
    osc8("file:///C:/Windows/notepad.exe", "OSC-FILE"),
    osc8("ms-settings:display", "OSC-OTHER"),
    "file:///C:/Windows/win.ini",
    "LINKS-DONE",
  ].join("\n") + "\n",
);
