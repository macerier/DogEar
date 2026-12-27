// Prints numbered lines: lines.mjs <count> [per tick] [tick ms] [width]. Never more than 5 MB.
const [count, per = 0, tick = 0, width = 0] = process.argv.slice(2).map(Number);
const line = (i) => `L${String(i).padStart(5, "0")} row`.padEnd(width, "=") + "\n";
if (count * line(1).length > 5e6) throw new Error("more than 5 MB of output");
let next = 1;
const step = () => {
  let text = "";
  for (let i = 0; i < (per || count) && next <= count; i++) text += line(next++);
  process.stdout.write(text, () => {
    if (next <= count) setTimeout(step, tick);
    else process.stdout.write("END-OF-LINES\n");
  });
};
step();
