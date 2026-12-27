// Prints the sixteen colours and a few lines as a shell session would, to look at a scheme.
const esc = (codes, text) => `\x1b[${codes}m${text}\x1b[0m`;
const NAMES = ["black", "red", "green", "yellow", "blue", "purple", "cyan", "white"];
const row = (base) => NAMES.map((name, i) => esc(base + i, name.padEnd(8))).join("");

console.log(`${esc(32, "PS")} ${esc(34, "C:\\work\\shop")}> git status`);
console.log("On branch main, your branch is up to date.");
console.log(`  ${esc(31, "modified:   src/checkout/form.ts")}`);
console.log(`  ${esc(32, "new file:   src/checkout/form.test.ts")}`);
console.log(row(30));
console.log(row(90));
console.log(NAMES.map((name, i) => esc(`30;${40 + i}`, name.padEnd(8))).join(""));
console.log(`${esc(1, "bold")} ${esc(2, "dim")} ${esc(4, "underlined")} ${esc(7, "inverse")} 0O 1lI |!`);
console.log("● Next step:\n\n  ! git -C F:/work apply --index\n");
console.log("COLORS-DONE");
