// A screen in the manner of Claude Code: a block at the bottom of the normal buffer, repainted by
// erasing upwards line by line, with finished items printed above it from time to time.
// repaint.mjs <frames> <width: 0 = the console's, less 2>
const [frames, fixed] = process.argv.slice(2).map(Number);
let height = 0;
let frame = 0;
let item = 0;
const erase = () => (height ? "\x1b[2K\x1b[1A".repeat(height) + "\x1b[2K\r" : "");
const step = () => {
  const width = fixed || process.stdout.columns - 2;
  const rows = 3 + Math.min(9, Math.floor(frame / 3));
  const line = (text) => `| ${text}`.padEnd(width - 1, ".") + "|";
  const block = [line(`BLOCK-HEADER frame ${frame}`)];
  for (let i = 1; i < rows; i++) block.push(line(`body ${i}`));
  let out = erase();
  if (frame % 8 === 7) out += `ITEM-${String(++item).padStart(3, "0")}\n`;
  out += block.join("\n") + "\n";
  height = block.length;
  process.stdout.write(out);
  if (++frame < frames) setTimeout(step, 80);
  else process.stdout.write(`REPAINT-DONE items=${item}\n`);
};
step();
