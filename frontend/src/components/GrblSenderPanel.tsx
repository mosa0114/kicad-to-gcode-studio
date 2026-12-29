import React, { useEffect, useRef, useState } from "react";
import {
  Usb,
  Gamepad2,
  ShieldAlert,
  Play,
  Pause,
  Crosshair,
  Plus,
  Trash2,
  Terminal,
  Home,
  Unlock,
  Power,
  RotateCcw,
  Send,
} from "lucide-react";
import type { CoordinatePlan, JobConfig } from "../types/studio";
import type { GrblStatusSnapshot } from "../engine/webSerialGrbl";
import {
  connectGrbl,
  disconnectGrbl,
  fetchGrblPorts,
  jogGrbl,
  sendGrblCommand,
  sendGrblRealtime,
  streamFileToGrbl,
} from "../api/client";
import { GrblSettingsPanel } from "./GrblSettingsDrawer";

interface GrblSenderPanelProps {
  projectId: string | null;
  config: JobConfig;
  plan: CoordinatePlan | null;
  grblStatus: GrblStatusSnapshot;
  grblLog: string[];
  generatedFiles: string[];
  onChangeConfig: (next: JobConfig, autoRegen?: boolean) => void;
  onNotify: (msg: string) => void;
}

export const GrblSenderPanel: React.FC<GrblSenderPanelProps> = ({
  projectId,
  config,
  grblStatus,
  grblLog,
  generatedFiles,
  onChangeConfig,
  onNotify,
}) => {
  const [ports, setPorts] = useState<Array<{ port: string; description: string }>>([]);
  const [selectedPort, setSelectedPort] = useState("");
  const [stepMm, setStepMm] = useState(1.0);
  const [jogFeed, setJogFeed] = useState(600);
  const [gamepadActive, setGamepadActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState("");
  const [addingMacro, setAddingMacro] = useState(false);
  const [newMacroName, setNewMacroName] = useState("");
  const [newMacroGcode, setNewMacroGcode] = useState("G90\nG0 Z10\nG0 X0 Y0");
  const [consoleInput, setConsoleInput] = useState("");
  const [cmdHistory, setCmdHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const consoleEndRef = useRef<HTMLDivElement>(null);

  const ncFiles = generatedFiles.filter((f) => f.endsWith(".nc"));
  const activeFile = ncFiles.includes(selectedFile) ? selectedFile : ncFiles[0] || "";

  const refreshPorts = async () => {
    const list = await fetchGrblPorts();
    setPorts(list);
    if (list.length > 0 && !selectedPort) setSelectedPort(list[0].port);
  };

  useEffect(() => {
    refreshPorts();
  }, []);

  useEffect(() => {
    consoleEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [grblLog.length]);

  // USB / Bluetooth Gamepad (Joystick) Polling Loop
  useEffect(() => {
    if (!gamepadActive) return;
    let lastSend = 0;
    let raf = 0;
    const poll = () => {
      const pads = navigator.getGamepads ? navigator.getGamepads() : [];
      const gp = pads[0];
      const now = performance.now();
      if (gp && now - lastSend > 180) {
        const dead = 0.25;
        const ax = Math.abs(gp.axes[0] || 0) > dead ? gp.axes[0] : 0;
        const ay = Math.abs(gp.axes[1] || 0) > dead ? -gp.axes[1] : 0;
        const az = Math.abs(gp.axes[3] || 0) > dead ? -gp.axes[3] : 0;
        if (ax || ay || az) {
          lastSend = now;
          jogGrbl(ax * stepMm, ay * stepMm, az * (stepMm * 0.5), jogFeed).catch(() => {});
        }
      }
      raf = requestAnimationFrame(poll);
    };
    raf = requestAnimationFrame(poll);
    return () => cancelAnimationFrame(raf);
  }, [gamepadActive, stepMm, jogFeed]);

  const handleConnect = async () => {
    try {
      if (grblStatus.connected) {
        await disconnectGrbl();
        onNotify("تم فصل الاتصال عن الماكينة.");
      } else if (selectedPort) {
        await connectGrbl(selectedPort);
        onNotify(`تم الاتصال بنجاح (${selectedPort})`);
      }
    } catch (e: any) {
      onNotify(`خطأ اتصال GRBL: ${e.message}`);
    }
  };

  const runCmd = async (cmd: string, okMsg?: string) => {
    try {
      await sendGrblCommand(cmd);
      if (okMsg) onNotify(okMsg);
    } catch (e: any) {
      onNotify(e.message);
    }
  };

  const handleConsoleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = consoleInput.trim();
    if (!cmd) return;
    setCmdHistory((prev) => [cmd, ...prev.slice(0, 39)]);
    setHistIdx(-1);
    setConsoleInput("");
    await runCmd(cmd);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {/* Connection & Big Candle/bCNC Live DRO */}
      <div className="card">
        <div className="card-title">
          <span>اتصال الماكينة (bCNC / GRBL 1.1)</span>
          <span className={`badge ${grblStatus.connected ? "badge-ok" : "badge-err"}`}>{grblStatus.state}</span>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 6, marginBottom: 8 }}>
          <select dir="ltr" value={selectedPort} onChange={(e) => setSelectedPort(e.target.value)}>
            {ports.map((p) => (
              <option key={p.port} value={p.port}>{p.port} — {p.description}</option>
            ))}
          </select>
          <button className="btn btn-primary btn-sm" onClick={handleConnect}>
            <Usb size={13} /> {grblStatus.connected ? "فصل" : "اتصال"}
          </button>
        </div>

        {/* Big Live DRO (Work Position & Machine Position) */}
        <div
          dir="ltr"
          style={{
            background: "var(--bg-input)",
            border: "1px solid var(--border-subtle)",
            borderRadius: 8,
            padding: 10,
            fontFamily: "var(--font-mono)",
            fontVariantNumeric: "tabular-nums",
            marginBottom: 8,
          }}
        >
          <div style={{ display: "grid", gridTemplateColumns: "32px 1fr auto", gap: 4, alignItems: "center", fontSize: 13 }}>
            <b style={{ color: "#f87171" }}>X</b>
            <span style={{ fontSize: 15, fontWeight: 800, color: "#f8fafc" }}>{grblStatus.wpos[0].toFixed(3)}</span>
            <button className="btn btn-sm" style={{ padding: "1px 6px", fontSize: 10 }} onClick={() => runCmd("G92 X0", "تم تصفير X=0")}>Zero X</button>

            <b style={{ color: "#4ade80" }}>Y</b>
            <span style={{ fontSize: 15, fontWeight: 800, color: "#f8fafc" }}>{grblStatus.wpos[1].toFixed(3)}</span>
            <button className="btn btn-sm" style={{ padding: "1px 6px", fontSize: 10 }} onClick={() => runCmd("G92 Y0", "تم تصفير Y=0")}>Zero Y</button>

            <b style={{ color: "#38bdf8" }}>Z</b>
            <span style={{ fontSize: 15, fontWeight: 800, color: "#f8fafc" }}>{grblStatus.wpos[2].toFixed(3)}</span>
            <button className="btn btn-sm" style={{ padding: "1px 6px", fontSize: 10 }} onClick={() => runCmd("G92 Z0", "تم تصفير Z=0")}>Zero Z</button>
          </div>
          <div style={{ fontSize: 10, color: "#64748b", marginTop: 5, display: "flex", justifyContent: "space-between" }}>
            <span>MPos: {grblStatus.mpos[0].toFixed(2)}, {grblStatus.mpos[1].toFixed(2)}, {grblStatus.mpos[2].toFixed(2)}</span>
            <span>Pin: <b style={{ color: grblStatus.probeTriggered ? "#4ade80" : "#94a3b8" }}>{grblStatus.pins || "None"}</b></span>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 4 }}>
          <button className="btn btn-sm" onClick={() => runCmd("$H", "Home ($H)")}><Home size={11} /> Home</button>
          <button className="btn btn-sm" onClick={() => runCmd("$X", "Unlock ($X)")}><Unlock size={11} /> Unlock</button>
          <button className="btn btn-sm" onClick={() => runCmd("G90\nG0 Z5\nG0 X0 Y0", "عودة إلى (0,0)")}>Go 0,0</button>
          <button className="btn btn-sm" onClick={() => runCmd("G90\nG0 Z5", "رفع آمن Z5")}>Safe Z</button>
        </div>
      </div>

      {/* Jog + Joystick */}
      <div className="card">
        <div className="card-title">
          <span>التحكم اليدوي + الجوستك (Jog)</span>
          <button
            className={`btn btn-sm ${gamepadActive ? "btn-active" : ""}`}
            onClick={() => setGamepadActive((v) => !v)}
          >
            <Gamepad2 size={13} /> {gamepadActive ? "الجوستك شغال" : "تفعيل الجوستك"}
          </button>
        </div>
        <div dir="ltr" style={{ display: "flex", gap: 4, marginBottom: 6 }}>
          {[0.1, 0.5, 1, 5, 10].map((s) => (
            <button key={s} className={`btn btn-sm ${stepMm === s ? "btn-active" : ""}`} style={{ flex: 1 }} onClick={() => setStepMm(s)}>
              {s}mm
            </button>
          ))}
        </div>
        <div dir="ltr" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 5, marginBottom: 6 }}>
          <button className="btn btn-sm" onClick={() => jogGrbl(0, 0, stepMm, jogFeed).catch((e) => onNotify(e.message))}>Z+</button>
          <button className="btn btn-primary btn-sm" onClick={() => jogGrbl(0, stepMm, 0, jogFeed).catch((e) => onNotify(e.message))}>Y+</button>
          <button className="btn btn-warn btn-sm" onClick={() => jogGrbl(0, 0, -stepMm, jogFeed).catch((e) => onNotify(e.message))}>Z-</button>
          <button className="btn btn-primary btn-sm" onClick={() => jogGrbl(-stepMm, 0, 0, jogFeed).catch((e) => onNotify(e.message))}>X-</button>
          <button className="btn btn-success btn-sm" onClick={() => runCmd("G92 X0 Y0", "تم تصفير XY")}>Zero XY</button>
          <button className="btn btn-primary btn-sm" onClick={() => jogGrbl(stepMm, 0, 0, jogFeed).catch((e) => onNotify(e.message))}>X+</button>
          <button className="btn btn-sm" onClick={() => runCmd("G92 X0 Y0 Z0", "تم تصفير XYZ")}>Zero All</button>
          <button className="btn btn-primary btn-sm" onClick={() => jogGrbl(0, -stepMm, 0, jogFeed).catch((e) => onNotify(e.message))}>Y-</button>
          <button className="btn btn-danger btn-sm" onClick={() => sendGrblRealtime("estop")}>
            <ShieldAlert size={13} /> E-STOP
          </button>
        </div>
        <div className="field-row">
          <label className="field">سرعة التحريك Jog Feed
            <input type="number" step="100" value={jogFeed} onChange={(e) => setJogFeed(Number(e.target.value) || 600)} />
          </label>
          <div className="field" style={{ justifyContent: "flex-end" }}>
            <button
              className={`btn btn-sm ${grblStatus.spindleRpm > 0 ? "btn-warn" : ""}`}
              onClick={() => runCmd(grblStatus.spindleRpm > 0 ? "M5" : `M3 S${config.machine.spindle_rpm}`)}
            >
              <Power size={12} /> {grblStatus.spindleRpm > 0 ? `إيقاف المغزل (${grblStatus.spindleRpm})` : "تشغيل المغزل M3"}
            </button>
          </div>
        </div>
      </div>

      {/* Real-Time GRBL 1.1 Overrides (bCNC Control) */}
      <div className="card">
        <div className="card-title">
          <span>تجاوز السرعات الحي (GRBL Overrides)</span>
          <span dir="ltr" style={{ fontFamily: "monospace", fontSize: 10 }}>
            F:{grblStatus.overrides[0]}% R:{grblStatus.overrides[1]}% S:{grblStatus.overrides[2]}%
          </span>
        </div>
        <div dir="ltr" style={{ display: "grid", gridTemplateColumns: "56px 1fr 1fr 1fr", gap: 4, alignItems: "center", fontSize: 11, marginBottom: 4 }}>
          <span style={{ color: "#94a3b8" }}>Feed</span>
          <button className="btn btn-sm" onClick={() => sendGrblRealtime("feed_minus")}>-10%</button>
          <button className="btn btn-sm" onClick={() => sendGrblRealtime("feed_reset")}>100%</button>
          <button className="btn btn-sm" onClick={() => sendGrblRealtime("feed_plus")}>+10%</button>
        </div>
        <div dir="ltr" style={{ display: "grid", gridTemplateColumns: "56px 1fr 1fr 1fr", gap: 4, alignItems: "center", fontSize: 11, marginBottom: 4 }}>
          <span style={{ color: "#94a3b8" }}>Rapid</span>
          <button className="btn btn-sm" onClick={() => sendGrblRealtime("rapid_25")}>25%</button>
          <button className="btn btn-sm" onClick={() => sendGrblRealtime("rapid_50")}>50%</button>
          <button className="btn btn-sm" onClick={() => sendGrblRealtime("rapid_100")}>100%</button>
        </div>
        <div dir="ltr" style={{ display: "grid", gridTemplateColumns: "56px 1fr 1fr 1fr", gap: 4, alignItems: "center", fontSize: 11 }}>
          <span style={{ color: "#94a3b8" }}>Spindle</span>
          <button className="btn btn-sm" onClick={() => sendGrblRealtime("spindle_minus")}>-10%</button>
          <button className="btn btn-sm" onClick={() => sendGrblRealtime("spindle_reset")}>100%</button>
          <button className="btn btn-sm" onClick={() => sendGrblRealtime("spindle_plus")}>+10%</button>
        </div>
      </div>

      {/* Live G-Code Streamer (Candle/bCNC) */}
      {projectId && ncFiles.length > 0 && (
        <div className="card">
          <div className="card-title">
            <span>تشغيل وبث ملف مباشر للماكينة</span>
            {grblStatus.streaming && <span dir="ltr" className="badge badge-info">{grblStatus.progressPct}%</span>}
          </div>
          <select dir="ltr" value={activeFile} onChange={(e) => setSelectedFile(e.target.value)} style={{ marginBottom: 6 }}>
            {ncFiles.map((f) => (
              <option key={f} value={f}>{f}</option>
            ))}
          </select>
          {grblStatus.streaming && (
            <div style={{ marginBottom: 6 }}>
              <div style={{ background: "#020617", height: 8, borderRadius: 6, overflow: "hidden" }}>
                <div style={{ width: `${grblStatus.progressPct}%`, height: "100%", background: "#38bdf8", transition: "width 0.15s" }} />
              </div>
              <div dir="ltr" style={{ fontSize: 10, color: "#94a3b8", marginTop: 2 }}>
                Line {grblStatus.currentLine} / {grblStatus.totalLines} ({grblStatus.progressPct}%)
              </div>
            </div>
          )}
          <div style={{ display: "flex", gap: 5 }}>
            <button
              className="btn btn-success btn-sm"
              style={{ flex: 1 }}
              disabled={grblStatus.streaming}
              onClick={() => streamFileToGrbl(projectId, activeFile).then(() => onNotify(`اكتمل تشغيل ${activeFile}`)).catch((e) => onNotify(e.message))}
            >
              <Play size={13} /> تشغيل
            </button>
            <button className="btn btn-warn btn-sm" onClick={() => sendGrblRealtime(grblStatus.paused ? "resume" : "hold")}>
              {grblStatus.paused ? <RotateCcw size={13} /> : <Pause size={13} />}
            </button>
            <button className="btn btn-danger btn-sm" onClick={() => sendGrblRealtime("estop")}>
              <ShieldAlert size={13} />
            </button>
          </div>
        </div>
      )}

      {/* Live Interactive GRBL Terminal Console (Candle / bCNC) */}
      <div className="card">
        <div className="card-title">
          <span style={{ display: "flex", alignItems: "center", gap: 5 }}><Terminal size={13} /> طرفية أوامر GRBL الحية (Console)</span>
        </div>
        <div
          dir="ltr"
          style={{
            background: "var(--bg-input)",
            border: "1px solid var(--border-subtle)",
            borderRadius: 8,
            padding: 8,
            height: 120,
            overflowY: "auto",
            fontFamily: "var(--font-mono)",
            fontSize: 11,
            marginBottom: 8,
            textAlign: "left",
          }}
        >
          {grblLog.length === 0 ? (
            <div style={{ color: "#475569" }}>اكتب أي أمر مثل $$ أو $# أو G0 X0 Y0 واضغط Enter...</div>
          ) : (
            grblLog.map((line, i) => (
              <div
                key={i}
                style={{
                  color: line.startsWith(">>>") ? "#38bdf8" : line.includes("PRB") || line.includes("TOUCHED") ? "#4ade80" : line.includes("error") || line.includes("ALARM") ? "#f87171" : "#cbd5e1",
                }}
              >
                {line}
              </div>
            ))
          )}
          <div ref={consoleEndRef} />
        </div>
        <form onSubmit={handleConsoleSubmit} style={{ display: "flex", gap: 4 }}>
          <input
            dir="ltr"
            type="text"
            placeholder="G0 X0 Y0 / $$ / $X ..."
            value={consoleInput}
            onChange={(e) => setConsoleInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowUp" && cmdHistory.length > 0) {
                e.preventDefault();
                const ni = Math.min(cmdHistory.length - 1, histIdx + 1);
                setHistIdx(ni);
                setConsoleInput(cmdHistory[ni]);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                const ni = histIdx - 1;
                setHistIdx(ni);
                setConsoleInput(ni >= 0 ? cmdHistory[ni] : "");
              }
            }}
          />
          <button type="submit" className="btn btn-primary btn-sm"><Send size={12} /></button>
        </form>
      </div>

      {/* Editable bCNC Macros */}
      <div className="card">
        <div className="card-title">
          <span>ماكروز bCNC القابلة للتعديل</span>
          <button className="btn btn-sm" onClick={() => setAddingMacro((v) => !v)}><Plus size={12} /> جديد</button>
        </div>
        {addingMacro && (
          <div style={{ display: "flex", flexDirection: "column", gap: 5, marginBottom: 8, padding: 6, background: "#0b1325", borderRadius: 6 }}>
            <input type="text" placeholder="اسم الماكرو" value={newMacroName} onChange={(e) => setNewMacroName(e.target.value)} />
            <textarea
              dir="ltr"
              rows={3}
              value={newMacroGcode}
              onChange={(e) => setNewMacroGcode(e.target.value)}
              style={{ background: "#020617", color: "#e2e8f0", border: "1px solid #334155", borderRadius: 6, padding: 5, fontFamily: "monospace", fontSize: 11 }}
            />
            <button
              className="btn btn-success btn-sm"
              onClick={() => {
                if (!newMacroName.trim()) return;
                const nextMacros = [...config.machine.macros, { id: `m_${Date.now()}`, name: newMacroName.trim(), description: "Custom Macro", gcode: newMacroGcode }];
                onChangeConfig({ ...config, machine: { ...config.machine, macros: nextMacros } });
                setNewMacroName("");
                setAddingMacro(false);
                onNotify("تمت إضافة الماكرو بنجاح!");
              }}
            >
              حفظ الماكرو
            </button>
          </div>
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
          {config.machine.macros.map((m) => (
            <div key={m.id} style={{ display: "flex", gap: 4 }}>
              <button
                className="btn btn-sm"
                style={{ flex: 1, justifyContent: "space-between" }}
                onClick={() => runCmd(m.gcode, `تم إرسال الماكرو: ${m.name}`)}
              >
                <span>{m.name}</span>
                <Crosshair size={12} />
              </button>
              <button
                className="btn btn-sm"
                title="حذف"
                onClick={() =>
                  onChangeConfig({
                    ...config,
                    machine: { ...config.machine, macros: config.machine.macros.filter((x) => x.id !== m.id) },
                  })
                }
              >
                <Trash2 size={11} />
              </button>
            </div>
          ))}
        </div>
      </div>

      <GrblSettingsPanel onNotify={onNotify} />
    </div>
  );
};
