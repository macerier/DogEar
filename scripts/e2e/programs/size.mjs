// Writes the console size the program sees to a file.
import { writeFileSync } from "node:fs";
writeFileSync(process.argv[2], JSON.stringify({ cols: process.stdout.columns, rows: process.stdout.rows }));
