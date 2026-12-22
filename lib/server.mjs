// A local web page with the live screen, plus an HTTP API used by the command line
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import http from "node:http";
import { Emulator } from "./emulator.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const PAGE = new URL("page.html", import.meta.url);

/**
 * config (all optional):
 *   port      default 8090
 *   state     file where the flash is saved, to resume next time (default .bangle-emulator/flash.bin)
 *   title     page title
 *   setup(emu)   prepares a fresh watch (default: factory apps); may return a description
 *   push(emu)    installs your app; returns error lines. Called by `bangle-emulator push`
 *   start        app file to load when resuming a saved state
 *   actions      [{ label, js }] buttons on the page, e.g. to fake messages from the phone
 */
export async function serve(config = {}, { clean = false } = {}) {
  const port = config.port || 8090, state = config.state || ".bangle-emulator/flash.bin";
  let emu, queue = Promise.resolve();
  const one = f => (queue = queue.then(f, f));           // one install or eval at a time
  async function fresh() {
    emu?.stop();
    emu = await Emulator.start();
    const what = config.setup ? await config.setup(emu) : (await emu.factoryReset(), "factory apps");
    emu.log.length = 0;
    const err = config.push ? await config.push(emu) : [];
    emu.saveState(state);
    console.log(`Virtual watch ready (${what || "set up"})` + (err.length ? "\nErrors:\n" + err.join("\n") : ""));
  }
  if (!clean && existsSync(state)) {
    emu = await Emulator.start({ flash: Emulator.loadState(state) });
    await emu.eval(`(setTime(${Date.now() / 1000}),1)`);
    const err = config.start ? await emu.run(`load(${JSON.stringify(config.start)})`) : [];
    console.log("Virtual watch resumed from " + state + (err.length ? "\nErrors:\n" + err.join("\n") : ""));
  } else await fresh();
  const quit = () => { try { emu.saveState(state); } catch {} process.exit(0); };
  process.on("SIGINT", quit); process.on("SIGTERM", quit);

  const page = readFileSync(PAGE, "utf8")
    .replace("__TITLE__", (config.title || "Virtual Bangle.js 2").replace(/[<&]/g, ""))
    .replace("__ACTIONS__", JSON.stringify(config.actions || []).replace(/</g, "\\u003c"));
  const body = req => new Promise(r => { let b = ""; req.on("data", c => b += c); req.on("end", () => r(b)); });

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://localhost");
    const send = (code, data, type = "application/json") => {
      res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" });
      res.end(typeof data == "string" || Buffer.isBuffer(data) ? data : JSON.stringify(data));
    };
    try {
      switch (u.pathname) {
        case "/": return send(200, page, "text/html; charset=utf-8");
        case "/screen": {                  // long poll: answers as soon as the screen changes (3 s at most)
          const was = u.searchParams.get("h");
          for (let i = 0; i < 60; i++) {
            const px = emu.screen(), h = createHash("sha1").update(px).digest("hex").slice(0, 16);
            if (h != was) { res.writeHead(200, { "Content-Type": "application/octet-stream", "X-Hash": h, "Cache-Control": "no-store" }); return res.end(Buffer.from(px)); }
            await sleep(50);
          }
          return send(204, "");
        }
        case "/touch": { const { x, y, pressed, gesture } = JSON.parse(await body(req)); emu.touch(x, y, pressed, gesture); return send(200, {}); }
        case "/button": { emu.button(JSON.parse(await body(req)).down); return send(200, {}); }
        case "/tap": { const { x, y } = JSON.parse(await body(req)); await emu.tap(x, y); return send(200, {}); }
        case "/swipe": { await emu.swipe(await body(req)); return send(200, {}); }
        case "/press": { await emu.press(+(await body(req)) || 100); return send(200, {}); }
        case "/eval": { const e = await body(req); return send(200, await one(() => emu.eval(e).then(v => ({ v }), x => ({ error: x.message })))); }
        case "/run": { const c = await body(req); return send(200, { errors: await one(() => emu.run(c, 800)) }); }
        case "/push":
          if (!config.push) return send(400, { error: "No push() in bangle-emulator.config.mjs" });
          return send(200, await one(async () => { const errors = await config.push(emu); emu.saveState(state); return { errors }; }));
        case "/install": {               // { files: { name: base64 }, run }
          const { files, run } = JSON.parse(await body(req));
          return send(200, await one(async () => {
            const errors = await emu.install(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, Buffer.from(v, "base64")])), { run });
            emu.saveState(state); return { errors };
          }));
        }
        case "/reset": await one(fresh); return send(200, {});
        case "/screenshot.png": return send(200, emu.png(+(u.searchParams.get("scale") || 2)), "image/png");
        case "/log": { const from = +(u.searchParams.get("from") || 0); return send(200, { lines: emu.since(from), next: emu.lines }); }
      }
      send(404, { error: "Unknown path" });
    } catch (x) { send(500, { error: x.message }); }
  });
  await new Promise(r => server.listen(port, "127.0.0.1", r));
  console.log(`Open http://localhost:${port}`);
  return { server, get emulator() { return emu; } };
}
