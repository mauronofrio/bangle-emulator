// The local server: only its own page and the command line may drive the watch
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import { serve } from "../index.mjs";

// Raw request, to set any Host header (fetch does not allow it)
const req = (port, path, { method = "GET", headers = {}, body } = {}) => new Promise((ok, ko) => {
  const r = http.request({ host: "127.0.0.1", port, path, method, headers }, res => {
    let d = ""; res.on("data", c => d += c); res.on("end", () => ok({ status: res.statusCode, body: d }));
  });
  r.on("error", ko); if (body) r.write(body); r.end();
});

test("the server refuses other sites and absurd screenshots", async () => {
  const port = 18000 + Math.floor(Math.random() * 1000);
  const { server, emulator } = await serve({ port, state: join(mkdtempSync(join(tmpdir(), "be-")), "flash.bin") }, { clean: true });
  try {
    const host = `127.0.0.1:${port}`;
    assert.equal((await req(port, "/log", { headers: { Host: "evil.example:" + port } })).status, 403);
    assert.equal((await req(port, "/eval", { method: "POST", headers: { Host: host }, body: "1+1" })).status, 403);
    const ok = await req(port, "/eval", { method: "POST", headers: { Host: host, "X-Bangle-Emulator": "1" }, body: "1+1" });
    assert.equal(JSON.parse(ok.body).v, 2);
    assert.equal((await req(port, "/screenshot.png?scale=100000", { headers: { Host: host } })).status, 400);
    assert.equal((await req(port, "/screenshot.png?scale=1", { headers: { Host: host } })).status, 200);
  } finally { server.close(); emulator.stop(); }
});
