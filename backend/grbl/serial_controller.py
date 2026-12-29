"""GRBL 1.1 USB Serial Controller — bCNC-inspired streaming, jogging, overrides & status parser."""
from __future__ import annotations
import re
import threading
import time
from typing import Any

try:
    import serial
    import serial.tools.list_ports
except ImportError:  # pragma: no cover
    serial = None


def parse_grbl_status(line: str) -> dict[str, Any]:
    """Parse a GRBL 1.1 status report like <Idle|MPos:0,0,0|WCO:0,0,0|FS:0,10000|Pn:P|Ov:100,100,100>."""
    cleaned = line.strip().lstrip("<").rstrip(">")
    parts = cleaned.split("|")
    info: dict[str, Any] = {
        "state": parts[0] if parts else "Unknown",
        "mpos": [0.0, 0.0, 0.0],
        "wpos": [0.0, 0.0, 0.0],
        "wco": [0.0, 0.0, 0.0],
        "feed": 0.0,
        "spindle_rpm": 0,
        "pins": "",
        "probe_triggered": False,
        "overrides": [100, 100, 100],
    }
    has_wpos = False
    for part in parts[1:]:
        if part.startswith("MPos:"):
            info["mpos"] = [float(v) for v in part[5:].split(",")[:3]]
        elif part.startswith("WPos:"):
            info["wpos"] = [float(v) for v in part[5:].split(",")[:3]]
            has_wpos = True
        elif part.startswith("WCO:"):
            info["wco"] = [float(v) for v in part[4:].split(",")[:3]]
        elif part.startswith("FS:"):
            vals = part[3:].split(",")
            info["feed"] = float(vals[0]) if vals else 0.0
            info["spindle_rpm"] = int(float(vals[1])) if len(vals) > 1 else 0
        elif part.startswith("Pn:"):
            pins = part[3:].strip()
            info["pins"] = pins
            info["probe_triggered"] = "P" in pins
        elif part.startswith("Ov:"):
            vals = [int(float(v)) for v in part[3:].split(",")[:3]]
            if len(vals) == 3:
                info["overrides"] = vals
    if not has_wpos:
        info["wpos"] = [round(info["mpos"][i] - info["wco"][i], 4) for i in range(3)]
    return info


def parse_grbl_probe(line: str, wco: list[float] | None = None) -> dict[str, Any] | None:
    """Parse GRBL 1.1 probe response like [PRB:0.000,0.000,-1.234:1]."""
    m = re.match(r"^\[PRB:([-\d.]+),([-\d.]+),([-\d.]+):([01])\]$", line.strip())
    if not m:
        return None
    mx, my, mz = float(m.group(1)), float(m.group(2)), float(m.group(3))
    off = wco or [0.0, 0.0, 0.0]
    return {
        "success": m.group(4) == "1",
        "mpos": [mx, my, mz],
        "wpos": [round(mx - off[0], 4), round(my - off[1], 4), round(mz - off[2], 4)],
        "raw": line.strip(),
    }


def build_jog_command(dx: float = 0.0, dy: float = 0.0, dz: float = 0.0, feed: float = 600.0) -> str:
    """Build a GRBL 1.1 real-time incremental jog command ($J=G91 G21 ...)."""
    axes: list[str] = []
    if abs(dx) > 1e-6:
        axes.append(f"X{dx:.3f}")
    if abs(dy) > 1e-6:
        axes.append(f"Y{dy:.3f}")
    if abs(dz) > 1e-6:
        axes.append(f"Z{dz:.3f}")
    if not axes:
        return ""
    return f"$J=G91 G21 {' '.join(axes)} F{feed:.0f}"


def list_serial_ports() -> list[dict[str, str]]:
    if serial is None:
        return []
    return [
        {"port": p.device, "description": p.description or p.device}
        for p in serial.tools.list_ports.comports()
    ]


class GrblSerialController:
    """Thread-safe GRBL 1.1 USB controller with streaming, feed/spindle overrides, and E-stop."""

    def __init__(self) -> None:
        self._ser: Any = None
        self._lock = threading.Lock()
        self.connected_port: str | None = None
        self.last_status: dict[str, Any] = {
            "connected": False,
            "port": None,
            "state": "Disconnected",
            "mpos": [0.0, 0.0, 0.0],
            "wpos": [0.0, 0.0, 0.0],
            "wco": [0.0, 0.0, 0.0],
            "feed": 0.0,
            "spindle_rpm": 0,
            "pins": "",
            "probe_triggered": False,
            "overrides": [100, 100, 100],
            "progress_pct": 0.0,
            "streaming": False,
        }
        self._stop_flag = threading.Event()
        self._stream_thread: threading.Thread | None = None
        self.console_log: list[str] = []

    def _log(self, msg: str) -> None:
        self.console_log.append(msg)
        if len(self.console_log) > 200:
            self.console_log = self.console_log[-200:]

    def connect(self, port: str, baudrate: int = 115200) -> dict[str, Any]:
        if serial is None:
            raise RuntimeError("pyserial is not installed")
        self.disconnect()
        with self._lock:
            self._ser = serial.Serial(port, baudrate=baudrate, timeout=0.5)
            time.sleep(1.5)
            self._ser.reset_input_buffer()
            self.connected_port = port
            self.last_status["connected"] = True
            self.last_status["port"] = port
            self.last_status["state"] = "Idle"
            self._log(f"Connected to {port} @ {baudrate}")
        return self.poll_status()

    def disconnect(self) -> None:
        self._stop_flag.set()
        with self._lock:
            if self._ser is not None:
                try:
                    self._ser.close()
                except Exception:
                    pass
                self._ser = None
            self.connected_port = None
            self.last_status["connected"] = False
            self.last_status["port"] = None
            self.last_status["state"] = "Disconnected"
            self.last_status["streaming"] = False

    def send_command(self, cmd: str) -> list[str]:
        """Send a single GRBL command line and read response lines."""
        with self._lock:
            if self._ser is None:
                raise RuntimeError("Not connected to a GRBL controller")
            clean = cmd.strip()
            if not clean:
                return []
            self._ser.write((clean + "\n").encode("ascii", errors="ignore"))
            self._log(f">>> {clean}")
            replies: list[str] = []
            deadline = time.time() + 1.5
            while time.time() < deadline:
                raw = self._ser.readline().decode("ascii", errors="ignore").strip()
                if not raw:
                    break
                self._log(f"<<< {raw}")
                replies.append(raw)
                if raw == "ok" or raw.startswith("error:"):
                    break
            return replies

    def send_realtime(self, byte_code: bytes) -> None:
        """Send GRBL 1.1 single-byte realtime command (!, ~, ?, 0x18, 0x85 jog cancel, overrides)."""
        with self._lock:
            if self._ser is not None:
                self._ser.write(byte_code)

    def poll_status(self) -> dict[str, Any]:
        with self._lock:
            if self._ser is None:
                return dict(self.last_status)
            self._ser.write(b"?")
            raw = self._ser.readline().decode("ascii", errors="ignore").strip()
            if raw.startswith("<"):
                parsed = parse_grbl_status(raw)
                self.last_status.update(parsed)
                self.last_status["connected"] = True
                self.last_status["port"] = self.connected_port
        return dict(self.last_status)

    def probe_command(self, cmd: str, timeout_s: float = 40.0) -> dict[str, Any]:
        """Execute a GRBL G38.2 probing command and parse the [PRB:x,y,z:1] trigger response."""
        with self._lock:
            if self._ser is None:
                raise RuntimeError("Not connected to a GRBL controller")
            clean = cmd.strip()
            self._ser.write((clean + "\n").encode("ascii", errors="ignore"))
            self._log(f">>> {clean}")
            deadline = time.time() + timeout_s
            prb_result: dict[str, Any] | None = None
            while time.time() < deadline:
                raw = self._ser.readline().decode("ascii", errors="ignore").strip()
                if not raw:
                    continue
                self._log(f"<<< {raw}")
                parsed = parse_grbl_probe(raw, self.last_status.get("wco"))
                if parsed is not None:
                    prb_result = parsed
                if raw == "ok" and prb_result is not None:
                    return prb_result
                if raw.startswith("error:") or raw.startswith("ALARM:"):
                    raise RuntimeError(f"GRBL probe failed: {raw}")
            raise RuntimeError("GRBL probe timed out without [PRB:...] contact")

    def jog(self, dx: float, dy: float, dz: float, feed: float = 600.0) -> list[str]:
        cmd = build_jog_command(dx, dy, dz, feed)
        return self.send_command(cmd) if cmd else []

    def emergency_stop(self) -> None:
        self._stop_flag.set()
        self.send_realtime(b"\x18")  # GRBL Soft Reset
        self._log("!!! EMERGENCY SOFT RESET (0x18) !!!")

    def stream_gcode(self, gcode: str) -> None:
        if self._ser is None:
            raise RuntimeError("Not connected to a GRBL controller")
        if self.last_status.get("streaming"):
            raise RuntimeError("A G-code job is already streaming")

        lines = [
            l.partition("(")[0].strip()
            for l in gcode.splitlines()
            if l.partition("(")[0].strip()
        ]
        self._stop_flag.clear()
        self.last_status["streaming"] = True
        self.last_status["progress_pct"] = 0.0

        def _worker() -> None:
            try:
                total = max(1, len(lines))
                for idx, line in enumerate(lines, start=1):
                    if self._stop_flag.is_set():
                        break
                    self.send_command(line)
                    self.last_status["progress_pct"] = round((idx / total) * 100.0, 1)
            finally:
                self.last_status["streaming"] = False

        self._stream_thread = threading.Thread(target=_worker, daemon=True)
        self._stream_thread.start()
