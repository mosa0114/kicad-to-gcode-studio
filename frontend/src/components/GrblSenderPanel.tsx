import React, { useEffect, useRef, useState } from "react";
import { Usb, Gamepad2, ShieldAlert, Play, Pause, Crosshair, Upload, Plus, Trash2, Sparkles } from "lucide-react";
import type { CoordinatePlan, HeightMapGrid, JobConfig } from "../types/studio";
import {
  connectGrbl,
  disconnectGrbl,
  fetchGrblPorts,
  fetchGrblStatus,
  fetchProbeGrid,
  jogGrbl,
  sendGrblCommand,
  sendGrblRealtime,
  streamFileToGrbl,
} from "../api/client";
import { generateSampleHeightMap, parseBcncProbeText } from "../engine/camMath";
import { GrblSettingsPanel } from "./GrblSettingsDrawer";

interface GrblSenderPanelProps {
  projectId: string | null;
  config: JobConfig;
  plan: CoordinatePlan | null;
  heightmap: HeightMapGrid | null;
  generatedFiles: string[];
  onChangeConfig: (next: JobConfig, autoRegen?: boolean) => void;
  onSetHeightmap: (grid: HeightMapGrid | null, nextConfig?: JobConfig) => void;
  onNotify: (msg: string) => void;
}

export const GrblSenderPanel: React.FC<GrblSenderPanelProps> = ({
  projectId,
  config,
  plan,
  heightmap,
  generatedFiles,
  onChangeConfig,
  onSetHeightmap,
  onNotify,
}) => {
  const [ports, setPorts] = useState<Array<{ port: string; description: string }>>([]);
  const [selectedPort, setSelectedPort] = useState("");
  const [grblState, setGrblState] = useState<any>({ connected: false, state: "Disconnected", wpos: [0, 0, 0] });
  const [stepMm, setStepMm] = useState(1.0);
  const [gamepadActive, setGamepadActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState("01_Face1_Bottom_Copper_Isolation.nc");
  const [addingMacro, setAddingMacro] = useState(false);
  const [newMacroName, setNewMacroName] = useState("");
  const [newMacroGcode, setNewMacroGcode] = useState("G90\nG0 Z10\nG0 X0 Y0");
  const probeFileRef = useRef<HTMLInputElement>(null);

  const refreshPorts = async () => {
    const list = await fetchGrblPorts();
    setPorts(list);
    if (list.length > 0 && !selectedPort) setSelectedPort(list[0].port);
  };

  useEffect(() => {
    refreshPorts();
    const timer = setInterval(async () => {
      try {
        const res = await fetchGrblStatus();
        setGrblState(res.status);
      } catch {
        // ignore offline polling errors
      }
    }, 1000);
    return () => clearInterval(timer);
  }, []);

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
          jogGrbl(ax * stepMm, ay * stepMm, az * (stepMm * 0.5), 600).catch(() => {});
        }
      }
      raf = requestAnimationFrame(poll);
    };
    raf = requestAnimationFrame(poll);
    return () => cancelAnimationFrame(raf);
  }, [gamepadActive, stepMm]);

  const handleConnect = async () => {
    try {
      if (grblState.connected) {
        await disconnectGrbl();
        onNotify("تم فصل الاتصال عن الماكينة.");
      } else if (selectedPort) {
        await connectGrbl(selectedPort);
        onNotify(`تم الاتصال بالمنفذ ${selectedPort}`);
      }
    } catch (e: any) {
      onNotify(`خطأ اتصال GRBL: ${e.message}`);
    }
  };

  const handleDownloadProbeGrid = async () => {
    if (!projectId) return;
    const res = await fetchProbeGrid(projectId);
    const blob = new Blob([res.gcode], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "Autolevel_ZProbe_Grid.nc";
    a.click();
    URL.revokeObjectURL(url);
    onNotify("تم تنزيل ملف مسح السطح (Z-Probe Grid).");
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="card">
        <div className="card-title">
          <span>اتصال USB المباشر (GRBL 1.1)</span>
          <span className={`badge ${grblState.connected ? "badge-ok" : "badge-err"}`}>{grblState.state}</span>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 6 }}>
          <select dir="ltr" value={selectedPort} onChange={(e) => setSelectedPort(e.target.value)}>
            <option value="">-- Select Port --</option>
            {ports.map((p) => (
              <option key={p.port} value={p.port}>{p.port} ({p.description})</option>
            ))}
          </select>
          <button className="btn btn-primary btn-sm" onClick={handleConnect}>
            <Usb size={13} /> {grblState.connected ? "فصل" : "اتصال"}
          </button>
        </div>
        <div dir="ltr" style={{ fontFamily: "monospace", fontSize: 11, color: "#94a3b8", marginTop: 4 }}>
          WPos: X={Number(grblState.wpos?.[0] ?? 0).toFixed(2)} Y={Number(grblState.wpos?.[1] ?? 0).toFixed(2)} Z={Number(grblState.wpos?.[2] ?? 0).toFixed(2)}
        </div>
      </div>

      <div className="card">
        <div className="card-title">
          <span>التحكم اليدوي + الجوستك (bCNC Jog)</span>
          <button
            className={`btn btn-sm ${gamepadActive ? "btn-active" : ""}`}
            onClick={() => setGamepadActive((v) => !v)}
          >
            <Gamepad2 size={13} /> {gamepadActive ? "الجوستك شغال" : "تفعيل الجوستك"}
          </button>
        </div>
        <div dir="ltr" style={{ display: "flex", gap: 4, marginBottom: 8 }}>
          {[0.1, 0.5, 1, 5, 10].map((s) => (
            <button key={s} className={`btn btn-sm ${stepMm === s ? "btn-active" : ""}`} style={{ flex: 1 }} onClick={() => setStepMm(s)}>
              {s}mm
            </button>
          ))}
        </div>
        <div dir="ltr" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 5 }}>
          <button className="btn btn-sm" onClick={() => jogGrbl(0, 0, stepMm)}>Z+</button>
          <button className="btn btn-primary btn-sm" onClick={() => jogGrbl(0, stepMm, 0)}>Y+</button>
          <button className="btn btn-warn btn-sm" onClick={() => jogGrbl(0, 0, -stepMm)}>Z-</button>
          <button className="btn btn-primary btn-sm" onClick={() => jogGrbl(-stepMm, 0, 0)}>X-</button>
          <button className="btn btn-success btn-sm" onClick={() => sendGrblCommand("G92 X0 Y0")}>Zero XY</button>
          <button className="btn btn-primary btn-sm" onClick={() => jogGrbl(stepMm, 0, 0)}>X+</button>
          <button className="btn btn-sm" onClick={() => sendGrblCommand("G92 Z0")}>Zero Z</button>
          <button className="btn btn-primary btn-sm" onClick={() => jogGrbl(0, -stepMm, 0)}>Y-</button>
          <button className="btn btn-danger btn-sm" onClick={() => sendGrblRealtime("estop")}>
            <ShieldAlert size={13} /> E-STOP
          </button>
        </div>
      </div>

      <div className="card">
        <div className="card-title">
          <span>ماكروز bCNC القابلة للتعديل (Macros)</span>
          <button className="btn btn-sm" onClick={() => setAddingMacro((v) => !v)}><Plus size={12} /> جديد</button>
        </div>
        {addingMacro && (
          <div style={{ display: "flex", flexDirection: "column", gap: 5, marginBottom: 8, padding: 6, background: "#0b1325", borderRadius: 6 }}>
            <input type="text" placeholder="اسم الماكرو (مثلاً: تصفير Z)" value={newMacroName} onChange={(e) => setNewMacroName(e.target.value)} />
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
                onClick={() => sendGrblCommand(m.gcode).then(() => onNotify(`تم إرسال الماكرو: ${m.name}`)).catch((e) => onNotify(e.message))}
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

      <div className="card">
        <div className="card-title">
          <span>تسوية السطح (bCNC Autolevel + Heatmap)</span>
          <input
            type="checkbox"
            checked={config.autolevel.enabled}
            onChange={(e) => onChangeConfig({ ...config, autolevel: { ...config.autolevel, enabled: e.target.checked } }, true)}
            title="تفعيل تعويض Z تلقائياً داخل G-Code"
          />
        </div>
        <div className="field-row">
          <label className="field">نقاط X
            <input type="number" min={2} max={15} value={config.autolevel.grid_nx} onChange={(e) => onChangeConfig({ ...config, autolevel: { ...config.autolevel, grid_nx: Number(e.target.value) || 5 } })} />
          </label>
          <label className="field">نقاط Y
            <input type="number" min={2} max={15} value={config.autolevel.grid_ny} onChange={(e) => onChangeConfig({ ...config, autolevel: { ...config.autolevel, grid_ny: Number(e.target.value) || 4 } })} />
          </label>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
          <button className="btn btn-primary btn-sm" disabled={!projectId} onClick={handleDownloadProbeGrid}>
            توليد ملف مسح السطح Z-Probe (.nc)
          </button>
          <div style={{ display: "flex", gap: 5 }}>
            <button className="btn btn-sm" style={{ flex: 1 }} onClick={() => probeFileRef.current?.click()}>
              <Upload size={12} /> رفع ملف .probe
            </button>
            <input
              ref={probeFileRef}
              type="file"
              accept=".probe,.txt"
              hidden
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                try {
                  const grid = parseBcncProbeText(await f.text());
                  const nextCfg = { ...config, autolevel: { ...config.autolevel, enabled: true } };
                  onSetHeightmap(grid, nextCfg);
                  onNotify(`تم تحميل خريطة السطح (${grid.x_coords.length}×${grid.y_coords.length}) وتفعيل تعويض Z!`);
                } catch (err: any) {
                  onNotify(err.message);
                }
              }}
            />
            <button
              className="btn btn-sm"
              style={{ flex: 1 }}
              disabled={!plan}
              onClick={() => {
                if (!plan) return;
                const sample = generateSampleHeightMap(plan.work_bbox, config.autolevel.grid_nx, config.autolevel.grid_ny);
                const nextCfg = { ...config, autolevel: { ...config.autolevel, enabled: true } };
                onSetHeightmap(sample, nextCfg);
                onNotify("تم توليد خريطة ارتفاع تجريبية وتفعيل Heatmap + تعويض Z!");
              }}
            >
              <Sparkles size={12} /> تجربة Heatmap
            </button>
          </div>
          {heightmap && (
            <div style={{ fontSize: 11, color: "#4ade80", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span>✓ خريطة نشطة ({heightmap.x_coords.length}×{heightmap.y_coords.length})</span>
              <button
                className="btn btn-sm"
                onClick={() => onSetHeightmap(null, { ...config, autolevel: { ...config.autolevel, enabled: false } })}
              >
                مسح
              </button>
            </div>
          )}
        </div>
      </div>

      <GrblSettingsPanel onNotify={onNotify} />

      {projectId && generatedFiles.length > 0 && (
        <div className="card">
          <div className="card-title"><span>تشغيل ملف مباشر على الماكينة</span></div>
          <select value={selectedFile} onChange={(e) => setSelectedFile(e.target.value)} style={{ marginBottom: 6 }}>
            {generatedFiles.filter((f) => f.endsWith(".nc")).map((f) => (
              <option key={f} value={f}>{f}</option>
            ))}
          </select>
          <div style={{ display: "flex", gap: 6 }}>
            <button
              className="btn btn-success btn-sm"
              style={{ flex: 1 }}
              onClick={() => streamFileToGrbl(projectId, selectedFile).then(() => onNotify(`بدأ تشغيل ${selectedFile}`)).catch((e) => onNotify(e.message))}
            >
              <Play size={13} /> تشغيل
            </button>
            <button className="btn btn-warn btn-sm" onClick={() => sendGrblRealtime("hold")}><Pause size={13} /></button>
          </div>
        </div>
      )}
    </div>
  );
};
