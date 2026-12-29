/**
 * Full-Duplex GRBL 1.1 Controller (Web Serial API + Built-in Virtual CNC Simulator)
 * Implements complete bCNC / Candle protocol:
 * - Real-time status polling `?` -> parses MPos, WPos, WCO, Pn:P (Copper Probe Pin!), FS, Ov
 * - Synchronous `G38.2` probing -> awaits `[PRB:x,y,z:1]` + `ok`
 * - Complete GRBL 1.1 real-time overrides (Feed 0x90..0x94, Rapid 0x95..0x97, Spindle 0x99..0x9D)
 * - Line-by-line `ok` handshaking G-code streamer with live progress & spindle position tracking
 * - Built-in Virtual GRBL 1.1 Simulator for safe dry-run & testing without hardware attached
 */

export interface GrblStatusSnapshot {
  connected: boolean;
  virtualMode: boolean;
  state: string;
  mpos: [number, number, number];
  wpos: [number, number, number];
  wco: [number, number, number];
  feed: number;
  spindleRpm: number;
  pins: string;
  probeTriggered: boolean;
  overrides: [number, number, number]; // [feed%, rapid%, spindle%]
  streaming: boolean;
  paused: boolean;
  progressPct: number;
  currentLine: number;
  totalLines: number;
}

export interface ProbeResult {
  success: boolean;
  mpos: [number, number, number];
  wpos: [number, number, number];
  raw: string;
}

export function parseGrblStatusLine(
  line: string,
  prevWco: [number, number, number] = [0, 0, 0]
): Partial<GrblStatusSnapshot> | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("<") || !trimmed.endsWith(">")) return null;
  const parts = trimmed.slice(1, -1).split("|");
  if (parts.length === 0) return null;

  const out: Partial<GrblStatusSnapshot> = {
    state: parts[0],
    pins: "",
    probeTriggered: false,
  };

  let mpos: [number, number, number] | null = null;
  let wpos: [number, number, number] | null = null;
  let wco: [number, number, number] = [...prevWco];

  for (let i = 1; i < parts.length; i++) {
    const p = parts[i];
    if (p.startsWith("MPos:")) {
      const nums = p.slice(5).split(",").map(Number);
      if (nums.length >= 3 && nums.every((n) => Number.isFinite(n))) {
        mpos = [nums[0], nums[1], nums[2]];
      }
    } else if (p.startsWith("WPos:")) {
      const nums = p.slice(5).split(",").map(Number);
      if (nums.length >= 3 && nums.every((n) => Number.isFinite(n))) {
        wpos = [nums[0], nums[1], nums[2]];
      }
    } else if (p.startsWith("WCO:")) {
      const nums = p.slice(4).split(",").map(Number);
      if (nums.length >= 3 && nums.every((n) => Number.isFinite(n))) {
        wco = [nums[0], nums[1], nums[2]];
      }
    } else if (p.startsWith("FS:")) {
      const nums = p.slice(3).split(",").map(Number);
      if (Number.isFinite(nums[0])) out.feed = nums[0];
      if (Number.isFinite(nums[1])) out.spindleRpm = nums[1];
    } else if (p.startsWith("Pn:")) {
      const pins = p.slice(3).trim();
      out.pins = pins;
      out.probeTriggered = pins.includes("P");
    } else if (p.startsWith("Ov:")) {
      const nums = p.slice(3).split(",").map(Number);
      if (nums.length >= 3 && nums.every((n) => Number.isFinite(n))) {
        out.overrides = [nums[0], nums[1], nums[2]];
      }
    }
  }

  out.wco = wco;
  if (mpos && !wpos) {
    out.mpos = mpos;
    out.wpos = [
      Number((mpos[0] - wco[0]).toFixed(4)),
      Number((mpos[1] - wco[1]).toFixed(4)),
      Number((mpos[2] - wco[2]).toFixed(4)),
    ];
  } else if (wpos && !mpos) {
    out.wpos = wpos;
    out.mpos = [
      Number((wpos[0] + wco[0]).toFixed(4)),
      Number((wpos[1] + wco[1]).toFixed(4)),
      Number((wpos[2] + wco[2]).toFixed(4)),
    ];
  } else if (mpos && wpos) {
    out.mpos = mpos;
    out.wpos = wpos;
  }

  return out;
}

export function parseGrblProbeLine(
  line: string,
  wco: [number, number, number] = [0, 0, 0]
): ProbeResult | null {
  const m = line.trim().match(/^\[PRB:([-\d.]+),([-\d.]+),([-\d.]+):([01])\]$/);
  if (!m) return null;
  const mx = Number(m[1]);
  const my = Number(m[2]);
  const mz = Number(m[3]);
  const ok = m[4] === "1";
  return {
    success: ok,
    mpos: [mx, my, mz],
    wpos: [
      Number((mx - wco[0]).toFixed(4)),
      Number((my - wco[1]).toFixed(4)),
      Number((mz - wco[2]).toFixed(4)),
    ],
    raw: line.trim(),
  };
}

export const GRBL_REALTIME_BYTES: Record<string, number> = {
  status: 0x3f, // ?
  hold: 0x21, // !
  resume: 0x7e, // ~
  estop: 0x18, // Ctrl-X Soft Reset
  jog_cancel: 0x85,
  feed_reset: 0x90,
  feed_plus: 0x91, // +10%
  feed_minus: 0x92, // -10%
  feed_plus1: 0x93, // +1%
  feed_minus1: 0x94, // -1%
  rapid_100: 0x95,
  rapid_50: 0x96,
  rapid_25: 0x97,
  spindle_reset: 0x99,
  spindle_plus: 0x9a, // +10%
  spindle_minus: 0x9b, // -10%
  spindle_plus1: 0x9c,
  spindle_minus1: 0x9d,
  spindle_toggle: 0x9e,
  coolant_flood: 0xa0,
};

type StatusListener = (snap: GrblStatusSnapshot, log: string[]) => void;

export class WebSerialGrblController {
  private port: any = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private encoder = new TextEncoder();
  private decoder = new TextDecoder();
  private readLoopRunning = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private stopFlag = false;
  private pauseFlag = false;

  private okWaiters: Array<(line: string) => void> = [];
  private probeWaiters: Array<(res: ProbeResult) => void> = [];
  private listeners = new Set<StatusListener>();
  public consoleLog: string[] = [];

  public status: GrblStatusSnapshot = {
    connected: false,
    virtualMode: false,
    state: "Disconnected",
    mpos: [0, 0, 0],
    wpos: [0, 0, 0],
    wco: [0, 0, 0],
    feed: 0,
    spindleRpm: 0,
    pins: "",
    probeTriggered: false,
    overrides: [100, 100, 100],
    streaming: false,
    paused: false,
    progressPct: 0,
    currentLine: 0,
    totalLines: 0,
  };

  // Virtual CNC copper surface warp function (realistic FR4 bow)
  private virtualCopperZ(x: number, y: number): number {
    return Number((0.035 * Math.sin(x / 65) + 0.025 * Math.cos(y / 50) - 0.015).toFixed(4));
  }

  get connected(): boolean {
    return this.status.connected;
  }
  get state(): string {
    return this.status.state;
  }
  get streaming(): boolean {
    return this.status.streaming;
  }

  static isSupported(): boolean {
    return typeof navigator !== "undefined" && "serial" in navigator;
  }

  subscribe(fn: StatusListener): () => void {
    this.listeners.add(fn);
    fn({ ...this.status }, [...this.consoleLog]);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    const snap = { ...this.status };
    const logCopy = this.consoleLog.slice(-120);
    for (const fn of this.listeners) fn(snap, logCopy);
  }

  private pushLog(line: string): void {
    this.consoleLog.push(line);
    if (this.consoleLog.length > 260) {
      this.consoleLog = this.consoleLog.slice(-260);
    }
    this.emit();
  }

  /** Start Virtual GRBL 1.1 CNC Simulator (no physical USB required!) */
  connectVirtual(): void {
    this.disconnectSync();
    this.status = {
      ...this.status,
      connected: true,
      virtualMode: true,
      state: "Idle (Virtual CNC)",
      mpos: [-150, 90, 5],
      wpos: [-150, 90, 5],
      wco: [0, 0, 0],
      pins: "",
      probeTriggered: false,
      overrides: [100, 100, 100],
      streaming: false,
      paused: false,
    };
    this.pushLog("[SIM] Virtual GRBL 1.1h CNC Connected (Copper Probe Pin Ready)");
    this.emit();
  }

  /** Toggle simulated copper pin contact (`Pn:P`) in Virtual Mode for live testing */
  setVirtualProbeContact(active: boolean): void {
    if (!this.status.virtualMode) return;
    this.status.probeTriggered = active;
    this.status.pins = active ? "P" : "";
    this.pushLog(active ? "<<< <Idle|Pn:P> [Copper Pin TOUCHED!]" : "<<< <Idle> [Copper Pin OPEN]");
    this.emit();
  }

  async connect(baudRate = 115200): Promise<void> {
    if (!WebSerialGrblController.isSupported()) {
      throw new Error("Web Serial غير مدعوم بهذا المتصفح — استخدم Chrome أو Edge، أو فعّل وضع المحاكاة الافتراضية.");
    }
    await this.disconnect();
    const nav = navigator as any;
    this.port = await nav.serial.requestPort();
    await this.port.open({ baudRate });
    this.writer = this.port.writable.getWriter();
    this.reader = this.port.readable.getReader();

    this.status = {
      ...this.status,
      connected: true,
      virtualMode: false,
      state: "Idle",
      streaming: false,
      paused: false,
    };
    this.pushLog(`[USB] Connected via Web Serial @ ${baudRate}`);
    this.startReadLoop();
    this.startStatusPoller();
    // Request initial WCS/status
    await this.sendRealtime("status");
    this.emit();
  }

  private startReadLoop(): void {
    if (!this.reader || this.readLoopRunning) return;
    this.readLoopRunning = true;
    let buffer = "";
    const loop = async () => {
      try {
        while (this.readLoopRunning && this.reader) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (!value) continue;
          buffer += this.decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";
          for (const raw of lines) {
            const line = raw.trim();
            if (!line) continue;
            this.handleIncomingLine(line);
          }
        }
      } catch {
        // Port closed or unplugged
      } finally {
        this.readLoopRunning = false;
      }
    };
    loop();
  }

  private handleIncomingLine(line: string): void {
    if (line.startsWith("<") && line.endsWith(">")) {
      const parsed = parseGrblStatusLine(line, this.status.wco);
      if (parsed) {
        this.status = { ...this.status, ...parsed, connected: true };
        this.emit();
      }
      return;
    }

    const prb = parseGrblProbeLine(line, this.status.wco);
    if (prb) {
      this.pushLog(`<<< ${line}`);
      const w = this.probeWaiters.shift();
      if (w) w(prb);
      return;
    }

    this.pushLog(`<<< ${line}`);
    if (line === "ok" || line.startsWith("error:") || line.startsWith("ALARM:")) {
      if (line.startsWith("ALARM:")) {
        this.status.state = line;
        this.emit();
      }
      const w = this.okWaiters.shift();
      if (w) w(line);
    }
  }

  private startStatusPoller(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = setInterval(() => {
      if (this.status.connected && !this.status.virtualMode && this.writer) {
        this.writer.write(new Uint8Array([0x3f])).catch(() => {});
      }
    }, 220);
  }

  private disconnectSync(): void {
    this.stopFlag = true;
    this.readLoopRunning = false;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.status.connected = false;
    this.status.virtualMode = false;
    this.status.streaming = false;
    this.status.state = "Disconnected";
  }

  async disconnect(): Promise<void> {
    this.disconnectSync();
    try {
      if (this.reader) {
        await this.reader.cancel().catch(() => {});
        this.reader.releaseLock();
        this.reader = null;
      }
      if (this.writer) {
        this.writer.releaseLock();
        this.writer = null;
      }
      if (this.port) {
        await this.port.close().catch(() => {});
        this.port = null;
      }
    } finally {
      this.pushLog("[USB] Disconnected");
      this.emit();
    }
  }

  private execVirtualLine(clean: string): { reply: string; probe?: ProbeResult } {
    const upper = clean.toUpperCase();
    // Parse G92 / G10 L20 zeroing
    if (upper.startsWith("G92") || upper.startsWith("G10 L20")) {
      const xm = upper.match(/X([-\d.]+)/);
      const ym = upper.match(/Y([-\d.]+)/);
      const zm = upper.match(/Z([-\d.]+)/);
      if (xm) this.status.wco[0] = Number((this.status.mpos[0] - Number(xm[1])).toFixed(4));
      if (ym) this.status.wco[1] = Number((this.status.mpos[1] - Number(ym[1])).toFixed(4));
      if (zm) this.status.wco[2] = Number((this.status.mpos[2] - Number(zm[1])).toFixed(4));
      this.status.wpos = [
        Number((this.status.mpos[0] - this.status.wco[0]).toFixed(4)),
        Number((this.status.mpos[1] - this.status.wco[1]).toFixed(4)),
        Number((this.status.mpos[2] - this.status.wco[2]).toFixed(4)),
      ];
      return { reply: "ok" };
    }

    // Parse G38.2 probing
    if (upper.includes("G38.2")) {
      const xm = upper.match(/X([-\d.]+)/);
      const ym = upper.match(/Y([-\d.]+)/);
      const zm = upper.match(/Z([-\d.]+)/);
      const isRel = upper.includes("G91");
      let [wx, wy, wz] = this.status.wpos;
      if (zm && !xm && !ym) {
        // Z copper surface touch!
        wz = this.virtualCopperZ(wx, wy);
      } else {
        if (xm) wx = isRel ? wx + Number(xm[1]) * 0.45 : Number(xm[1]);
        if (ym) wy = isRel ? wy + Number(ym[1]) * 0.45 : Number(ym[1]);
        if (zm) wz = isRel ? wz + Number(zm[1]) * 0.45 : Number(zm[1]);
      }
      this.status.wpos = [Number(wx.toFixed(4)), Number(wy.toFixed(4)), Number(wz.toFixed(4))];
      this.status.mpos = [
        Number((wx + this.status.wco[0]).toFixed(4)),
        Number((wy + this.status.wco[1]).toFixed(4)),
        Number((wz + this.status.wco[2]).toFixed(4)),
      ];
      const prb: ProbeResult = {
        success: true,
        mpos: [...this.status.mpos],
        wpos: [...this.status.wpos],
        raw: `[PRB:${this.status.mpos[0].toFixed(3)},${this.status.mpos[1].toFixed(3)},${this.status.mpos[2].toFixed(3)}:1]`,
      };
      return { reply: "ok", probe: prb };
    }

    // Parse Spindle M3 / M5
    if (upper.startsWith("M3")) {
      const sm = upper.match(/S([\d.]+)/);
      this.status.spindleRpm = sm ? Number(sm[1]) : 10000;
      return { reply: "ok" };
    }
    if (upper.startsWith("M5")) {
      this.status.spindleRpm = 0;
      return { reply: "ok" };
    }

    // Parse Motion (G0, G1, $J=)
    const isRel = upper.includes("G91");
    const xm = upper.match(/X([-\d.]+)/);
    const ym = upper.match(/Y([-\d.]+)/);
    const zm = upper.match(/Z([-\d.]+)/);
    const fm = upper.match(/F([\d.]+)/);
    if (fm) this.status.feed = Number(fm[1]);
    if (xm || ym || zm) {
      let [wx, wy, wz] = this.status.wpos;
      if (xm) wx = isRel ? wx + Number(xm[1]) : Number(xm[1]);
      if (ym) wy = isRel ? wy + Number(ym[1]) : Number(ym[1]);
      if (zm) wz = isRel ? wz + Number(zm[1]) : Number(zm[1]);
      this.status.wpos = [Number(wx.toFixed(4)), Number(wy.toFixed(4)), Number(wz.toFixed(4))];
      this.status.mpos = [
        Number((wx + this.status.wco[0]).toFixed(4)),
        Number((wy + this.status.wco[1]).toFixed(4)),
        Number((wz + this.status.wco[2]).toFixed(4)),
      ];
    }
    if (upper === "$X") this.status.state = "Idle (Virtual CNC)";
    if (upper === "$H") {
      this.status.mpos = [0, 0, 0];
      this.status.wpos = [-this.status.wco[0], -this.status.wco[1], -this.status.wco[2]];
    }
    return { reply: "ok" };
  }

  async sendCommandWaitOk(cmd: string, timeoutMs = 15000): Promise<string> {
    const clean = cmd.split("(")[0].trim();
    if (!clean) return "ok";

    if (this.status.virtualMode) {
      this.pushLog(`>>> ${clean}`);
      const res = this.execVirtualLine(clean);
      await new Promise((r) => setTimeout(r, 15));
      if (res.probe) this.pushLog(`<<< ${res.probe.raw}`);
      this.pushLog(`<<< ${res.reply}`);
      this.emit();
      return res.reply;
    }

    if (!this.writer) throw new Error("الماكينة غير متصلة عبر USB (اتصل أو فعّل وضع المحاكاة الافتراضية).");
    this.pushLog(`>>> ${clean}`);
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.okWaiters.indexOf(onOk);
        if (idx >= 0) this.okWaiters.splice(idx, 1);
        reject(new Error(`انتهت مهلة انتظار رد GRBL للأمر: ${clean}`));
      }, timeoutMs);
      const onOk = (reply: string) => {
        clearTimeout(timer);
        if (reply.startsWith("error:") || reply.startsWith("ALARM:")) {
          reject(new Error(`GRBL ${reply} عند الأمر: ${clean}`));
        } else {
          resolve(reply);
        }
      };
      this.okWaiters.push(onOk);
      this.writer!.write(this.encoder.encode(clean + "\n")).catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  async sendCommand(cmd: string): Promise<void> {
    for (const line of cmd.split(/\r?\n/)) {
      const clean = line.trim();
      if (!clean) continue;
      await this.sendCommandWaitOk(clean);
    }
  }

  /** Send G38.2 probing command and wait for GRBL's real `[PRB:x,y,z:1]` trigger coordinates */
  async probeAndWait(probeGcode: string, timeoutMs = 45000): Promise<ProbeResult> {
    if (this.status.virtualMode) {
      this.status.state = "Probe (Virtual)";
      this.status.probeTriggered = false;
      this.emit();
      this.pushLog(`>>> ${probeGcode}`);
      await new Promise((r) => setTimeout(r, 90));
      const res = this.execVirtualLine(probeGcode);
      this.status.probeTriggered = true;
      this.status.pins = "P";
      if (res.probe) this.pushLog(`<<< ${res.probe.raw}`);
      this.emit();
      await new Promise((r) => setTimeout(r, 60));
      this.status.probeTriggered = false;
      this.status.pins = "";
      this.status.state = "Idle (Virtual CNC)";
      this.emit();
      return res.probe!;
    }

    if (!this.writer) throw new Error("الماكينة غير متصلة عبر USB — اتصل أولاً أو فعّل وضع المحاكاة الافتراضية.");
    const probePromise = new Promise<ProbeResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.probeWaiters.indexOf(onPrb);
        if (idx >= 0) this.probeWaiters.splice(idx, 1);
        reject(new Error("لم يلمس مجس النحاس (Probe Timeout / ALARM:5)"));
      }, timeoutMs);
      const onPrb = (prb: ProbeResult) => {
        clearTimeout(timer);
        resolve(prb);
      };
      this.probeWaiters.push(onPrb);
    });

    await this.sendCommandWaitOk(probeGcode, timeoutMs);
    const prb = await probePromise;
    if (!prb.success) {
      throw new Error("فشل كشف التلامس (:0) — تأكد من توصيل سلك الـ Probe Pin (A5) بلوح النحاس والريشة.");
    }
    return prb;
  }

  async sendRealtime(action: string): Promise<void> {
    if (action === "estop") {
      this.stopFlag = true;
      this.pauseFlag = false;
      this.status.streaming = false;
      this.status.paused = false;
      this.status.spindleRpm = 0;
    } else if (action === "hold") {
      this.pauseFlag = true;
      this.status.paused = true;
      this.status.state = "Hold:0";
    } else if (action === "resume") {
      this.pauseFlag = false;
      this.status.paused = false;
      this.status.state = this.status.streaming ? "Run" : "Idle";
    }

    if (this.status.virtualMode) {
      const [f, r, s] = this.status.overrides;
      if (action === "feed_reset") this.status.overrides = [100, r, s];
      else if (action === "feed_plus") this.status.overrides = [Math.min(200, f + 10), r, s];
      else if (action === "feed_minus") this.status.overrides = [Math.max(10, f - 10), r, s];
      else if (action === "rapid_100") this.status.overrides = [f, 100, s];
      else if (action === "rapid_50") this.status.overrides = [f, 50, s];
      else if (action === "rapid_25") this.status.overrides = [f, 25, s];
      else if (action === "spindle_reset") this.status.overrides = [f, r, 100];
      else if (action === "spindle_plus") this.status.overrides = [f, r, Math.min(200, s + 10)];
      else if (action === "spindle_minus") this.status.overrides = [f, r, Math.max(10, s - 10)];
      this.pushLog(`[SIM RT] ${action}`);
      this.emit();
      return;
    }

    if (!this.writer) return;
    const byte = GRBL_REALTIME_BYTES[action];
    if (byte !== undefined) {
      await this.writer.write(new Uint8Array([byte]));
      if (action !== "status") this.pushLog(`[RT] ${action} (0x${byte.toString(16)})`);
    }
  }

  async jog(dx: number, dy: number, dz: number, feed = 600): Promise<void> {
    const parts: string[] = [];
    if (Math.abs(dx) > 1e-6) parts.push(`X${dx.toFixed(3)}`);
    if (Math.abs(dy) > 1e-6) parts.push(`Y${dy.toFixed(3)}`);
    if (Math.abs(dz) > 1e-6) parts.push(`Z${dz.toFixed(3)}`);
    if (parts.length > 0) {
      await this.sendCommandWaitOk(`$J=G91 G21 ${parts.join(" ")} F${Math.round(feed)}`);
    }
  }

  async streamGcode(gcode: string): Promise<void> {
    if (!this.status.connected) {
      throw new Error("الماكينة غير متصلة عبر USB — اتصل أو فعّل وضع المحاكاة الافتراضية.");
    }
    this.stopFlag = false;
    this.pauseFlag = false;
    const lines = gcode
      .split(/\r?\n/)
      .map((l) => l.split("(")[0].trim())
      .filter(Boolean);

    this.status.streaming = true;
    this.status.paused = false;
    this.status.state = this.status.virtualMode ? "Run (Virtual)" : "Run";
    this.status.totalLines = lines.length;
    this.status.currentLine = 0;
    this.status.progressPct = 0;
    this.emit();

    try {
      for (let i = 0; i < lines.length; i++) {
        if (this.stopFlag) break;
        while (this.pauseFlag && !this.stopFlag) {
          await new Promise((r) => setTimeout(r, 80));
        }
        if (this.stopFlag) break;
        await this.sendCommandWaitOk(lines[i]);
        this.status.currentLine = i + 1;
        this.status.progressPct = Number((((i + 1) / Math.max(1, lines.length)) * 100).toFixed(1));
        if (i % 4 === 0 || i === lines.length - 1) this.emit();
      }
    } finally {
      this.status.streaming = false;
      this.status.paused = false;
      this.status.state = this.status.connected
        ? this.status.virtualMode
          ? "Idle (Virtual CNC)"
          : "Idle"
        : "Disconnected";
      this.emit();
    }
  }
}

export const webSerialGrbl = new WebSerialGrblController();
