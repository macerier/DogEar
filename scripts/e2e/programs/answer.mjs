// A screen as Claude Code draws an answer: two columns in, long lines broken by itself, its rows
// padded with spaces. Then appends what it receives, as hex, to a file, until Ctrl+D.
// answer.mjs <file> <1 = asks for bracketed paste, as Claude does>
import { appendFileSync } from "node:fs";
const [file, bracketed] = process.argv.slice(2);
const rows = [
  "\u25cf Next step:",
  "",
  "  ! git -C F:/work apply --index ",
  "\x1b[2CF:/work/lot-6.patch",
  "",
  "\x1b[2Cif ready:",
  "\x1b[6Crun()",
  "",
  `\u276f a message${" ".repeat(30)}`,
];
process.stdout.write(`\x1b[2J\x1b[H${bracketed === "1" ? "\x1b[?2004h" : ""}${rows.join("\r\n")}\r\nANSWER-READY\r\n`);
process.stdin.setRawMode(true);
process.stdin.on("data", (data) => {
  if (data.length === 1 && data[0] === 4) {
    process.stdout.write("\x1b[?2004lANSWER-END\r\n", () => process.exit(0));
  } else appendFileSync(file, data.toString("hex"));
});
