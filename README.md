# bangle-emulator

A virtual [Bangle.js 2](https://banglejs.com) that runs the **real Espruino firmware** on your computer, with:

- a **live page** in the browser: click to tap, drag to swipe, a side button, the console, and your own buttons (for example to fake a notification from the phone);
- a **command line** to install apps, run code, tap, swipe and take screenshots while it runs;
- a **Node.js API** to use it in automated tests.

It uses the emulator of the [Espruino Web IDE](https://github.com/espruino/EspruinoWebIDE), the firmware compiled to JavaScript and WebAssembly. Unlike a hand-written simulator it behaves exactly like the watch, quirks included.

## Install

```
npm install --save-dev github:mauronofrio/bangle-emulator
```

Node.js 20.15 or newer. The first run downloads the firmware (about 3 MB) from the Espruino Web IDE repository, at the commit pinned in `lib/firmware.mjs`, and checks it with SHA-256. It is kept in your user cache folder (`%LOCALAPPDATA%\bangle-emulator` on Windows, `~/.cache/bangle-emulator` elsewhere; set `BANGLE_EMULATOR_CACHE` to change it).

## The virtual watch

```
npx bangle-emulator serve
```

Open http://localhost:8090. The watch keeps running in the background; its flash is saved in `.bangle-emulator/flash.bin` when you stop it, and the next `serve` resumes from there (`serve --clean` starts from scratch).

The server listens only on this computer (127.0.0.1) and accepts commands only from its own page and the command line: requests must come with `Host: localhost:<port>` (or `127.0.0.1`), and commands (POST) with the header `X-Bangle-Emulator: 1`. Other web sites open in your browser cannot drive the watch.

While it runs, from another terminal:

```
npx bangle-emulator install myapp.app.js --run myapp.app.js
npx bangle-emulator eval "E.getBattery()"
npx bangle-emulator tap 88 120
npx bangle-emulator swipe left
npx bangle-emulator press
npx bangle-emulator screenshot screen.png
npx bangle-emulator log
```

`install` works like the App Loader: it stops what is running, writes only the files that changed, rebuilds the boot code and loads the app. Every command that runs code prints the errors it caused and exits with an error code, so it fits in scripts.

## Configuration

Put a `bangle-emulator.config.mjs` in your project folder:

```js
import { readFileSync } from "node:fs";

export default {
  title: "My watch app",
  port: 8090,
  // A fresh watch: factory apps, or a copy of your own watch's files
  async setup(emu) { await emu.factoryReset(); return "factory apps"; },
  // What `bangle-emulator push` installs
  push: emu => emu.install({
    "myapp.app.js": readFileSync("build/myapp.app.js"),
    "myapp.info": readFileSync("build/myapp.info")
  }, { run: "myapp.app.js" }),
  // App to start when resuming a saved state
  start: "myapp.app.js",
  // Buttons on the page
  actions: [
    { label: "Notification", js: `GB({t:"notify",id:1,src:"WhatsApp",title:"Anna",body:"See you at 8?"})` },
    { label: "Incoming call", js: `GB({t:"call",cmd:"incoming",name:"Mario",number:"123"})` }
  ]
};
```

## In tests

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { Emulator } from "bangle-emulator";

test("my app starts and opens its menu", async () => {
  const emu = await Emulator.start();
  try {
    await emu.factoryReset();
    assert.deepEqual(await emu.install({ "myapp.app.js": code }, { run: "myapp.app.js" }), []);
    await emu.swipe("left");
    await emu.tap(88, 100);
    assert.equal(await emu.eval("myState"), "menu");
    assert.deepEqual(await emu.run("openSettings()", 500), []);   // no errors
  } finally { emu.stop(); }
});
```

| Method | |
|---|---|
| `Emulator.start({ flash })` | boots the firmware; `flash` resumes a saved image |
| `eval(expr)` | runs an expression on the watch and returns its value |
| `run(cmd, ms)` | runs a command, returns the error lines printed in the next `ms` |
| `tx(text)` | raw console input |
| `install(files, { run, shim })` | installs `{ name: Buffer or string }` and loads `run` |
| `writeFile(name, data)` | writes one file to Storage (skipped if identical) |
| `restore(files)` | erases Storage and writes all the files, e.g. a backup of a real watch |
| `factoryReset()` | the firmware's factory apps |
| `tap(x, y)`, `swipe(dir)`, `press(ms)` | input; `touch()` and `button()` for raw events |
| `screen()`, `png(scale)` | the screen as 3-bit pixels or as a PNG |
| `log`, `lines`, `since(n)` | console output |
| `saveState(file)`, `flash` | the 8 MB flash, to resume later |
| `stop()` | stops the emulator |

## Differences from a real watch

The emulator has no Bluetooth, no sensors and no battery. `install` therefore adds a small boot file, `emu.0.boot.js`, that defines the missing `NRF.setSecurity`, `NRF.startBonding` and `NRF.resolveAddress` and reports the battery at 80% (`{ shim: { battery: 50 } }` to change it, `{ shim: false }` to skip it). Time runs in real time, from your computer's clock.

## License

MIT, see [LICENSE](LICENSE). The firmware it downloads is part of the Espruino Web IDE and Espruino projects and keeps their licenses (Apache 2.0 and MPL 2.0).
