// Draws the turning rings of the "working" marks into src/assets as animated PNGs, which cost far
// less than a CSS animation: that one keeps Chromium producing frames at every screen refresh.
//   node scripts/working-mark.mjs
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const COLOUR = [0x6c, 0x95, 0xe0]; // --working
const WIDTH = 1.6; // the stroke of the static marks
const GAP = 0.3; // part of the circle
const STEPS = 12;
const DELAY = [92, 1000]; // seconds per step, as a fraction: a turn in about 1.1 s
const SIZE = 48;

// `box` and `radius` are those of the static mark; `faint` is what stays of the ring in the gap.
const RINGS = {
  "ring-working": { box: 12, radius: 3.7, faint: 0 },
  "ring-background": { box: 12, radius: 4.2, faint: 0 },
  "ring-count": { box: 9, radius: 3.7, faint: 0.35 },
};

function chunk(type, ...data) {
  const body = Buffer.concat([Buffer.from(type), ...data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(body.length - 4, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), out.length - 4);
  return out;
}

function numbers(bytes, ...values) {
  const out = Buffer.alloc(values.length * bytes);
  values.forEach((value, i) => out.writeUIntBE(value, i * bytes, bytes));
  return out;
}

/** How much of the colour a point has, with the arc turned `turned` of a circle clockwise. */
function ink(x, y, { radius, faint }, turned) {
  if (Math.abs(Math.hypot(x, y) - radius) > WIDTH / 2) return 0;
  const along = (Math.atan2(x, -y) / (2 * Math.PI) - turned + 2) % 1;
  if (along >= GAP) return 1;
  // The round ends of the arc.
  const near = [0, GAP].some((end) => {
    const angle = 2 * Math.PI * (end + turned);
    return Math.hypot(x - radius * Math.sin(angle), y + radius * Math.cos(angle)) <= WIDTH / 2;
  });
  return near ? 1 : faint;
}

function picture(ring, turned) {
  const SUB = 4;
  const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
  const at = (pixel, sub) => ((pixel + (sub + 0.5) / SUB) / SIZE - 0.5) * ring.box;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let sum = 0;
      for (let j = 0; j < SUB; j++) for (let i = 0; i < SUB; i++) sum += ink(at(x, i), at(y, j), ring, turned);
      raw.set([...COLOUR, Math.round((sum / SUB ** 2) * 255)], y * (SIZE * 4 + 1) + 1 + x * 4);
    }
  }
  return deflateSync(raw, { level: 9 });
}

function apng(ring) {
  const parts = [
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", numbers(4, SIZE, SIZE), Buffer.from([8, 6, 0, 0, 0])),
    chunk("acTL", numbers(4, STEPS, 0)),
  ];
  let sequence = 0;
  for (let step = 0; step < STEPS; step++) {
    parts.push(chunk("fcTL", numbers(4, sequence++, SIZE, SIZE, 0, 0), numbers(2, ...DELAY), Buffer.from([0, 0])));
    const data = picture(ring, step / STEPS);
    parts.push(step ? chunk("fdAT", numbers(4, sequence++), data) : chunk("IDAT", data));
  }
  return Buffer.concat([...parts, chunk("IEND")]);
}

for (const [name, ring] of Object.entries(RINGS)) {
  const file = fileURLToPath(new URL(`../src/assets/${name}.png`, import.meta.url));
  writeFileSync(file, apng(ring));
}
