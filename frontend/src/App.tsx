import React, { useEffect, useRef, useState } from "react";
import {
  Cpu,
  Sliders,
  Layers,
  Scissors,
  Boxes,
  Radio,
  Upload,
  RefreshCw,
  Crosshair,
  Wrench,
  Play,
} from "lucide-react";
import type { CustomTab, GenerateResponse, JobConfig, MachineProfile, ParsedBoard } from "./types/studio";
import {
  detectRuntimeMode,
  downloadProjectZip,
  exportSubset,
  exportToLocalFolder,
  fetchPresets,
  generateProject,
  uploadPcbFile,
} from "./api/client";
import { SAMPLE_KICAD_PCB } from "./engine/sampleBoard";
import { CamCanvas, type CanvasMode } from "./components/CamCanvas";
import { PreflightBanner } from "./components/PreflightBanner";
import { GrblSenderPanel } from "./components/GrblSenderPanel";

type SidebarTab = "machine" | "board" | "milling" | "blocks" | "grbl";

export default function App() {
  const [presets, setPresets] = useState<MachineProfile[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [board, setBoard] = useState<ParsedBoard | null>(null);
  const [config, setConfig] = useState<JobConfig | null>(null);
  const [result, setResult] = useState<GenerateResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [runtimeMode, setRuntimeMode] = useState<"local_server" | "browser_standalone">("browser_standalone");
  const [toast, setToast] = useState<string>("");
  const [tab, setTab] = useState<SidebarTab>("machine");

  // Canvas states
  const [activeFace, setActiveFace] = useState<"face1" | "face2">("face1");
  const [showDrills, setShowDrills] = useState(true);
  const [showCutout, setShowCutout] = useState(true);
  const [canvasMode, setCanvasMode] = useState<CanvasMode>("select_block");
  const [selectedBlockIds, setSelectedBlockIds] = useState<number[]>([]);
  const [scrubIndex, setScrubIndex] = useState<number | null>(null);
  const [repairDepth, setRepairDepth] = useState<number>(-0.08);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    detectRuntimeMode().then(setRuntimeMode);
    fetchPresets().then(setPresets).catch(() => {});
  }, []);

  const loadDemoBoard = async () => {
    const demoFile = new File([SAMPLE_KICAD_PCB], "Demo_WalkieTalkie.kicad_pcb", { type: "text/plain" });
    await handleFile(demoFile);
  };

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(""), 4500);
  };

  const runGenerate = async (pid: string, cfg: JobConfig) => {
    setLoading(true);
    try {
      const gen = await generateProject(pid, cfg);
      setResult(gen);
      setBoard(gen.board);
    } catch (e: any) {
      notify(`خطأ في التوليد: ${e.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handleFile = async (file: File) => {
    setLoading(true);
    try {
      const up = await uploadPcbFile(file);
      setProjectId(up.project_id);
      setBoard(up.board);
      setConfig(up.config);
      setSelectedBlockIds([]);
      setScrubIndex(null);
      await runGenerate(up.project_id, up.config);
      notify(`تم تحميل وتوليد ${file.name} بنجاح!`);
    } catch (e: any) {
      notify(`خطأ تحميل الملف: ${e.message}`);
      setLoading(false);
    }
  };

  const updateConfig = (next: JobConfig, autoRegen = false) => {
    setConfig(next);
    if (autoRegen && projectId) {
      runGenerate(projectId, next);
    }
  };

  const nudgeOffset = (dx: number, dy: number, face2Only = false) => {
    if (!config || !projectId) return;
    const next: JobConfig = {
      ...config,
      offsets: face2Only
        ? {
            ...config.offsets,
            face2_shift_x_mm: Number((config.offsets.face2_shift_x_mm + dx).toFixed(2)),
            face2_shift_y_mm: Number((config.offsets.face2_shift_y_mm + dy).toFixed(2)),
          }
        : {
            ...config.offsets,
            global_shift_x_mm: Number((config.offsets.global_shift_x_mm + dx).toFixed(2)),
            global_shift_y_mm: Number((config.offsets.global_shift_y_mm + dy).toFixed(2)),
          },
    };
    updateConfig(next, true);
  };

  const handleExportRepair = async (mode: "selected" | "resume") => {
    if (!projectId) return;
    const res = await exportSubset(projectId, {
      mode,
      face: activeFace,
      block_ids: selectedBlockIds,
      start_block_index: selectedBlockIds[0] ?? 0,
      override_z: mode === "selected" ? repairDepth : null,
      title: mode === "selected" ? `Repair_${activeFace}_${selectedBlockIds.length}Tracks.nc` : `Resume_${activeFace}.nc`,
    });
    const blob = new Blob([res.gcode], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = res.file_name;
    a.click();
    URL.revokeObjectURL(url);
    notify(`تم تصدير ${res.file_name} بنجاح!`);
  };

  const handleExportFolder = async () => {
    if (!projectId) return;
    const dest = window.prompt("أدخل مسار المجلد المحلي لحفظ ملفات GCODE_READY:", "C:\\Users\\rfgrt\\Downloads\\cnc_k2g_output");
    if (!dest) return;
    try {
      const res = await exportToLocalFolder(projectId, dest);
      notify(`تم نسخ ${res.files_copied} ملف إلى ${res.destination}`);
    } catch (e: any) {
      notify(`فشل الحفظ: ${e.message}`);
    }
  };

  const activeBlocks = result ? (activeFace === "face1" ? result.preview.face1_blocks : result.preview.face2_blocks) : [];

  return (
    <div className="studio-shell">
      {/* Top Bar */}
      <header className="topbar">
        <div className="brand">
          <Cpu size={20} />
          <span>KiCad-to-GCode Studio</span>
          <span className="badge badge-info" style={{ fontSize: 10 }}>
            {runtimeMode === "local_server" ? "Local Full Engine (KiCad + pcb2gcode)" : "GitHub Web Engine + WebSerial USB"}
          </span>
        </div>

        <PreflightBanner
          projectId={projectId}
          preflight={result?.preflight ?? null}
          loading={loading}
          isLocalServer={runtimeMode === "local_server"}
          onDownloadZip={() => {
            if (projectId) downloadProjectZip(projectId).catch((e) => notify(e.message));
          }}
          onExportFolder={handleExportFolder}
        />
      </header>

      {/* Main 3-Column Studio */}
      <div className="workspace-grid">
        {/* Left Controls Sidebar */}
        <aside className="panel-col">
          <div className="tabs">
            <button className={`tab-btn ${tab === "machine" ? "active" : ""}`} onClick={() => setTab("machine")}>
              <Sliders size={15} /> الماكينة
            </button>
            <button className={`tab-btn ${tab === "board" ? "active" : ""}`} onClick={() => setTab("board")}>
              <Layers size={15} /> اللوحة
            </button>
            <button className={`tab-btn ${tab === "milling" ? "active" : ""}`} onClick={() => setTab("milling")}>
              <Scissors size={15} /> الحفر
            </button>
            <button className={`tab-btn ${tab === "blocks" ? "active" : ""}`} onClick={() => setTab("blocks")}>
              <Boxes size={15} /> بلوكات bCNC
            </button>
            <button className={`tab-btn ${tab === "grbl" ? "active" : ""}`} onClick={() => setTab("grbl")}>
              <Radio size={15} /> GRBL
            </button>
          </div>

          <div className="panel-body">
            {!config ? (
              <div className="card" style={{ textAlign: "center", padding: 20 }}>
                <p style={{ fontSize: 12, color: "#94a3b8" }}>ارفع ملف <code>.kicad_pcb</code> لتفعيل جميع إعدادات الضبط والـ bCNC.</p>
                <button className="btn btn-primary" onClick={() => fileInputRef.current?.click()}>
                  <Upload size={14} /> اختيار ملف KiCad
                </button>
              </div>
            ) : (
              <>
                {tab === "machine" && (
                  <>
                    <div className="card">
                      <div className="card-title"><span>بروفايل الماكينة (Machine & WCS)</span></div>
                      <select
                        value={config.machine.name}
                        onChange={(e) => {
                          const found = presets.find((p) => p.name === e.target.value);
                          if (found) updateConfig({ ...config, machine: found }, true);
                        }}
                        style={{ marginBottom: 8 }}
                      >
                        {presets.map((p) => (
                          <option key={p.name} value={p.name}>{p.name}</option>
                        ))}
                      </select>
                      <div className="field-row">
                        <label className="field">عرض اللوح X (mm)
                          <input type="number" value={config.machine.stock_width_mm} onChange={(e) => updateConfig({ ...config, machine: { ...config.machine, stock_width_mm: Number(e.target.value) } })} />
                        </label>
                        <label className="field">ارتفاع اللوح Y (mm)
                          <input type="number" value={config.machine.stock_height_mm} onChange={(e) => updateConfig({ ...config, machine: { ...config.machine, stock_height_mm: Number(e.target.value) } })} />
                        </label>
                      </div>
                      <div className="field-row">
                        <label className="field">نقطة الصفر (Origin)
                          <select value={config.machine.origin} onChange={(e) => updateConfig({ ...config, machine: { ...config.machine, origin: e.target.value as any } }, true)}>
                            <option value="bottom_right">أسفل-يمين (-X, +Y)</option>
                            <option value="bottom_left">أسفل-يسار (+X, +Y)</option>
                            <option value="top_right">أعلى-يمين (-X, -Y)</option>
                            <option value="top_left">أعلى-يسار (+X, -Y)</option>
                          </select>
                        </label>
                        <label className="field">نظام WCS (bCNC)
                          <select value={config.machine.wcs} onChange={(e) => updateConfig({ ...config, machine: { ...config.machine, wcs: e.target.value as any } }, true)}>
                            {["G54", "G55", "G56", "G57", "G58", "G59"].map((w) => <option key={w} value={w}>{w}</option>)}
                          </select>
                        </label>
                      </div>
                      <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, marginTop: 6 }}>
                        <input
                          type="checkbox"
                          checked={config.offsets.auto_center_between_screws}
                          onChange={(e) => updateConfig({ ...config, offsets: { ...config.offsets, auto_center_between_screws: e.target.checked } }, true)}
                        />
                        توسيط تلقائي بالمنتصف تماماً بين برغيي التثبيت
                      </label>
                    </div>

                    <div className="card">
                      <div className="card-title">
                        <span>إزاحة دقيقة فورية (ΔX / ΔY Live Nudge)</span>
                        <span style={{ fontFamily: "monospace" }}>({config.offsets.global_shift_x_mm}, {config.offsets.global_shift_y_mm})</span>
                      </div>
                      <div style={{ display: "flex", gap: 4, marginBottom: 6 }}>
                        {[-3, -1, -0.5, 0.5, 1, 3].map((d) => (
                          <button key={d} className="btn btn-sm" style={{ flex: 1 }} onClick={() => nudgeOffset(d, 0)}>
                            X{d > 0 ? `+${d}` : d}
                          </button>
                        ))}
                      </div>
                      <div style={{ display: "flex", gap: 4, marginBottom: 8 }}>
                        {[-1, -0.5, 0.5, 1].map((d) => (
                          <button key={d} className="btn btn-sm" style={{ flex: 1 }} onClick={() => nudgeOffset(0, d)}>
                            Y{d > 0 ? `+${d}` : d}
                          </button>
                        ))}
                      </div>
                      <div className="card-title" style={{ marginTop: 6 }}>
                        <span>إزاحة الوجه الثاني فقط بعد القلب (Face 2)</span>
                        <span style={{ fontFamily: "monospace" }}>({config.offsets.face2_shift_x_mm}, {config.offsets.face2_shift_y_mm})</span>
                      </div>
                      <div style={{ display: "flex", gap: 4 }}>
                        {[-1, -0.2, 0.2, 1].map((d) => (
                          <button key={d} className="btn btn-sm" style={{ flex: 1 }} onClick={() => nudgeOffset(d, 0, true)}>
                            F2 X{d > 0 ? `+${d}` : d}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="card">
                      <div className="card-title">
                        <span>توجيه نقطتين (bCNC 2-Point Orient)</span>
                        <input
                          type="checkbox"
                          checked={config.orient.enabled}
                          onChange={(e) => {
                            const pts = config.orient.points.length >= 2
                              ? config.orient.points
                              : [
                                  { expected_x: -100, expected_y: 50, actual_x: -100, actual_y: 50 },
                                  { expected_x: -200, expected_y: 130, actual_x: -200, actual_y: 130 },
                                ];
                            updateConfig({ ...config, orient: { ...config.orient, enabled: e.target.checked, points: pts } });
                          }}
                        />
                      </div>
                      <p style={{ fontSize: 11, color: "#94a3b8", margin: "0 0 6px" }}>
                        يعوض أي ميلان زاوي أو انحراف بعد قلب اللوحة أفقياً بدقة ميكرونية.
                      </p>
                      {config.orient.enabled && config.orient.points.map((pt, idx) => (
                        <div key={idx} className="field-row">
                          <label className="field">نقطة {idx + 1} الفعلية X
                            <input
                              type="number"
                              step="0.1"
                              value={pt.actual_x}
                              onChange={(e) => {
                                const pts = [...config.orient.points];
                                pts[idx] = { ...pt, actual_x: Number(e.target.value) };
                                updateConfig({ ...config, orient: { ...config.orient, points: pts } });
                              }}
                            />
                          </label>
                          <label className="field">نقطة {idx + 1} الفعلية Y
                            <input
                              type="number"
                              step="0.1"
                              value={pt.actual_y}
                              onChange={(e) => {
                                const pts = [...config.orient.points];
                                pts[idx] = { ...pt, actual_y: Number(e.target.value) };
                                updateConfig({ ...config, orient: { ...config.orient, points: pts } });
                              }}
                            />
                          </label>
                        </div>
                      ))}
                    </div>
                  </>
                )}

                {tab === "board" && (
                  <>
                    <div className="card">
                      <div className="card-title"><span>تكرار اللوحة بالوسط (Panelization)</span></div>
                      <div className="field-row">
                        <label className="field">عدد الصفوف (عمودياً)
                          <input type="number" min={1} max={4} value={config.panel.rows} onChange={(e) => updateConfig({ ...config, panel: { ...config.panel, rows: Math.max(1, Number(e.target.value)) } })} />
                        </label>
                        <label className="field">عدد الأعمدة (أفقياً)
                          <input type="number" min={1} max={4} value={config.panel.cols} onChange={(e) => updateConfig({ ...config, panel: { ...config.panel, cols: Math.max(1, Number(e.target.value)) } })} />
                        </label>
                      </div>
                      <label className="field">المسافة الفاصلة بين اللوحات (mm)
                        <input type="number" min={2} max={20} step={0.5} value={config.panel.gap_mm} onChange={(e) => updateConfig({ ...config, panel: { ...config.panel, gap_mm: Number(e.target.value) } })} />
                      </label>
                      <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                        <button className="btn btn-sm" style={{ flex: 1 }} onClick={() => updateConfig({ ...config, panel: { rows: 1, cols: 1, gap_mm: 5 } }, true)}>لوحة مفردة 1×1</button>
                        <button className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={() => updateConfig({ ...config, panel: { rows: 2, cols: 1, gap_mm: 5 } }, true)}>نسختين فوق بعض 2×1</button>
                      </div>
                    </div>

                    <div className="card">
                      <div className="card-title">
                        <span>ترقية اللوحة للـ CNC تلقائياً</span>
                        <input type="checkbox" checked={config.upgrade.enabled} onChange={(e) => updateConfig({ ...config, upgrade: { ...config.upgrade, enabled: e.target.checked } })} />
                      </div>
                      <div className="field-row">
                        <label className="field">اتصال النحاس (Zones)
                          <select value={config.upgrade.zone_connection} onChange={(e) => updateConfig({ ...config, upgrade: { ...config.upgrade, zone_connection: e.target.value as any } })}>
                            <option value="full">توصيل كامل (Full)</option>
                            <option value="thermal">جسور حرارية سميكة</option>
                            <option value="keep">بدون تغيير</option>
                          </select>
                        </label>
                        <label className="field">خلوص النحاس (mm)
                          <input type="number" step="0.05" value={config.upgrade.zone_clearance_mm} onChange={(e) => updateConfig({ ...config, upgrade: { ...config.upgrade, zone_clearance_mm: Number(e.target.value) } })} />
                        </label>
                      </div>
                      {result && (
                        <div style={{ fontSize: 11, color: "#4ade80", marginTop: 4 }}>
                          تمت ترقية {result.upgrade_stats.pads_upgraded} باد و {result.upgrade_stats.zones_upgraded} منطقة نحاس بدون تعديل الملف الأصلي.
                        </div>
                      )}
                    </div>
                  </>
                )}

                {tab === "milling" && (
                  <>
                    <div className="card">
                      <div className="card-title"><span>إعدادات الحفر والعزل (Isolation / Voronoi)</span></div>
                      <div className="field-row">
                        <label className="field">نمط العزل
                          <select value={config.milling.mode} onChange={(e) => updateConfig({ ...config, milling: { ...config.milling, mode: e.target.value as any } })}>
                            <option value="isolation">عزل قياسي (Isolation)</option>
                            <option value="voronoi">Voronoi سريع (bCNC/pcb2gcode)</option>
                          </select>
                        </label>
                        <label className="field">عمق الحفر Z (mm)
                          <input type="number" step="0.01" value={config.milling.z_work_mm} onChange={(e) => updateConfig({ ...config, milling: { ...config.milling, z_work_mm: Number(e.target.value) } })} />
                        </label>
                      </div>
                      <div className="field-row">
                        <label className="field">نسخة DeepCut (mm)
                          <input type="number" step="0.01" value={config.milling.deepcut_z_mm} onChange={(e) => updateConfig({ ...config, milling: { ...config.milling, deepcut_z_mm: Number(e.target.value) } })} />
                        </label>
                        <label className="field">عرض العزل (mm)
                          <input type="number" step="0.05" value={config.milling.isolation_width_mm} onChange={(e) => updateConfig({ ...config, milling: { ...config.milling, isolation_width_mm: Number(e.target.value) } })} />
                        </label>
                      </div>
                      <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                        <input type="checkbox" checked={config.milling.optimize_tsp} onChange={(e) => updateConfig({ ...config, milling: { ...config.milling, optimize_tsp: e.target.checked } })} />
                        تحسين ترتيب المسارات تلقائياً (bCNC TSP Shortest Path)
                      </label>
                    </div>

                    <div className="card">
                      <div className="card-title"><span>قص الإطار والجسور (Cutout & Tabs)</span></div>
                      <div className="field-row">
                        <label className="field">عمق القص (mm)
                          <input type="number" step="0.1" value={config.cutout.final_z_mm} onChange={(e) => updateConfig({ ...config, cutout: { ...config.cutout, final_z_mm: Number(e.target.value) } })} />
                        </label>
                        <label className="field">عدد الطبقات (Passes)
                          <input type="number" min={1} max={10} value={config.cutout.passes} onChange={(e) => updateConfig({ ...config, cutout: { ...config.cutout, passes: Number(e.target.value) } })} />
                        </label>
                      </div>
                      <div className="field-row">
                        <label className="field">عرض الجسر Tab (mm)
                          <input type="number" step="0.5" value={config.cutout.tab_width_mm} onChange={(e) => updateConfig({ ...config, cutout: { ...config.cutout, tab_width_mm: Number(e.target.value) } })} />
                        </label>
                        <label className="field">ارتفاع الجسر Z (mm)
                          <input type="number" step="0.1" value={config.cutout.tab_z_mm} onChange={(e) => updateConfig({ ...config, cutout: { ...config.cutout, tab_z_mm: Number(e.target.value) } })} />
                        </label>
                      </div>
                      {config.cutout.custom_tabs.length > 0 && (
                        <button className="btn btn-sm" onClick={() => updateConfig({ ...config, cutout: { ...config.cutout, custom_tabs: [] } }, true)}>
                          مسح الجسور المخصصة ({config.cutout.custom_tabs.length})
                        </button>
                      )}
                    </div>
                  </>
                )}

                {tab === "blocks" && (
                  <>
                    <div className="card">
                      <div className="card-title"><span>إصلاح مسار واحد / استئناف (bCNC Blocks)</span></div>
                      <p style={{ fontSize: 11, color: "#94a3b8", margin: "0 0 8px" }}>
                        اضغط على أي مسار بالرسم أو القائمة لتحديده، ثم صدّر له ملف إصلاح بعمق أعمق أو ملف استئناف!
                      </p>
                      <div className="field-row">
                        <label className="field">عمق الإصلاح (mm)
                          <input type="number" step="0.01" value={repairDepth} onChange={(e) => setRepairDepth(Number(e.target.value))} />
                        </label>
                        <div className="field" style={{ justifyContent: "flex-end" }}>
                          <button className="btn btn-warn btn-sm" disabled={selectedBlockIds.length === 0} onClick={() => handleExportRepair("selected")}>
                            <Wrench size={12} /> إصلاح المحدد ({selectedBlockIds.length})
                          </button>
                        </div>
                      </div>
                      <button
                        className="btn btn-primary btn-sm"
                        style={{ width: "100%", marginTop: 4 }}
                        disabled={selectedBlockIds.length === 0}
                        onClick={() => handleExportRepair("resume")}
                      >
                        <Play size={12} /> توليد ملف استئناف من البلوك #{selectedBlockIds[0] ?? 0}
                      </button>
                    </div>

                    <div className="card" style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 180 }}>
                      <div className="card-title">
                        <span>قائمة البلوكات ({activeBlocks.length})</span>
                        {selectedBlockIds.length > 0 && (
                          <button className="btn btn-sm" onClick={() => setSelectedBlockIds([])}>إلغاء التحديد</button>
                        )}
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 4, overflowY: "auto", maxHeight: 280 }}>
                        {activeBlocks.map((b) => {
                          const disabled = config.staging.disabled_block_ids.includes(b.id);
                          const selected = selectedBlockIds.includes(b.id);
                          return (
                            <div
                              key={b.id}
                              className={`block-item ${selected ? "selected" : ""}`}
                              onClick={() =>
                                setSelectedBlockIds((prev) =>
                                  prev.includes(b.id) ? prev.filter((id) => id !== b.id) : [...prev, b.id]
                                )
                              }
                            >
                              <label style={{ display: "flex", alignItems: "center", gap: 6 }} onClick={(e) => e.stopPropagation()}>
                                <input
                                  type="checkbox"
                                  checked={!disabled}
                                  onChange={() => {
                                    const nextDisabled = disabled
                                      ? config.staging.disabled_block_ids.filter((id) => id !== b.id)
                                      : [...config.staging.disabled_block_ids, b.id];
                                    updateConfig({ ...config, staging: { ...config.staging, disabled_block_ids: nextDisabled } }, true);
                                  }}
                                />
                                <span>{b.name}</span>
                              </label>
                              <span style={{ color: "#64748b", fontFamily: "monospace" }}>{b.points.length} pts</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </>
                )}

                {tab === "grbl" && (
                  <GrblSenderPanel
                    projectId={projectId}
                    config={config}
                    generatedFiles={result?.generated_files ?? []}
                    onChangeConfig={(next) => updateConfig(next)}
                    onNotify={notify}
                  />
                )}

                {tab !== "grbl" && (
                  <button
                    className="btn btn-primary"
                    style={{ width: "100%", padding: 10 }}
                    disabled={loading || !projectId}
                    onClick={() => projectId && runGenerate(projectId, config)}
                  >
                    <RefreshCw size={15} className={loading ? "spin" : ""} />
                    {loading ? "جاري التوليد والتحقق..." : "تحديث وتوليد G-Code الآن"}
                  </button>
                )}
              </>
            )}
          </div>
        </aside>

        {/* Center Interactive 2D Canvas */}
        <main className="canvas-stage">
          <div className="canvas-toolbar">
            <button className="btn btn-primary btn-sm" onClick={() => fileInputRef.current?.click()}>
              <Upload size={13} /> فتح .kicad_pcb
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".kicad_pcb"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleFile(f);
              }}
            />

            <button className={`btn btn-sm ${activeFace === "face1" ? "btn-active" : ""}`} onClick={() => setActiveFace("face1")}>
              Face 1 (سفلي)
            </button>
            <button className={`btn btn-sm ${activeFace === "face2" ? "btn-active" : ""}`} onClick={() => setActiveFace("face2")}>
              Face 2 (علوي مقلوب)
            </button>
            <button className={`btn btn-sm ${showDrills ? "btn-active" : ""}`} onClick={() => setShowDrills((v) => !v)}>
              الثقوب
            </button>
            <button className={`btn btn-sm ${showCutout ? "btn-active" : ""}`} onClick={() => setShowCutout((v) => !v)}>
              إطار القص
            </button>

            <span style={{ width: 1, height: 18, background: "#334155", margin: "0 4px" }} />

            <button className={`btn btn-sm ${canvasMode === "select_block" ? "btn-active" : ""}`} onClick={() => setCanvasMode("select_block")}>
              تحديد بلوك (bCNC)
            </button>
            <button className={`btn btn-sm ${canvasMode === "pick_test_hole" ? "btn-active" : ""}`} onClick={() => setCanvasMode("pick_test_hole")}>
              <Crosshair size={13} /> اختيار ثقب Stage_00
            </button>
            <button className={`btn btn-sm ${canvasMode === "add_tab" ? "btn-active" : ""}`} onClick={() => setCanvasMode("add_tab")}>
              + إضافة جسر Tab
            </button>

            {activeBlocks.length > 0 && (
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginInlineStart: "auto", fontSize: 11 }}>
                <span>محاكاة المسار:</span>
                <input
                  type="range"
                  min={0}
                  max={activeBlocks.length - 1}
                  value={scrubIndex ?? activeBlocks.length - 1}
                  onChange={(e) => setScrubIndex(Number(e.target.value))}
                  style={{ width: 110 }}
                />
                {scrubIndex !== null && (
                  <button className="btn btn-sm" onClick={() => setScrubIndex(null)}>الكل</button>
                )}
              </div>
            )}
          </div>

          {!config ? (
            <div
              className="dropzone"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const f = e.dataTransfer.files[0];
                if (f) handleFile(f);
              }}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={42} color="#38bdf8" />
              <h3 style={{ margin: 0 }}>اسحب ملف KiCad (`.kicad_pcb`) وأفلته هنا</h3>
              <p style={{ margin: 0, color: "#94a3b8", fontSize: 13 }}>
                تحويل مباشر للـ G-Code مع التوسيط بين البرغيين، حماية مسارات المحيط (+3.3V)، بلوكات bCNC، ومراحل التثقيب!
              </p>
              <button
                className="btn btn-success"
                style={{ marginTop: 8 }}
                onClick={(e) => {
                  e.stopPropagation();
                  loadDemoBoard();
                }}
              >
                <Play size={14} /> تجربة فورية بمثال جاهز (Demo Board)
              </button>
            </div>
          ) : (
            <CamCanvas
              config={config}
              plan={result?.plan ?? null}
              face1Blocks={result?.preview.face1_blocks ?? []}
              face2Blocks={result?.preview.face2_blocks ?? []}
              drillPoints={result?.preview.drill_points_face1 ?? []}
              activeFace={activeFace}
              showDrills={showDrills}
              showCutout={showCutout}
              mode={canvasMode}
              selectedBlockIds={selectedBlockIds}
              scrubIndex={scrubIndex}
              onToggleBlockSelect={(id) =>
                setSelectedBlockIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
              }
              onPickTestHole={(xy) => {
                updateConfig({ ...config, staging: { ...config.staging, test_hole_xy: xy } }, true);
                notify(`تم تعيين ثقب اختبار Stage_00 عند (${xy[0].toFixed(2)}, ${xy[1].toFixed(2)})`);
              }}
              onAddCustomTab={(newTab: CustomTab) => {
                updateConfig(
                  { ...config, cutout: { ...config.cutout, custom_tabs: [...config.cutout.custom_tabs, newTab] } },
                  true
                );
                notify(`تمت إضافة جسر تثبيت Tab على حافة ${newTab.edge}`);
              }}
            />
          )}

          {toast && (
            <div
              style={{
                position: "absolute",
                top: 56,
                right: 16,
                background: "#0284c7",
                color: "#fff",
                padding: "8px 14px",
                borderRadius: 8,
                fontSize: 12,
                fontWeight: 700,
                boxShadow: "0 6px 20px rgba(0,0,0,0.4)",
              }}
            >
              {toast}
            </div>
          )}
        </main>

        {/* Right Info & Generated Files Column */}
        <aside className="right-col">
          <div className="card">
            <div className="card-title"><span>ملخص اللوحة والإحداثيات</span></div>
            {board && result ? (
              <div dir="ltr" style={{ fontSize: 11, display: "flex", flexDirection: "column", gap: 4, fontFamily: "monospace", textAlign: "left" }}>
                <div>File: <b>{board.file_name}</b></div>
                <div>Size: {board.width_mm.toFixed(2)} x {board.height_mm.toFixed(2)} mm</div>
                <div>Flip Axis: X = {result.plan.flip_axis_x.toFixed(2)} mm</div>
                <div>Centerline: Y = {result.plan.centerline_y.toFixed(2)} mm</div>
                <div>X Bounds: [{result.plan.work_bbox[0].toFixed(2)}, {result.plan.work_bbox[2].toFixed(2)}]</div>
                <div>Y Bounds: [{result.plan.work_bbox[1].toFixed(2)}, {result.plan.work_bbox[3].toFixed(2)}]</div>
                <div>Drills: {result.preview.drill_points_face1.length} holes</div>
              </div>
            ) : (
              <div style={{ fontSize: 11, color: "#64748b" }}>لم يتم تحميل لوحة بعد.</div>
            )}
          </div>

          {result && result.preflight.issues.length > 0 && (
            <div className="card" style={{ borderColor: "#991b1b" }}>
              <div className="card-title" style={{ color: "#f87171" }}><span>تنبيهات فحص الأمان</span></div>
              {result.preflight.issues.map((iss, i) => (
                <div key={i} style={{ fontSize: 11, color: "#fca5a5", marginBottom: 4 }}>
                  • [{iss.code}] {iss.message}
                </div>
              ))}
            </div>
          )}

          <div className="card" style={{ flex: 1 }}>
            <div className="card-title"><span>الملفات الجاهزة ({result?.generated_files.length ?? 0})</span></div>
            <div dir="ltr" style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11, fontFamily: "monospace", textAlign: "left" }}>
              {(result?.generated_files ?? []).map((fname) => (
                <div
                  key={fname}
                  style={{
                    padding: "4px 6px",
                    background: "#0b1325",
                    borderRadius: 5,
                    border: "1px solid #1e293b",
                    wordBreak: "break-all",
                  }}
                >
                  {fname}
                </div>
              ))}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
