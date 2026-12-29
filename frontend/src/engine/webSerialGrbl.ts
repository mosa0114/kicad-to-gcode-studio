/** Direct Chrome/Edge Web Serial API GRBL 1.1 Controller — works straight from GitHub Pages! */

export class WebSerialGrblController {
  private port: any = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private encoder = new TextEncoder();
  public connected = false;
  public state = "Disconnected";
  public streaming = false;
  private stopFlag = false;

  static isSupported(): boolean {
    return typeof navigator !== "undefined" && "serial" in navigator;
  }

  async connect(baudRate = 115200): Promise<void> {
    if (!WebSerialGrblController.isSupported()) {
      throw new Error("Web Serial غير مدعوم بهذا المتصفح — استخدم Chrome أو Edge.");
    }
    const nav = navigator as any;
    this.port = await nav.serial.requestPort();
    await this.port.open({ baudRate });
    this.writer = this.port.writable.getWriter();
    this.connected = true;
    this.state = "Idle (WebSerial USB)";
  }

  async disconnect(): Promise<void> {
    this.stopFlag = true;
    try {
      if (this.writer) {
        this.writer.releaseLock();
        this.writer = null;
      }
      if (this.port) {
        await this.port.close();
        this.port = null;
      }
    } finally {
      this.connected = false;
      this.streaming = false;
      this.state = "Disconnected";
    }
  }

  async sendCommand(cmd: string): Promise<void> {
    if (!this.writer) throw new Error("الماكينة غير متصلة عبر USB.");
    for (const line of cmd.split(/\r?\n/)) {
      const clean = line.trim();
      if (!clean) continue;
      await this.writer.write(this.encoder.encode(clean + "\n"));
    }
  }

  async sendRealtime(action: string): Promise<void> {
    if (!this.writer) return;
    const map: Record<string, number> = {
      hold: 0x21,       // !
      resume: 0x7e,     // ~
      estop: 0x18,      // Ctrl-X Soft Reset
      jog_cancel: 0x85,
      feed_reset: 0x90,
      feed_plus: 0x91,
      feed_minus: 0x92,
    };
    if (action === "estop") this.stopFlag = true;
    const byte = map[action];
    if (byte !== undefined) {
      await this.writer.write(new Uint8Array([byte]));
    }
  }

  async jog(dx: number, dy: number, dz: number, feed = 600): Promise<void> {
    const parts: string[] = [];
    if (Math.abs(dx) > 1e-6) parts.push(`X${dx.toFixed(3)}`);
    if (Math.abs(dy) > 1e-6) parts.push(`Y${dy.toFixed(3)}`);
    if (Math.abs(dz) > 1e-6) parts.push(`Z${dz.toFixed(3)}`);
    if (parts.length > 0) {
      await this.sendCommand(`$J=G91 G21 ${parts.join(" ")} F${Math.round(feed)}`);
    }
  }

  async streamGcode(gcode: string): Promise<void> {
    if (!this.writer) throw new Error("الماكينة غير متصلة عبر USB.");
    this.stopFlag = false;
    this.streaming = true;
    this.state = "Run (WebSerial)";
    try {
      const lines = gcode.split(/\r?\n/).map((l) => l.split("(")[0].trim()).filter(Boolean);
      for (const line of lines) {
        if (this.stopFlag) break;
        await this.writer.write(this.encoder.encode(line + "\n"));
        await new Promise((r) => setTimeout(r, 35));
      }
    } finally {
      this.streaming = false;
      this.state = this.connected ? "Idle (WebSerial USB)" : "Disconnected";
    }
  }
}

export const webSerialGrbl = new WebSerialGrblController();
