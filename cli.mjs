#!/usr/bin/env node
// bangle-emulator: a virtual Bangle.js 2 (real firmware) for development and tests
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, basename } from "node:path";
import { pathToFileURL } from "node:url";
import { serve } from "./lib/server.mjs";

const HELP = `Usage: bangle-emulator <command>

  serve [--clean]          start the virtual watch and its page (http://localhost:8090)
                           --clean: start from scratch instead of the saved state
  push                     install your app, as defined by push() in bangle-emulator.config.mjs
  install <file>... [--run app.js]
                           install files (stored under their own name) and load an app
  eval "<expression>"      run code on the watch and print the result
  run "<command>"          run a command and print any error it causes
  screenshot [file.png]    save the screen (default screenshot.png)
  tap <x> <y>              tap the screen (0-175)
  swipe left|right|up|down
  press [ms]               press the button
  log                      recent console output
  reset                    start again from scratch

Settings come from bangle-emulator.config.mjs in the current folder, if present.`;

async function config() {
  const f = resolve("bangle-emulator.config.mjs");
  return existsSync(f) ? (await import(pathToFileURL(f))).default : {};
}
async function call(path, data) {
  const port = (await config()).port || 8090;
  try {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: data === undefined ? "GET" : "POST", headers: { "X-Bangle-Emulator": "1" }, body: data });
    return r;
  } catch { console.error("The virtual watch is not running: start it with  bangle-emulator serve"); process.exit(1); }
}
async function json(r) {
  const j = await r.json();
  if (j.error) { console.error(j.error); process.exit(1); }
  return j;
}
function errors(j) {
  if (j.errors?.length) { console.error("Errors:\n" + j.errors.join("\n")); process.exit(1); }
}

const [cmd, ...args] = process.argv.slice(2);
switch (cmd) {
  case "serve": await serve({ ...(await config()), exitOnSignal: true }, { clean: args.includes("--clean") }); break;
  case "push": errors(await json(await call("/push", ""))); console.log("Installed and started"); break;
  case "install": {
    const i = args.indexOf("--run"), run = i >= 0 ? args.splice(i, 2)[1] : undefined;
    const names = args.map(f => basename(f));
    const twice = names.find((n, i) => names.indexOf(n) != i);
    if (twice) { console.error("Two files with the same name: " + twice); process.exit(1); }
    const files = Object.fromEntries(args.map(f => [basename(f), readFileSync(f).toString("base64")]));
    errors(await json(await call("/install", JSON.stringify({ files, run }))));
    console.log("Installed " + Object.keys(files).join(", "));
    break;
  }
  case "eval": console.log(JSON.stringify((await json(await call("/eval", args.join(" ")))).v, null, 1)); break;
  case "run": errors(await json(await call("/run", args.join(" ")))); break;
  case "screenshot": {
    const f = args[0] || "screenshot.png";
    const r = await call("/screenshot.png");
    if (!r.ok) { console.error("Screenshot failed: " + (await r.text())); process.exit(1); }
    writeFileSync(f, Buffer.from(await r.arrayBuffer()));
    console.log("Saved", f);
    break;
  }
  case "tap": await call("/tap", JSON.stringify({ x: +args[0], y: +args[1] })); break;
  case "swipe": await json(await call("/swipe", args[0])); break;
  case "press": await call("/press", args[0] || "100"); break;
  case "log": console.log((await json(await call("/log"))).lines.join("\n")); break;
  case "reset": await call("/reset", ""); console.log("Started again from scratch"); break;
  default: console.log(HELP);
}
