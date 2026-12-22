// Downloads the Bangle.js 2 emulator (Espruino firmware compiled to JavaScript/WebAssembly)
// from the Espruino Web IDE repository, at a pinned commit, and checks every file with SHA-256.
// The files are Apache-2.0 licensed: https://github.com/espruino/EspruinoWebIDE
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

export const COMMIT = "dddce0d9a3aad74e3f959511d51bd6dc6d8461fc";
export const FILES = {
  "emulator_banglejs2.js": "4979a9e8b07854a105db23f8a6a52b03576fadae04b58ea8329d373e9db79637",
  "emu_banglejs2.js": "04dd3be7d84fc0d764d430779ff61420112e6b5783fd252baf16688cb8e2c46b",
  "common.js": "336dd004306192a883a75f1c6b9a7a5ad7a4177e763dec7c32311ca3f93aadbf"
};
const sha = b => createHash("sha256").update(b).digest("hex");

// Where the firmware is kept: BANGLE_EMULATOR_CACHE, or the user's cache folder (shared by all projects)
export function cacheDir() {
  if (process.env.BANGLE_EMULATOR_CACHE) return process.env.BANGLE_EMULATOR_CACHE;
  const base = process.env.LOCALAPPDATA || process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(base, "bangle-emulator", COMMIT.slice(0, 12));
}

// Returns the firmware source, downloading it the first time
export async function firmware(dir = cacheDir()) {
  mkdirSync(dir, { recursive: true });
  const parts = [];
  for (const [f, want] of Object.entries(FILES)) {
    const p = join(dir, f);
    if (!existsSync(p) || sha(readFileSync(p)) != want) {
      console.log("Downloading the Bangle.js 2 emulator:", f);
      const r = await fetch(`https://raw.githubusercontent.com/espruino/EspruinoWebIDE/${COMMIT}/emu/${f}`);
      const b = Buffer.from(await r.arrayBuffer());
      if (!r.ok || sha(b) != want) throw new Error(`${f}: download failed or the file is not the expected one`);
      writeFileSync(p, b);
    }
    parts.push(readFileSync(p, "utf8"));
  }
  return { dir, source: parts.join("\n;\n") };
}
