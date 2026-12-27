// Prints coloured rows to fill a scrollback: fill.mjs <rows>. Each row is about 100 columns wide,
// with a change of colour every few characters.
const rows = Number(process.argv[2]);
let text = "";
for (let i = 1; i <= rows; i++) {
  text += `F${String(i).padStart(5, "0")} `;
  for (let part = 0; part < 9; part++) text += `\x1b[${31 + ((i + part) % 6)}${part % 3 ? ";1" : ""}mword-${part} ${"=".repeat(2)}\x1b[0m `;
  text += "\n";
}
process.stdout.write(`${text}END-OF-FILL\n`);
