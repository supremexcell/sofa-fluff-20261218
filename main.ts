// Sofa Fluff Denial: Pairwise Image Judge — entry program.
//
// The artwork ships beside this file as entry.png (1024x1024, drawn
// procedurally with PIL; see the build note in the README). This program
// proves the shipped file is a whole PNG inside the gate limits, then
// copies it byte-for-byte to the output directory. Node 22 stdlib only,
// no network, no writes outside the output directory.

import { createHash } from "node:crypto";
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const GATE_WIDTH = 1024;
const GATE_HEIGHT = 1024;
const GATE_MAX_BYTES = 1_048_576;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function die(reason: string): never {
  console.error(`sofa-fluff entry rejected: ${reason}`);
  process.exit(1);
}

function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

// The artwork lives next to this module; the grader may run us from any
// working directory, so resolve from import.meta.url, never from cwd.
const moduleDir = dirname(fileURLToPath(import.meta.url));
const artworkPath = join(moduleDir, "entry.png");

// Refuse a symlink that would smuggle in bytes from outside the repo.
try {
  if (lstatSync(artworkPath).isSymbolicLink()) {
    const realArtwork = realpathSync(artworkPath);
    const realModuleDir = realpathSync(moduleDir);
    if (!realArtwork.startsWith(realModuleDir + sep)) {
      die(`entry.png symlink escapes the repo: ${realArtwork}`);
    }
  }
} catch (err) {
  if (err instanceof Error && err.message.startsWith("sofa-fluff entry rejected")) {
    throw err;
  }
  die(`cannot inspect entry.png at ${artworkPath}`);
}

let artwork: Buffer;
try {
  artwork = readFileSync(artworkPath);
} catch {
  die(`cannot read entry.png at ${artworkPath}`);
}

if (artwork.length === 0) die("entry.png is empty");
if (artwork.length > GATE_MAX_BYTES) {
  die(`entry.png is ${artwork.length} bytes, over the ${GATE_MAX_BYTES} gate`);
}
if (artwork.length < 33) die(`entry.png is only ${artwork.length} bytes, too small for a PNG header`);
for (let i = 0; i < PNG_MAGIC.length; i++) {
  if (artwork[i] !== PNG_MAGIC[i]) die("entry.png does not start with the PNG signature");
}

// IHDR is the first chunk: 4-byte length, "IHDR", then width/height BE.
if (artwork.toString("ascii", 12, 16) !== "IHDR") die("first PNG chunk is not IHDR");
const width = artwork.readUInt32BE(16);
const height = artwork.readUInt32BE(20);
if (width !== GATE_WIDTH || height !== GATE_HEIGHT) {
  die(`entry.png is ${width}x${height}, gate wants ${GATE_WIDTH}x${GATE_HEIGHT}`);
}

const artworkHash = sha256(artwork);

// Walk every PNG chunk: lengths must stay in bounds, each chunk CRC must
// match, and the stream must end exactly at IEND — a truncated or
// corrupted file fails here instead of at the sealed gate.
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf: Buffer, start: number, end: number): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

let offset = PNG_MAGIC.length;
let sawIend = false;
let chunkCount = 0;
while (offset < artwork.length) {
  if (offset + 12 > artwork.length) die("PNG ends mid-chunk");
  const chunkLen = artwork.readUInt32BE(offset);
  const chunkType = artwork.toString("ascii", offset + 4, offset + 8);
  const dataEnd = offset + 8 + chunkLen;
  if (dataEnd + 4 > artwork.length) die(`PNG chunk ${chunkType} overruns the file`);
  const storedCrc = artwork.readUInt32BE(dataEnd);
  const actualCrc = crc32(artwork, offset + 4, dataEnd);
  if (storedCrc !== actualCrc) die(`PNG chunk ${chunkType} CRC mismatch`);
  chunkCount++;
  offset = dataEnd + 4;
  if (chunkType === "IEND") {
    sawIend = true;
    break;
  }
}
if (!sawIend) die("PNG has no IEND chunk");
if (offset !== artwork.length) die("PNG has trailing bytes after IEND");

// Output directory: create if needed, clear its contents only — the
// directory itself stays (the grader may mount it read-only-parent).
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
mkdirSync(outputDir, { recursive: true });
for (const name of readdirSync(outputDir)) {
  rmSync(join(outputDir, name), { recursive: true, force: true });
}

const outputPath = join(outputDir, "entry.png");
copyFileSync(artworkPath, outputPath);

// Prove the copy is the exact bytes we validated.
const landed = readFileSync(outputPath);
if (landed.length !== artwork.length) {
  die(`output is ${landed.length} bytes, expected ${artwork.length}`);
}
if (sha256(landed) !== artworkHash) die("output hash does not match the validated artwork");
if (statSync(outputPath).size !== landed.length) die("output size changed after verification");

console.log(`entry.png ok: ${width}x${height}, ${artwork.length} bytes, ${chunkCount} chunks CRC-verified`);
console.log(`sha256: ${artworkHash}`);
console.log(`written to ${outputPath}`);
