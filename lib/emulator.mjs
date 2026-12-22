// A virtual Bangle.js 2 running the real firmware, driven from Node.js
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createRequire } from "node:module";
import { deflateSync, crc32 } from "node:zlib";
import { firmware } from "./firmware.mjs";

export const WIDTH = 176, HEIGHT = 176;
const BTN1 = 17, CONSOLE = 21;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const isError = l => /Uncaught|Error|ERROR/.test(l);

// Installed only on the virtual watch, before every other boot file: the emulator has no Bluetooth
// stack (so security and bonding calls would throw) and reports the battery as 0%.
export const SHIM_FILE = "emu.0.boot.js";
export const shim = ({ battery = 80 } = {}) =>
  `if(!NRF.setSecurity){NRF.setSecurity=function(){};NRF.startBonding=function(){};NRF.resolveAddress=function(){};}
E.getBattery=function(){return ${battery};};`;

export class Emulator {
  /** Starts the firmware. options.flash: a saved flash image (from saveState) to resume from. */
  static async start({ flash, firmwareDir } = {}) {
    const { dir, source } = await firmware(firmwareDir);
    const emu = new Emulator();
    // The emulator is written for a browser page: wrap it in a function and take its entry points
    emu._e = new Function("require", "__dirname", "onConsoleOutput", "__rx", source + `
      ;jsUpdateGfx = function () {};
      jsRXCallback = __rx;
      return { M: () => Module, init: jsInit, idle: jsIdle, stop: jsStopIdle, gfx: jsGetGfxContents,
               touch: jsSendTouchEvent, pin: jsTransmitPinEvent, setPin: hwSetPinValue, flash: flashMemory };`)
      (createRequire(import.meta.url), dir + "/", l => emu._line(l), c => emu._rx.push(c));
    const M = emu._e.M();
    if (!M.calledRun) await new Promise(r => { M.onRuntimeInitialized = r; });
    if (flash) emu._e.flash.set(flash);
    emu._e.setPin(BTN1, 1);                 // button released (the signal is inverted)
    emu._e.init();
    emu._e.idle();
    await sleep(300);
    return emu;
  }
  constructor() {
    this._rx = [];
    /** Recent console lines (at most 500). */
    this.log = [];
    /** How many console lines were printed so far, including the ones dropped from log. */
    this.lines = 0;
  }
  _line(l) { this.log.push(l); this.lines++; if (this.log.length > 500) this.log.shift(); }
  /** Console lines printed after line number `from`. */
  since(from) { return this.log.slice(Math.max(0, this.log.length - (this.lines - from))); }
  stop() { this._e.stop(); }

  /** Sends text to the console, as if typed. */
  tx(s) {
    const M = this._e.M();
    for (let i = 0; i < s.length; i++) {
      M.ccall("jshPushIOCharEvent", "number", ["number", "number"], [CONSOLE, s.charCodeAt(i) & 255]);
      if (i % 64 == 63) this._e.idle();      // one character at a time would be very slow
    }
    this._e.idle();
  }
  /** Evaluates an expression on the watch and returns its value (through JSON). */
  async eval(expr, timeout = 10000) {
    const show = "print('<'+'<<'+__r.length+':'+__r+'>'+'>>')";
    this._rx = [];
    this.tx("\x10(()=>{let r;try{r=JSON.stringify({v:(" + expr + ")})}catch(e){r=JSON.stringify({e:e.toString()})}global.__r=r})();" + show + "\n");
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const m = Buffer.from(this._rx).toString("latin1").match(/<<<(\d+):([\s\S]*?)>>>/);
      if (m && m[2].length == +m[1]) {
        const r = JSON.parse(m[2]);
        if ("e" in r) throw new Error("Error on the watch: " + r.e);
        return r.v;
      }
      await sleep(10);
    }
    throw new Error("No answer to: " + expr.slice(0, 80));
  }
  /** Runs a command and returns the error lines (Uncaught...) printed in the following ms. */
  async run(cmd, ms = 2500) {
    const from = this.lines;
    this.tx("\x10" + cmd + "\n");
    await sleep(ms);
    return this.since(from).filter(isError);
  }

  /** Writes a file to Storage and checks it. Returns false if it was already identical (saves flash). */
  async writeFile(name, data) {
    data = Buffer.isBuffer(data) ? data : Buffer.from(data, "latin1");
    const q = JSON.stringify(name), crc = async () => (await this.eval(`(d=>d===undefined?-1:E.CRC32(d))(require("Storage").read(${q}))`)) >>> 0;
    if (await crc() == crc32(data)) return false;
    for (let off = 0; off < data.length || off == 0; off += 768) {
      const txt = [...data.subarray(off, off + 768).toString("latin1")]
        .map(c => c >= " " && c < "\x7f" && c != '"' && c != "\\" ? c : "\\x" + c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
      this.tx(`\x10require("Storage").write(${q},"${txt}",${off}${off ? "" : "," + data.length})\n`);
      if (!data.length) break;
    }
    if (await crc() != crc32(data)) throw new Error(name + ": write failed");
    return true;
  }
  /** Erases Storage and writes all the given files ({ name: Buffer|string }), e.g. a backup of a real watch. */
  async restore(files) {
    this.tx("\x10require('Storage').eraseAll()\n");
    await sleep(500);
    for (const f in files) await this.writeFile(f, files[f]);
  }
  /** Factory apps of the firmware. */
  async factoryReset() { this.tx("\x10Bangle.factoryReset()\n"); await sleep(1500); await this.eval("1"); }

  /**
   * Installs files ({ name: Buffer|string }) like the App Loader: stops what is running, writes only
   * the files that changed, rebuilds the boot code and loads `run` (an app file, or the default clock).
   * Also installs the emulator shim (options.shim: false to skip it, or { battery }).
   * Returns the error lines printed while the app starts.
   */
  async install(files, { run, shim: sh = {} } = {}) {
    this.tx("\x10reset()\n");
    await sleep(800);
    await this.eval(`(setTime(${Date.now() / 1000}),E.setTimeZone(${-new Date().getTimezoneOffset() / 60}),1)`);
    const from = this.lines;
    let changed = false;
    for (const f in files) changed = await this.writeFile(f, files[f]) || changed;
    if (sh) changed = await this.writeFile(SHIM_FILE, shim(sh)) || changed;
    if (changed) {
      // reset() ran the old boot code: its timers and kill handlers point to code that is about to be
      // rewritten, and would fail with "Function code is null". Remove them, then rebuild .boot0.
      this.tx("\x10E.removeAllListeners('kill');clearInterval();clearTimeout();eval(require('Storage').read('bootupdate.js'))\n");
      await sleep(800);
      await this.eval("1", 30000);
      // While .boot0 is rebuilt the old one may print a spurious syntax error: drop those lines
      this.log.splice(Math.max(0, this.log.length - (this.lines - from)));
    }
    return this.run(run ? `load(${JSON.stringify(run)})` : "load()");
  }

  /** The screen: one value 0-7 per pixel, row by row (bit 0 red, bit 1 green, bit 2 blue). */
  screen() {
    const rgba = new Uint8Array(WIDTH * HEIGHT * 4), out = new Uint8Array(WIDTH * HEIGHT);
    this._e.gfx(rgba);
    for (let i = 0; i < out.length; i++) out[i] = (rgba[i * 4] ? 1 : 0) | (rgba[i * 4 + 1] ? 2 : 0) | (rgba[i * 4 + 2] ? 4 : 0);
    return out;
  }
  /** The screen as a PNG, each pixel scaled to k x k. */
  png(k = 2) {
    const px = this.screen(), rows = [];
    for (let y = 0; y < HEIGHT * k; y++) {
      const row = Buffer.alloc(1 + WIDTH * k * 3);
      for (let x = 0; x < WIDTH * k; x++) {
        const v = px[(y / k | 0) * WIDTH + (x / k | 0)];
        row[1 + x * 3] = v & 1 ? 255 : 0; row[2 + x * 3] = v & 2 ? 255 : 0; row[3 + x * 3] = v & 4 ? 255 : 0;
      }
      rows.push(row);
    }
    const chunk = (t, b) => {
      const tb = Buffer.concat([Buffer.from(t), b]), h = Buffer.alloc(4), c = Buffer.alloc(4);
      h.writeUInt32BE(b.length); c.writeUInt32BE(crc32(tb));
      return Buffer.concat([h, tb, c]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(WIDTH * k, 0); ihdr.writeUInt32BE(HEIGHT * k, 4); ihdr[8] = 8; ihdr[9] = 2;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
  }

  /** Raw touch event, as the Web IDE page sends it. gesture: 5 tap, 3/4 swipe left/right, 2/1 up/down. */
  touch(x, y, pressed, gesture = 0) { this._e.touch(x, y, pressed ? 1 : 0, gesture); }
  async tap(x, y) { this.touch(x, y, 1); await sleep(40); this.touch(x, y, 0); this.touch(x, y, 0, 5); await sleep(150); }
  /** A real drag across the screen, then the swipe gesture. dir: left, right, up, down. */
  async swipe(dir) {
    const d = { left: [-1, 0, 3], right: [1, 0, 4], up: [0, -1, 2], down: [0, 1, 1] }[dir];
    if (!d) throw new Error("swipe: left, right, up or down");
    const [dx, dy, g] = d, x = 88 - dx * 50, y = 88 - dy * 50;
    for (let i = 0; i <= 10; i++) { this.touch(x + dx * i * 10, y + dy * i * 10, 1); await sleep(15); }
    this.touch(x + dx * 100, y + dy * 100, 0); this.touch(x + dx * 100, y + dy * 100, 0, g);
    await sleep(200);
  }
  button(down) { this._e.setPin(BTN1, down ? 0 : 1); this._e.pin(BTN1); }
  async press(ms = 100) { this.button(true); await sleep(ms); this.button(false); await sleep(200); }

  /** The whole flash (8 MB): pass it to Emulator.start({ flash }) to resume. */
  get flash() { return this._e.flash; }
  saveState(file) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, this._e.flash); }
  static loadState(file) { return readFileSync(file); }
}
