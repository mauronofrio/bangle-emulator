import { test } from "node:test";
import assert from "node:assert/strict";
import { Emulator } from "../index.mjs";

test("boots the real firmware, runs code, installs an app, draws, takes touches and the button", { timeout: 60000 }, async () => {
  const emu = await Emulator.start();
  try {
    assert.match(await emu.eval("process.env.VERSION"), /^2v\d+/);
    assert.equal(await emu.eval("1+1"), 2);
    await emu.factoryReset();
    const app = `g.clear();g.setColor("#f00").fillRect(0,0,87,175);global.got=[];
Bangle.on("touch",(b,e)=>got.push("tap "+e.x));Bangle.on("swipe",d=>got.push("swipe "+d));
setWatch(()=>got.push("button"),BTN1,{edge:"rising",repeat:true});NRF.setSecurity({mitm:1});`;
    assert.deepEqual(await emu.install({ "test.app.js": app }, { run: "test.app.js" }), []);
    assert.equal(await emu.eval("E.getBattery()"), 80, "shim");
    const px = emu.screen();
    assert.equal(px[0], 1, "left half red"); assert.notEqual(px[175], 1, "right half not red");
    await emu.tap(40, 50);
    await emu.swipe("left");
    await emu.press();
    assert.deepEqual(await emu.eval("got"), ["tap 40", "swipe -1", "button"]);
    assert.equal(emu.png(1).subarray(1, 4).toString(), "PNG");
    assert.equal(await emu.install({ "test.app.js": app }, { run: "test.app.js" }).then(e => e.length), 0, "second install");
  } finally { emu.stop(); }
});
