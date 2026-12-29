import React, { useEffect, useRef, useState } from "react";
import {
  Cpu,
  Sliders,
  Layers,
  Zap,
  Boxes,
  Radio,
  Upload,
  RefreshCw,
  Crosshair,
  Wrench,
  Play,
  Pause,
  Save,
  FileCode2,
  Plus,
  Trash2,
  FolderOpen,
  RotateCw,
  Move,
  Ruler,
  Undo2,
  Redo2,
  ArrowUp,
  ArrowDown,
  FlipHorizontal2,
  Eye,
  AlertOctagon,
  Box,
  Scissors,
  PenTool,
  Eraser,
  FileText,
  Globe,
} from "lucide-react";
import type {
  BlockTransform,
  CustomTab,
  GenerateResponse,
  HeightMapGrid,
  JobConfig,
  MachineProfile,
  ParsedBoard,
  PlacementAnchor,
} from "./types/studio";
import {
  detectRuntimeMode,
  downloadProjectZip,
  exportSubset,
  exportToLocalFolder,
  fetchGrblStatus,
  fetchPresets,
  generateProject,
  readGeneratedFile,
  saveCustomProfile,
  saveEditedGeneratedFile,
  setProjectHeightmap,
  uploadPcbFile,
} from "./api/client";
import { defaultPlacement } from "./engine/browserCam";
import { webSerialGrbl, type GrblStatusSnapshot } from "./engine/webSerialGrbl";
import { SAMPLE_KICAD_PCB } from "./engine/sampleBoard";
import { calcMultiPassTrenchWidth, calcVbitEffectiveWidth, estimateGcodeStats, formatDuration } from "./engine/camMath";
import { CamCanvas, type CanvasMode } from "./components/CamCanvas";
import { Pcb3DViewer } from "./components/Pcb3DViewer";
import { PreflightBanner } from "./components/PreflightBanner";
import { GrblSenderPanel } from "./components/GrblSenderPanel";
import { CopperProbePanel } from "./components/CopperProbePanel";
import { GcodeInspectorModal } from "./components/GcodeInspectorModal";

type SidebarTab = "machine" | "board" | "blocks" | "probe" | "grbl";

export default function App() {
  const [presets, setPresets] = useState<MachineProfile[]>([]);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [board, setBoard] = useState<ParsedBoard | null>(null);
  const [config, setConfig] = useState<JobConfig | null>(null);
  const [undoStack, setUndoStack] = useState<JobConfig[]>([]);
  const [redoStack, setRedoStack] = useState<JobConfig[]>([]);
  const [result, setResult] = useState<GenerateResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [runtimeMode, setRuntimeMode] = useState<"local_server" | "browser_standalone">("browser_standalone");
  const [toast, setToast] = useState<string>("");
  const [tab, setTab] = useState<SidebarTab>("machine");

  // Canvas & Visual Inspector states
  const [activeFace, setActiveFace] = useState<"face1" | "face2">("face1");
  const [showDrills, setShowDrills] = useState(true);
  const [showCutout, setShowCutout] = useState(true);
  const [showCopperView, setShowCopperView] = useState(false);
  const [showRapids, setShowRapids] = useState(false);
  const [showProblems, setShowProblems] = useState(true);
  const [canvasMode, setCanvasMode] = useState<CanvasMode>("select_block");
  const [selectedBlockIds, setSelectedBlockIds] = useState<number[]>([]);
  const [scrubIndex, setScrubIndex] = useState<number | null>(null);
  const [repairDepth, setRepairDepth] = useState<number>(-0.08);
  const [customDrillDia, setCustomDrillDia] = useState<number>(1.0);
  const [heightmap, setHeightmap] = useState<HeightMapGrid | null>(null);
  const [showHeatmap, setShowHeatmap] = useState(true);
  const [inspectFile, setInspectFile] = useState<{ name: string; content: string } | null>(null);
  const [reportHtml, setReportHtml] = useState<string | null>(null);
  const [estTimeStr, setEstTimeStr] = useState<string>("");
  const [view3D, setView3D] = useState(false);
  const [lang, setLang] = useState<"ar" | "en">("ar");
  const [drawTraceWidth, setDrawTraceWidth] = useState(1.0);
  const [drawTraceNet, setDrawTraceNet] = useState("+3.3V");
  const [scissorsGap, setScissorsGap] = useState(1.0);

  // Live GRBL 1.1 status, Copper Probe Pin & Live Milling Simulation
  const [grblStatus, setGrblStatus] = useState<GrblStatusSnapshot>({ ...webSerialGrbl.status });
  const [grblLog, setGrblLog] = useState<string[]>([]);
  const [liveProbePoint, setLiveProbePoint] = useState<[number, number] | null>(null);
  const [simPlaying, setSimPlaying] = useState(false);
  const [simToolPos, setSimToolPos] = useState<[number, number] | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const configImportRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    detectRuntimeMode().then(setRuntimeMode);
    fetchPresets().then(setPresets).catch(() => {});
    const unsub = webSerialGrbl.subscribe((snap, log) => {
      setGrblStatus(snap);
      setGrblLog(log);
    });
    const timer = setInterval(async () => {
      if (runtimeMode === "local_server" && !webSerialGrbl.status.virtualMode) {
        try {
          const res = await fetchGrblStatus();
          setGrblStatus(res.status);
          setGrblLog(res.log);
        } catch {}
      }
    }, 600);
    return () => {
      unsub();
      clearInterval(timer);
    };
  }, [runtimeMode]);

  const notify = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(""), 4200);
  };

  const runGenerate = async (pid: string, cfg: JobConfig) => {
    setLoading(true);
    try {
      const gen = await generateProject(pid, cfg);
      setResult(gen);
      setBoard(gen.board);
      setEstTimeStr("");
      try {
        const primaryNc = gen.generated_files.includes("01_Face1_Bottom_Copper_Isolation.nc")
          ? "01_Face1_Bottom_Copper_Isolation.nc"
          : gen.generated_files.find((f) => f.endsWith(".nc"));
        if (primaryNc) {
          const f1Txt = await readGeneratedFile(pid, primaryNc);
          if (f1Txt) setEstTimeStr(formatDuration(estimateGcodeStats(f1Txt).estimated_seconds));
        }
      } catch {}
    } catch (e: any) {
      notify(`خطأ في التوليد: ${e.message}`);
    } finally {
      setLoading(false);
    }
  };

  const updateConfig = (next: JobConfig, autoRegen = false, recordUndo = true) => {
    if (recordUndo && config) {
      setUndoStack((prev) => [...prev.slice(-24), config]);
      setRedoStack([]);
    }
    setConfig(next);
    if (autoRegen && projectId) {
      runGenerate(projectId, next);
    }
  };

  const handleUndo = () => {
    if (!config || undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((s) => [...s, config]);
    setConfig(prev);
    if (projectId) runGenerate(projectId, prev);
    notify("تم التراجع (Undo)");
  };

  const handleRedo = () => {
    if (!config || redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((s) => s.slice(0, -1));
    setUndoStack((s) => [...s, config]);
    setConfig(next);
    if (projectId) runGenerate(projectId, next);
    notify("تمت الإعادة (Redo)");
  };

  const handleDeleteSelectedBlocks = () => {
    if (!config || selectedBlockIds.length === 0) return;
    const transforms = { ...(config.staging.block_transforms || {}) };
    for (const id of selectedBlockIds) {
      const cur: BlockTransform = transforms[id] || { dx: 0, dy: 0, rotate_deg: 0, inverted: false, deleted: false };
      transforms[id] = { ...cur, deleted: true };
    }
    updateConfig({ ...config, staging: { ...config.staging, block_transforms: transforms } }, true);
    notify(`تم حذف ${selectedBlockIds.length} مسار/بلوك (اضغط Undo للتراجع)`);
    setSelectedBlockIds([]);
  };

  // Keyboard shortcuts: Ctrl+Z, Ctrl+Y, Delete, Escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (inspectFile) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        handleRedo();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedBlockIds.length > 0) {
          e.preventDefault();
          handleDeleteSelectedBlocks();
        }
      } else if (e.key === "Escape") {
        setSelectedBlockIds([]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const handleFile = async (file: File) => {
    setLoading(true);
    try {
      const up = await uploadPcbFile(file);
      const initCfg: JobConfig = { ...up.config, placement: up.config.placement || defaultPlacement() };
      setProjectId(up.project_id);
      setBoard(up.board);
      setConfig(initCfg);
      setUndoStack([]);
      setRedoStack([]);
      setSelectedBlockIds([]);
      setScrubIndex(null);
      setHeightmap(null);
      setInspectFile(null);
      await runGenerate(up.project_id, initCfg);
      notify(`تم تحميل وتوليد ${file.name} بنجاح!`);
    } catch (e: any) {
      notify(`خطأ تحميل الملف: ${e.message}`);
      setLoading(false);
    }
  };

  const loadDemoBoard = async () => {
    const demoFile = new File([SAMPLE_KICAD_PCB], "Demo_WalkieTalkie.kicad_pcb", { type: "text/plain" });
    await handleFile(demoFile);
  };

  const handleSetHeightmap = async (grid: HeightMapGrid | null, nextConfig?: JobConfig) => {
    setHeightmap(grid);
    const activeCfg = nextConfig ?? config;
    if (nextConfig) setConfig(nextConfig);
    if (projectId) {
      await setProjectHeightmap(projectId, grid);
      if (activeCfg) await runGenerate(projectId, activeCfg);
    }
  };

  const updatePlacement = (patch: Partial<NonNullable<JobConfig["placement"]>>, autoRegen = true, recordUndo = true) => {
    if (!config) return;
    const cur = config.placement || defaultPlacement();
    const nextPl = { ...cur, ...patch };
    updateConfig(
      {
        ...config,
        placement: nextPl,
        offsets: {
          ...config.offsets,
          auto_center_between_screws: nextPl.anchor === "center_screws",
        },
      },
      autoRegen,
      recordUndo
    );
  };

  const transformSelectedBlocks = (patchFn: (cur: BlockTransform) => BlockTransform, msg: string) => {
    if (!config || selectedBlockIds.length === 0) return;
    const transforms = { ...(config.staging.block_transforms || {}) };
    for (const id of selectedBlockIds) {
      const cur: BlockTransform = transforms[id] || { dx: 0, dy: 0, rotate_deg: 0, inverted: false, deleted: false };
      transforms[id] = patchFn(cur);
    }
    updateConfig({ ...config, staging: { ...config.staging, block_transforms: transforms } }, true);
    notify(msg);
  };

  const reorderBlock = (blockId: number, delta: -1 | 1) => {
    if (!config || !result) return;
    const ids = (config.staging.block_order?.length
      ? [...config.staging.block_order]
      : result.preview.face1_blocks.map((b) => b.id));
    const idx = ids.indexOf(blockId);
    const tgt = idx + delta;
    if (idx < 0 || tgt < 0 || tgt >= ids.length) return;
    [ids[idx], ids[tgt]] = [ids[tgt], ids[idx]];
    updateConfig({ ...config, staging: { ...config.staging, block_order: ids } }, true);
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

  const handleOpenInspector = async (fname: string) => {
    if (!projectId) return;
    try {
      const content = await readGeneratedFile(projectId, fname);
      if (fname.endsWith(".html")) {
        setReportHtml(content);
      } else {
        setInspectFile({ name: fname, content });
      }
    } catch (e: any) {
      notify(`تعذر فتح الملف: ${e.message}`);
    }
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

  const handleExportProjectJson = () => {
    if (!config) return;
    const blob = new Blob([JSON.stringify(config, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(board?.file_name || "project").replace(/\.kicad_pcb$/i, "")}.k2g.json`;
    a.click();
    URL.revokeObjectURL(url);
    notify("تم حفظ ملف إعدادات المشروع (.k2g.json)");
  };

  const activeBlocks = result ? (activeFace === "face1" ? result.preview.face1_blocks : result.preview.face2_blocks) : [];
  const activePads = result ? (activeFace === "face1" ? result.preview.pad_overlays_face1 || [] : result.preview.pad_overlays_face2 || []) : [];
  const activeTracks = result ? (activeFace === "face1" ? result.preview.copper_tracks_face1 || [] : result.preview.copper_tracks_face2 || []) : [];
  const clearanceProblems = result?.preview.clearance_problems || [];
  const pl = config?.placement || defaultPlacement();
  const drillEdits = config?.staging.drill_edits || { deleted_indices: [], added_drills: [], diameter_overrides: {} };
  const copperEdits = config?.staging.copper_edits || { added_tracks: [], deleted_track_indices: [], widened_tracks: {}, scissors_cuts: [] };
  const nccCfg = config?.milling.ncc_clearing || { enabled: false, tool_diameter_mm: 0.8, overlap_pct: 25, angle_deg: 45, clearance_margin_mm: 0.25 };
  const deletedBlockCount = Object.values(config?.staging.block_transforms || {}).filter((t) => t.deleted).length;

  // Live Milling Toolpath Simulation Animation Loop (Candle/bCNC style)
  useEffect(() => {
    if (!simPlaying) {
      setSimToolPos(null);
      return;
    }
    const enabledBlocks = activeBlocks.filter((b) => b.enabled && !b.deleted && b.points.length >= 2);
    if (enabledBlocks.length === 0) {
      setSimPlaying(false);
      return;
    }
    const pathPts: Array<{ pt: [number, number]; blkIdx: number }> = [];
    for (let bi = 0; bi < enabledBlocks.length; bi++) {
      for (const pt of enabledBlocks[bi].points) {
        pathPts.push({ pt, blkIdx: bi });
      }
    }
    let idx = 0;
    const step = Math.max(1, Math.ceil(pathPts.length / 260));
    const timer = setInterval(() => {
      if (idx >= pathPts.length) {
        setSimPlaying(false);
        setSimToolPos(null);
        setScrubIndex(null);
        return;
      }
      setSimToolPos(pathPts[idx].pt);
      setScrubIndex(pathPts[idx].blkIdx);
      idx += step;
    }, 35);
    return () => clearInterval(timer);
  }, [simPlaying, activeBlocks]);

  return (
    <div className="studio-shell" dir={lang === "ar" ? "rtl" : "ltr"}>
      <header className="topbar">
        <div className="brand">
          <Cpu size={20} />
          <span>KiCad-to-GCode Studio</span>
          <span className="badge badge-info" style={{ fontSize: 10 }}>
            {runtimeMode === "local_server" ? "v5.0 World-Class (Local Pro)" : "v5.0 World-Class (3D + Copper Edit + NCC + bCNC)"}
          </span>
          <button
            className="btn btn-sm"
            onClick={() => setLang((l) => (l === "ar" ? "en" : "ar"))}
            title="Switch Language Arabic / English"
            style={{ padding: "2px 7px", fontSize: 10 }}
          >
            <Globe size={11} /> {lang === "ar" ? "EN" : "عربي"}
          </button>
          {projectId && result?.generated_files.includes("PCB_Workshop_Report.html") && (
            <button
              className="btn btn-sm"
              onClick={() => handleOpenInspector("PCB_Workshop_Report.html")}
              title="فتح التقرير الهندسي ودليل التشغيل القابل للطباعة"
              style={{ padding: "2px 8px", fontSize: 10 }}
            >
              <FileText size={11} /> {lang === "ar" ? "تقرير هندسي" : "Report"}
            </button>
          )}
          {grblStatus.connected && (
            <span
              className={`badge ${grblStatus.probeTriggered ? "badge-ok" : "badge-info"}`}
              style={{ fontSize: 10, cursor: "pointer" }}
              onClick={() => setTab("probe")}
              title="حالة مجس كشف النحاس (Probe Pin)"
            >
              <Zap size={11} /> {grblStatus.probeTriggered ? "Pin: نحاس ✓" : grblStatus.state}
            </span>
          )}
          {config && (
            <div style={{ display: "flex", gap: 4, marginInlineStart: 6 }}>
              <button className="btn btn-sm" disabled={undoStack.length === 0} onClick={handleUndo} title="تراجع Ctrl+Z">
                <Undo2 size={13} />
              </button>
              <button className="btn btn-sm" disabled={redoStack.length === 0} onClick={handleRedo} title="إعادة Ctrl+Y">
                <Redo2 size={13} />
              </button>
            </div>
          )}
        </div>

        <PreflightBanner
          projectId={projectId}
          preflight={result?.preflight ?? null}
          loading={loading}
          isLocalServer={runtimeMode === "local_server"}
          onDownloadZip={() => { if (projectId) downloadProjectZip(projectId).catch((e) => notify(e.message)); }}
          onExportFolder={handleExportFolder}
        />
      </header>

      <div className="workspace-grid">
        <aside className="panel-col">
          <div className="tabs">
            <button className={`tab-btn ${tab === "machine" ? "active" : ""}`} onClick={() => setTab("machine")}>
              <Sliders size={15} /> الموضع والزاوية
            </button>
            <button className={`tab-btn ${tab === "board" ? "active" : ""}`} onClick={() => setTab("board")}>
              <Layers size={15} /> اللوحة والحفر
            </button>
            <button className={`tab-btn ${tab === "blocks" ? "active" : ""}`} onClick={() => setTab("blocks")}>
              <Boxes size={15} /> تعديل bCNC
            </button>
            <button className={`tab-btn ${tab === "probe" ? "active" : ""}`} onClick={() => setTab("probe")}>
              <Zap size={15} /> كشف النحاس
            </button>
            <button className={`tab-btn ${tab === "grbl" ? "active" : ""}`} onClick={() => setTab("grbl")}>
              <Radio size={15} /> التحكم bCNC
            </button>
          </div>

          <div className="panel-body">
            {!config ? (
              <div className="card" style={{ textAlign: "center", padding: 20 }}>
                <p style={{ fontSize: 12, color: "#94a3b8" }}>ارفع ملف <code>.kicad_pcb</code> أو جرّب المثال الجاهز.</p>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <button className="btn btn-primary" onClick={() => fileInputRef.current?.click()}>
                    <Upload size={14} /> اختيار ملف KiCad
                  </button>
                  <button className="btn btn-success" onClick={loadDemoBoard}>
                    <Play size={14} /> تجربة بمثال جاهز
                  </button>
                </div>
              </div>
            ) : (
              <>
                {tab === "machine" && (
                  <>
                    {/* NEW v3.0: Board Placement, Angle & Mirror (FlatCAM + bCNC) */}
                    <div className="card">
                      <div className="card-title">
                        <span>تحديد المكان وزاوية اللوحة (Placement & Angle)</span>
                        <span dir="ltr" style={{ fontFamily: "monospace" }}>{pl.rotation_deg}°</span>
                      </div>
                      <div dir="ltr" style={{ display: "flex", gap: 4, marginBottom: 6 }}>
                        {[0, 90, 180, 270].map((deg) => (
                          <button
                            key={deg}
                            className={`btn btn-sm ${pl.rotation_deg === deg ? "btn-active" : ""}`}
                            style={{ flex: 1 }}
                            onClick={() => updatePlacement({ rotation_deg: deg })}
                          >
                            {deg}°
                          </button>
                        ))}
                      </div>
                      <div className="field-row">
                        <label className="field">زاوية مخصصة (°)
                          <input
                            type="number"
                            step="1"
                            min={-360}
                            max={360}
                            value={pl.rotation_deg}
                            onChange={(e) => updatePlacement({ rotation_deg: Number(e.target.value) || 0 }, false)}
                          />
                        </label>
                        <div className="field" style={{ justifyContent: "flex-end", gap: 4 }}>
                          <label style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11 }}>
                            <input type="checkbox" checked={pl.mirror_x} onChange={(e) => updatePlacement({ mirror_x: e.target.checked })} />
                            قلب أفقي (Mirror X)
                          </label>
                          <label style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 11 }}>
                            <input type="checkbox" checked={pl.mirror_y} onChange={(e) => updatePlacement({ mirror_y: e.target.checked })} />
                            قلب عمودي (Mirror Y)
                          </label>
                        </div>
                      </div>

                      <div className="card-title" style={{ marginTop: 6 }}><span>نقطة تثبيت اللوحة على اللوح الخام (Anchor)</span></div>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 4, marginBottom: 6 }}>
                        {([
                          ["top_right", "أعلى-يمين"],
                          ["center_screws", "وسط البراغي"],
                          ["top_left", "أعلى-يسار"],
                          ["bottom_right", "أسفل-يمين"],
                          ["custom", "موضع حر"],
                          ["bottom_left", "أسفل-يسار"],
                        ] as [PlacementAnchor, string][]).map(([val, lbl]) => (
                          <button
                            key={val}
                            className={`btn btn-sm ${pl.anchor === val ? "btn-active" : ""}`}
                            onClick={() => {
                              if (val === "custom" && result) {
                                updatePlacement({ anchor: "custom", custom_x_mm: result.plan.work_bbox[0], custom_y_mm: result.plan.work_bbox[1] });
                                setCanvasMode("move_board");
                              } else {
                                updatePlacement({ anchor: val });
                              }
                            }}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                      {pl.anchor === "custom" && (
                        <div className="field-row">
                          <label className="field">موضع X الأيسر (mm)
                            <input type="number" step="1" value={pl.custom_x_mm} onChange={(e) => updatePlacement({ custom_x_mm: Number(e.target.value) }, false)} />
                          </label>
                          <label className="field">موضع Y السفلي (mm)
                            <input type="number" step="1" value={pl.custom_y_mm} onChange={(e) => updatePlacement({ custom_y_mm: Number(e.target.value) }, false)} />
                          </label>
                        </div>
                      )}
                      <button
                        className={`btn btn-sm ${canvasMode === "move_board" ? "btn-active" : ""}`}
                        style={{ width: "100%", marginTop: 4 }}
                        onClick={() => setCanvasMode(canvasMode === "move_board" ? "select_block" : "move_board")}
                      >
                        <Move size={13} /> {canvasMode === "move_board" ? "اسحب اللوحة بالماوس على الرسم الآن!" : "تحريك اللوحة بالماوس بحرية على الرسم"}
                      </button>
                    </div>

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
                        {presets.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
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
                      <div style={{ display: "flex", gap: 5, marginTop: 6 }}>
                        <button
                          className="btn btn-sm"
                          style={{ flex: 1 }}
                          onClick={() => {
                            const name = window.prompt("اسم البروفايل المخصص لماكينتك:", config.machine.name);
                            if (!name) return;
                            const nextProfile = { ...config.machine, name };
                            saveCustomProfile(nextProfile);
                            fetchPresets().then(setPresets);
                            updateConfig({ ...config, machine: nextProfile });
                            notify(`تم حفظ البروفايل "${name}" في المتصفح!`);
                          }}
                        >
                          <Save size={12} /> حفظ البروفايل
                        </button>
                        <button className="btn btn-sm" onClick={handleExportProjectJson}>.k2g.json ↓</button>
                        <button className="btn btn-sm" onClick={() => configImportRef.current?.click()} title="استيراد .k2g.json"><FolderOpen size={12} /></button>
                        <input
                          ref={configImportRef}
                          type="file"
                          accept=".json,.k2g.json"
                          hidden
                          onChange={async (e) => {
                            const f = e.target.files?.[0];
                            if (!f) return;
                            try {
                              const parsed: JobConfig = JSON.parse(await f.text());
                              updateConfig(parsed, true);
                              notify(`تم استيراد إعدادات ${f.name} بنجاح!`);
                            } catch {
                              notify("ملف .k2g.json غير صالح");
                            }
                          }}
                        />
                      </div>
                    </div>

                    <div className="card">
                      <div className="card-title">
                        <span>إزاحة دقيقة فورية (ΔX / ΔY Live Nudge)</span>
                        <span dir="ltr" style={{ fontFamily: "monospace" }}>({config.offsets.global_shift_x_mm}, {config.offsets.global_shift_y_mm})</span>
                      </div>
                      <div dir="ltr" style={{ display: "flex", gap: 4, marginBottom: 6 }}>
                        {[-3, -1, -0.5, 0.5, 1, 3].map((d) => (
                          <button key={d} className="btn btn-sm" style={{ flex: 1 }} onClick={() => nudgeOffset(d, 0)}>X{d > 0 ? `+${d}` : d}</button>
                        ))}
                      </div>
                      <div dir="ltr" style={{ display: "flex", gap: 4, marginBottom: 8 }}>
                        {[-1, -0.5, 0.5, 1].map((d) => (
                          <button key={d} className="btn btn-sm" style={{ flex: 1 }} onClick={() => nudgeOffset(0, d)}>Y{d > 0 ? `+${d}` : d}</button>
                        ))}
                      </div>
                      <div className="card-title" style={{ marginTop: 6 }}>
                        <span>إزاحة الوجه الثاني فقط (Face 2)</span>
                        <span dir="ltr" style={{ fontFamily: "monospace" }}>({config.offsets.face2_shift_x_mm}, {config.offsets.face2_shift_y_mm})</span>
                      </div>
                      <div dir="ltr" style={{ display: "flex", gap: 4 }}>
                        {[-1, -0.2, 0.2, 1].map((d) => (
                          <button key={d} className="btn btn-sm" style={{ flex: 1 }} onClick={() => nudgeOffset(d, 0, true)}>F2 X{d > 0 ? `+${d}` : d}</button>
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
                      {config.orient.enabled && config.orient.points.map((pt, idx) => (
                        <div key={idx} style={{ background: "#0b1325", padding: 6, borderRadius: 6, marginBottom: 6 }}>
                          <div style={{ fontSize: 10, color: "#7dd3fc", marginBottom: 4 }}>نقطة مرجعية #{idx + 1}</div>
                          <div className="field-row">
                            <label className="field">Expected X
                              <input type="number" step="0.1" value={pt.expected_x} onChange={(e) => { const pts = [...config.orient.points]; pts[idx] = { ...pt, expected_x: Number(e.target.value) }; updateConfig({ ...config, orient: { ...config.orient, points: pts } }); }} />
                            </label>
                            <label className="field">Expected Y
                              <input type="number" step="0.1" value={pt.expected_y} onChange={(e) => { const pts = [...config.orient.points]; pts[idx] = { ...pt, expected_y: Number(e.target.value) }; updateConfig({ ...config, orient: { ...config.orient, points: pts } }); }} />
                            </label>
                          </div>
                          <div className="field-row">
                            <label className="field">Actual X
                              <input type="number" step="0.1" value={pt.actual_x} onChange={(e) => { const pts = [...config.orient.points]; pts[idx] = { ...pt, actual_x: Number(e.target.value) }; updateConfig({ ...config, orient: { ...config.orient, points: pts } }); }} />
                            </label>
                            <label className="field">Actual Y
                              <input type="number" step="0.1" value={pt.actual_y} onChange={(e) => { const pts = [...config.orient.points]; pts[idx] = { ...pt, actual_y: Number(e.target.value) }; updateConfig({ ...config, orient: { ...config.orient, points: pts } }); }} />
                            </label>
                          </div>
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
                        <span>ترقية اللوحة وقواعد البادات (قابلة للتعديل)</span>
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

                      <div style={{ marginTop: 8, borderTop: "1px solid #1e293b", paddingTop: 8 }}>
                        <div className="card-title">
                          <span>قواعد تكبير البادات</span>
                          <button className="btn btn-sm" onClick={() => updateConfig({ ...config, upgrade: { ...config.upgrade, pad_rules: [...config.upgrade.pad_rules, { name: "Custom Rule", match_pattern: "U\\d+", pad_w_mm: 2.0, pad_h_mm: 2.0, drill_mm: 1.0 }] } })}>
                            <Plus size={11} /> قاعدة
                          </button>
                        </div>
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                          {config.upgrade.pad_rules.map((rule, rIdx) => (
                            <div key={rIdx} style={{ background: "#0b1325", padding: 6, borderRadius: 6, border: "1px solid #1e293b" }}>
                              <div style={{ display: "flex", gap: 4, marginBottom: 4 }}>
                                <input type="text" value={rule.name} onChange={(e) => { const rules = [...config.upgrade.pad_rules]; rules[rIdx] = { ...rule, name: e.target.value }; updateConfig({ ...config, upgrade: { ...config.upgrade, pad_rules: rules } }); }} />
                                <button className="btn btn-sm" onClick={() => updateConfig({ ...config, upgrade: { ...config.upgrade, pad_rules: config.upgrade.pad_rules.filter((_, i) => i !== rIdx) } })}><Trash2 size={11} /></button>
                              </div>
                              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 4 }}>
                                <label className="field">W<input type="number" step="0.1" value={rule.pad_w_mm} onChange={(e) => { const rules = [...config.upgrade.pad_rules]; rules[rIdx] = { ...rule, pad_w_mm: Number(e.target.value) }; updateConfig({ ...config, upgrade: { ...config.upgrade, pad_rules: rules } }); }} /></label>
                                <label className="field">H<input type="number" step="0.1" value={rule.pad_h_mm} onChange={(e) => { const rules = [...config.upgrade.pad_rules]; rules[rIdx] = { ...rule, pad_h_mm: Number(e.target.value) }; updateConfig({ ...config, upgrade: { ...config.upgrade, pad_rules: rules } }); }} /></label>
                                <label className="field">Drill<input type="number" step="0.05" value={rule.drill_mm} onChange={(e) => { const rules = [...config.upgrade.pad_rules]; rules[rIdx] = { ...rule, drill_mm: Number(e.target.value) }; updateConfig({ ...config, upgrade: { ...config.upgrade, pad_rules: rules } }); }} /></label>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div className="card">
                      <div className="card-title"><span>تعديل وحذف الثقوب يدوياً (Drill Editor)</span></div>
                      <div className="field-row">
                        <label className="field">قطر الثقب المضاف (mm)
                          <input type="number" step="0.1" value={customDrillDia} onChange={(e) => setCustomDrillDia(Number(e.target.value) || 1.0)} />
                        </label>
                        <div className="field" style={{ justifyContent: "flex-end" }}>
                          <button className={`btn btn-sm ${canvasMode === "edit_drills" ? "btn-active" : ""}`} onClick={() => setCanvasMode(canvasMode === "edit_drills" ? "select_block" : "edit_drills")}>
                            {canvasMode === "edit_drills" ? "نشط: انقر لحذف / Ctrl+Click لإضافة" : "تفعيل تعديل الثقوب على الرسم"}
                          </button>
                        </div>
                      </div>
                      {(drillEdits.deleted_indices.length > 0 || drillEdits.added_drills.length > 0) && (
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11, color: "#fbbf24" }}>
                          <span>محذوف: {drillEdits.deleted_indices.length} | مضاف: {drillEdits.added_drills.length}</span>
                          <button className="btn btn-sm" onClick={() => updateConfig({ ...config, staging: { ...config.staging, drill_edits: { deleted_indices: [], added_drills: [], diameter_overrides: {} } } }, true)}>
                            استعادة الثقوب
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="card">
                      <div className="card-title"><span>حاسبة ريشة V-Bit والعزل متعدد التمريرات</span></div>
                      <div className="field-row">
                        <label className="field">زاوية V-Bit (°)
                          <input type="number" step="5" value={config.milling.vbit_angle_deg ?? 30} onChange={(e) => updateConfig({ ...config, milling: { ...config.milling, vbit_angle_deg: Number(e.target.value) } })} />
                        </label>
                        <label className="field">رأس الريشة Tip (mm)
                          <input type="number" step="0.05" value={config.milling.vbit_tip_mm ?? 0.1} onChange={(e) => updateConfig({ ...config, milling: { ...config.milling, vbit_tip_mm: Number(e.target.value) } })} />
                        </label>
                      </div>
                      <div className="field-row">
                        <label className="field">عدد التمريرات (Passes)
                          <input type="number" min={1} max={5} value={config.milling.passes ?? 1} onChange={(e) => updateConfig({ ...config, milling: { ...config.milling, passes: Math.max(1, Math.min(5, Number(e.target.value))) } })} />
                        </label>
                        <label className="field">تداخل Overlap %
                          <input type="number" min={0} max={70} step={5} value={config.milling.overlap_pct ?? 20} onChange={(e) => updateConfig({ ...config, milling: { ...config.milling, overlap_pct: Number(e.target.value) } })} />
                        </label>
                      </div>
                      <div dir="ltr" style={{ fontSize: 11, fontFamily: "monospace", background: "#0b1325", padding: "6px 8px", borderRadius: 6, color: "#7dd3fc", marginBottom: 8 }}>
                        {(() => {
                          const wEff = calcVbitEffectiveWidth(config.milling.vbit_tip_mm ?? 0.1, config.milling.vbit_angle_deg ?? 30, config.milling.z_work_mm);
                          const trench = calcMultiPassTrenchWidth(Math.max(wEff, config.milling.mill_diameter_mm), config.milling.passes ?? 1, config.milling.overlap_pct ?? 20);
                          return `V-Bit W_eff = ${wEff.toFixed(3)}mm | Total Trench = ${trench.toFixed(3)}mm`;
                        })()}
                      </div>
                      <div className="field-row">
                        <label className="field">عمق الحفر Z (mm)
                          <input type="number" step="0.01" value={config.milling.z_work_mm} onChange={(e) => updateConfig({ ...config, milling: { ...config.milling, z_work_mm: Number(e.target.value) } })} />
                        </label>
                        <label className="field">نسخة DeepCut (mm)
                          <input type="number" step="0.01" value={config.milling.deepcut_z_mm} onChange={(e) => updateConfig({ ...config, milling: { ...config.milling, deepcut_z_mm: Number(e.target.value) } })} />
                        </label>
                      </div>
                      <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                        <input type="checkbox" checked={config.milling.optimize_tsp} onChange={(e) => updateConfig({ ...config, milling: { ...config.milling, optimize_tsp: e.target.checked } })} />
                        تحسين ترتيب المسارات تلقائياً (bCNC TSP)
                      </label>
                    </div>

                    {/* NEW v5.0: FlatCAM NCC / CopperCAM Rub-Out Clearing */}
                    <div className="card">
                      <div className="card-title">
                        <span>تنظيف النحاس الزائد (NCC Rub-Out Hatch)</span>
                        <input
                          type="checkbox"
                          checked={nccCfg.enabled}
                          onChange={(e) =>
                            updateConfig(
                              { ...config, milling: { ...config.milling, ncc_clearing: { ...nccCfg, enabled: e.target.checked } } },
                              true
                            )
                          }
                        />
                      </div>
                      <div className="field-row">
                        <label className="field">قطر ريشة التنظيف (mm)
                          <input
                            type="number"
                            step="0.1"
                            min={0.2}
                            max={3.0}
                            value={nccCfg.tool_diameter_mm}
                            onChange={(e) =>
                              updateConfig({ ...config, milling: { ...config.milling, ncc_clearing: { ...nccCfg, tool_diameter_mm: Number(e.target.value) || 0.8 } } })
                            }
                          />
                        </label>
                        <label className="field">زاوية التهشير (°)
                          <select
                            value={nccCfg.angle_deg}
                            onChange={(e) =>
                              updateConfig({ ...config, milling: { ...config.milling, ncc_clearing: { ...nccCfg, angle_deg: Number(e.target.value) } } }, nccCfg.enabled)
                            }
                          >
                            <option value={0}>0° أفقي</option>
                            <option value={45}>45° قطري</option>
                            <option value={90}>90° عمودي</option>
                          </select>
                        </label>
                      </div>
                      <div className="field-row">
                        <label className="field">تداخل التنظيف %
                          <input
                            type="number"
                            step="5"
                            min={0}
                            max={70}
                            value={nccCfg.overlap_pct}
                            onChange={(e) =>
                              updateConfig({ ...config, milling: { ...config.milling, ncc_clearing: { ...nccCfg, overlap_pct: Number(e.target.value) || 25 } } })
                            }
                          />
                        </label>
                        <label className="field">هامش أمان المسارات (mm)
                          <input
                            type="number"
                            step="0.05"
                            min={0.1}
                            max={2.0}
                            value={nccCfg.clearance_margin_mm}
                            onChange={(e) =>
                              updateConfig({ ...config, milling: { ...config.milling, ncc_clearing: { ...nccCfg, clearance_margin_mm: Number(e.target.value) || 0.25 } } })
                            }
                          />
                        </label>
                      </div>
                      {nccCfg.enabled && (
                        <div style={{ fontSize: 11, color: "#e879f9" }}>
                          ✓ تم توليد {(result?.preview.ncc_blocks_face1 ?? []).length} خط تنظيف في ملف <code>05_Copper_Clearing_NCC_RubOut.nc</code>
                        </div>
                      )}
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
                    {/* NEW v5.0: Direct Copper Trace & Scissors Cut Editor */}
                    <div className="card">
                      <div className="card-title">
                        <span>تعديل النحاس وقص المسارات مباشرة (Copper Editor)</span>
                      </div>
                      <div className="field-row">
                        <label className="field">عرض المسار الجديد (mm)
                          <input type="number" step="0.1" min={0.3} max={5} value={drawTraceWidth} onChange={(e) => setDrawTraceWidth(Number(e.target.value) || 1.0)} />
                        </label>
                        <label className="field">اسم الشبكة (Net)
                          <input type="text" dir="ltr" value={drawTraceNet} onChange={(e) => setDrawTraceNet(e.target.value)} />
                        </label>
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5, marginBottom: 6 }}>
                        <button
                          className={`btn btn-sm ${canvasMode === "draw_trace" ? "btn-active" : ""}`}
                          onClick={() => { setView3D(false); setCanvasMode(canvasMode === "draw_trace" ? "select_block" : "draw_trace"); }}
                        >
                          <PenTool size={12} /> رسم مسار نحاس
                        </button>
                        <button
                          className={`btn btn-sm ${canvasMode === "edit_copper" ? "btn-active" : ""}`}
                          onClick={() => { setView3D(false); setCanvasMode(canvasMode === "edit_copper" ? "select_block" : "edit_copper"); }}
                        >
                          <Eraser size={12} /> حذف/تعريض نحاس
                        </button>
                        <button
                          className={`btn btn-sm ${canvasMode === "scissors_cut" ? "btn-danger" : ""}`}
                          onClick={() => { setView3D(false); setCanvasMode(canvasMode === "scissors_cut" ? "select_block" : "scissors_cut"); }}
                        >
                          <Scissors size={12} /> مقص قص المسار
                        </button>
                        <label className="field" style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                          <span style={{ whiteSpace: "nowrap" }}>فتحة القص:</span>
                          <input type="number" step="0.2" min={0.2} max={5} value={scissorsGap} onChange={(e) => setScissorsGap(Number(e.target.value) || 1.0)} />
                        </label>
                      </div>
                      {(copperEdits.added_tracks.length > 0 || copperEdits.deleted_track_indices.length > 0 || copperEdits.scissors_cuts.length > 0 || Object.keys(copperEdits.widened_tracks).length > 0) && (
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 10.5, color: "#fbbf24" }}>
                          <span>مضاف: {copperEdits.added_tracks.length} | محذوف: {copperEdits.deleted_track_indices.length} | قص: {copperEdits.scissors_cuts.length}</span>
                          <button
                            className="btn btn-sm"
                            onClick={() =>
                              updateConfig(
                                { ...config, staging: { ...config.staging, copper_edits: { added_tracks: [], deleted_track_indices: [], widened_tracks: {}, scissors_cuts: [] } } },
                                true
                              )
                            }
                          >
                            استعادة النحاس
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="card">
                      <div className="card-title">
                        <span>أدوات تعديل وحذف البلوكات (bCNC Editor)</span>
                        <span className="badge badge-info">{selectedBlockIds.length} محدد</span>
                      </div>
                      <p style={{ fontSize: 11, color: "#94a3b8", margin: "0 0 6px" }}>
                        اسحب مربعاً على الرسم لتحديد عدة مسارات، أو اضغط Delete لحذفها مباشرة!
                      </p>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5, marginBottom: 6 }}>
                        <button className="btn btn-danger btn-sm" disabled={selectedBlockIds.length === 0} onClick={handleDeleteSelectedBlocks}>
                          <Trash2 size={12} /> حذف المحدد
                        </button>
                        <button
                          className="btn btn-sm"
                          disabled={deletedBlockCount === 0}
                          onClick={() => {
                            const tfs = { ...(config.staging.block_transforms || {}) };
                            for (const k of Object.keys(tfs)) tfs[Number(k)] = { ...tfs[Number(k)], deleted: false };
                            updateConfig({ ...config, staging: { ...config.staging, block_transforms: tfs } }, true);
                            notify("تمت استعادة جميع المسارات المحذوفة");
                          }}
                        >
                          استعادة ({deletedBlockCount})
                        </button>
                        <button
                          className="btn btn-sm"
                          disabled={selectedBlockIds.length === 0}
                          onClick={() => transformSelectedBlocks((c) => ({ ...c, inverted: !c.inverted }), "تم عكس اتجاه الحفر (CW ↔ CCW)")}
                        >
                          <FlipHorizontal2 size={12} /> عكس الاتجاه
                        </button>
                        <button
                          className="btn btn-sm"
                          disabled={selectedBlockIds.length === 0}
                          onClick={() => transformSelectedBlocks((c) => ({ ...c, rotate_deg: (c.rotate_deg + 15) % 360 }), "تم تدوير البلوك +15°")}
                        >
                          <RotateCw size={12} /> تدوير +15°
                        </button>
                      </div>
                      <div dir="ltr" style={{ display: "flex", gap: 4, marginBottom: 8 }}>
                        <button className="btn btn-sm" style={{ flex: 1 }} disabled={selectedBlockIds.length === 0} onClick={() => transformSelectedBlocks((c) => ({ ...c, dx: Number((c.dx - 0.5).toFixed(2)) }), "تحريك البلوك X-0.5")}>X-0.5</button>
                        <button className="btn btn-sm" style={{ flex: 1 }} disabled={selectedBlockIds.length === 0} onClick={() => transformSelectedBlocks((c) => ({ ...c, dx: Number((c.dx + 0.5).toFixed(2)) }), "تحريك البلوك X+0.5")}>X+0.5</button>
                        <button className="btn btn-sm" style={{ flex: 1 }} disabled={selectedBlockIds.length === 0} onClick={() => transformSelectedBlocks((c) => ({ ...c, dy: Number((c.dy - 0.5).toFixed(2)) }), "تحريك البلوك Y-0.5")}>Y-0.5</button>
                        <button className="btn btn-sm" style={{ flex: 1 }} disabled={selectedBlockIds.length === 0} onClick={() => transformSelectedBlocks((c) => ({ ...c, dy: Number((c.dy + 0.5).toFixed(2)) }), "تحريك البلوك Y+0.5")}>Y+0.5</button>
                      </div>
                      <div className="field-row">
                        <label className="field">عمق الإصلاح (mm)
                          <input type="number" step="0.01" value={repairDepth} onChange={(e) => setRepairDepth(Number(e.target.value))} />
                        </label>
                        <div className="field" style={{ justifyContent: "flex-end" }}>
                          <button className="btn btn-warn btn-sm" disabled={selectedBlockIds.length === 0} onClick={() => handleExportRepair("selected")}>
                            <Wrench size={12} /> إصلاح ({selectedBlockIds.length})
                          </button>
                        </div>
                      </div>
                      <button className="btn btn-primary btn-sm" style={{ width: "100%", marginTop: 4 }} disabled={selectedBlockIds.length === 0} onClick={() => handleExportRepair("resume")}>
                        <Play size={12} /> توليد ملف استئناف من البلوك #{selectedBlockIds[0] ?? 0}
                      </button>
                    </div>

                    <div className="card" style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 160 }}>
                      <div className="card-title">
                        <span>البلوكات ({activeBlocks.filter((b) => !b.deleted).length})</span>
                        {selectedBlockIds.length > 0 && <button className="btn btn-sm" onClick={() => setSelectedBlockIds([])}>إلغاء</button>}
                      </div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 4, overflowY: "auto", maxHeight: 240 }}>
                        {activeBlocks.filter((b) => !b.deleted).map((b) => {
                          const disabled = config.staging.disabled_block_ids.includes(b.id);
                          const selected = selectedBlockIds.includes(b.id);
                          return (
                            <div
                              key={b.id}
                              className={`block-item ${selected ? "selected" : ""}`}
                              onClick={() => setSelectedBlockIds((prev) => (prev.includes(b.id) ? prev.filter((id) => id !== b.id) : [...prev, b.id]))}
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
                                <span dir="ltr">{b.name}{b.inverted ? " ↺" : ""}</span>
                              </label>
                              <div style={{ display: "flex", gap: 2 }} onClick={(e) => e.stopPropagation()}>
                                <button className="btn btn-sm" style={{ padding: "1px 4px" }} onClick={() => reorderBlock(b.id, -1)}><ArrowUp size={10} /></button>
                                <button className="btn btn-sm" style={{ padding: "1px 4px" }} onClick={() => reorderBlock(b.id, 1)}><ArrowDown size={10} /></button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </>
                )}

                {tab === "probe" && (
                  <CopperProbePanel
                    projectId={projectId}
                    config={config}
                    plan={result?.plan ?? null}
                    grblStatus={grblStatus}
                    heightmap={heightmap}
                    onChangeConfig={(next, autoRegen) => updateConfig(next, autoRegen)}
                    onSetHeightmap={handleSetHeightmap}
                    onLiveProbePoint={setLiveProbePoint}
                    onNotify={notify}
                  />
                )}

                {tab === "grbl" && (
                  <GrblSenderPanel
                    projectId={projectId}
                    config={config}
                    plan={result?.plan ?? null}
                    grblStatus={grblStatus}
                    grblLog={grblLog}
                    generatedFiles={result?.generated_files ?? []}
                    onChangeConfig={(next, autoRegen) => updateConfig(next, autoRegen)}
                    onNotify={notify}
                  />
                )}

                {tab !== "grbl" && tab !== "probe" && (
                  <button className="btn btn-primary" style={{ width: "100%", padding: 10 }} disabled={loading || !projectId} onClick={() => projectId && runGenerate(projectId, config)}>
                    <RefreshCw size={15} />
                    {loading ? "جاري التوليد..." : "تحديث وتوليد G-Code الآن"}
                  </button>
                )}
              </>
            )}
          </div>
        </aside>

        {/* Center Interactive v5.0 World-Class 2D/3D Canvas */}
        <main className="canvas-stage">
          {/* Guided 5-Step Easy Workflow Bar (OpenBuilds CONTROL / gSender UX) */}
          <div style={{ display: "flex", gap: 6, padding: "5px 12px", background: "#091020", borderBottom: "1px solid #1e293b", fontSize: 11, alignItems: "center", overflowX: "auto" }}>
            <span style={{ color: "#64748b", fontWeight: 700, whiteSpace: "nowrap" }}>{lang === "ar" ? "خطوات العمل السهلة:" : "Quick Workflow:"}</span>
            <button className={`btn btn-sm ${!config ? "btn-primary" : ""}`} style={{ padding: "2px 8px", fontSize: 10.5 }} onClick={() => fileInputRef.current?.click()}>
              1. {lang === "ar" ? "فتح الملف" : "Open File"}
            </button>
            <span style={{ color: "#334155" }}>→</span>
            <button className={`btn btn-sm ${config && tab === "machine" ? "btn-active" : ""}`} style={{ padding: "2px 8px", fontSize: 10.5 }} onClick={() => setTab("machine")}>
              2. {lang === "ar" ? "الموضع والزاوية" : "Place & Rotate"}
            </button>
            <span style={{ color: "#334155" }}>→</span>
            <button className={`btn btn-sm ${config && tab === "blocks" ? "btn-active" : ""}`} style={{ padding: "2px 8px", fontSize: 10.5 }} onClick={() => setTab("blocks")}>
              3. {lang === "ar" ? "تعديل النحاس والقص" : "Edit Copper & Cut"}
            </button>
            <span style={{ color: "#334155" }}>→</span>
            <button className={`btn btn-sm ${config && tab === "probe" ? "btn-active" : ""}`} style={{ padding: "2px 8px", fontSize: 10.5 }} onClick={() => setTab("probe")}>
              4. {lang === "ar" ? "كشف النحاس Pin" : "Copper Probe Pin"}
            </button>
            <span style={{ color: "#334155" }}>→</span>
            <button className={`btn btn-sm ${config && tab === "grbl" ? "btn-active" : ""}`} style={{ padding: "2px 8px", fontSize: 10.5 }} onClick={() => setTab("grbl")}>
              5. {lang === "ar" ? "تشغيل bCNC" : "Run GRBL"}
            </button>
          </div>

          <div className="canvas-toolbar">
            <button className="btn btn-primary btn-sm" onClick={() => fileInputRef.current?.click()}>
              <Upload size={13} /> {lang === "ar" ? "فتح (.kicad_pcb / .nc)" : "Open (.kicad_pcb / .nc)"}
            </button>
            <input ref={fileInputRef} type="file" accept=".kicad_pcb,.nc,.gcode,.tap,.ngc" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); }} />

            <button className={`btn btn-sm ${view3D ? "btn-active" : ""}`} onClick={() => setView3D((v) => !v)}>
              <Box size={12} /> {view3D ? "عودة 2D" : "عرض 3D"}
            </button>
            <button className={`btn btn-sm ${activeFace === "face1" ? "btn-active" : ""}`} onClick={() => { setActiveFace("face1"); setScrubIndex(null); }}>Face 1</button>
            <button className={`btn btn-sm ${activeFace === "face2" ? "btn-active" : ""}`} onClick={() => { setActiveFace("face2"); setScrubIndex(null); }}>Face 2</button>
            <button className={`btn btn-sm ${showCopperView ? "btn-active" : ""}`} onClick={() => setShowCopperView((v) => !v)}><Eye size={12} /> نحاس واقعي</button>
            <button className={`btn btn-sm ${showRapids ? "btn-active" : ""}`} onClick={() => setShowRapids((v) => !v)}>مسار G0</button>
            <button className={`btn btn-sm ${showDrills ? "btn-active" : ""}`} onClick={() => setShowDrills((v) => !v)}>ثقوب</button>
            <button className={`btn btn-sm ${showCutout ? "btn-active" : ""}`} onClick={() => setShowCutout((v) => !v)}>قص</button>
            {clearanceProblems.length > 0 && (
              <button className={`btn btn-sm ${showProblems ? "btn-danger" : ""}`} onClick={() => setShowProblems((v) => !v)}>
                <AlertOctagon size={12} /> فحص تماس ({clearanceProblems.length})
              </button>
            )}
            {heightmap && (
              <button className={`btn btn-sm ${showHeatmap ? "btn-active" : ""}`} onClick={() => setShowHeatmap((v) => !v)}>خريطة Z</button>
            )}

            <span style={{ width: 1, height: 18, background: "#334155", margin: "0 2px" }} />

            <button className={`btn btn-sm ${!view3D && canvasMode === "select_block" ? "btn-active" : ""}`} onClick={() => { setView3D(false); setCanvasMode("select_block"); }}>مربع تحديد</button>
            <button className={`btn btn-sm ${!view3D && canvasMode === "move_board" ? "btn-active" : ""}`} onClick={() => { setView3D(false); setCanvasMode("move_board"); }}><Move size={12} /> تحريك اللوحة</button>
            <button className={`btn btn-sm ${!view3D && canvasMode === "draw_trace" ? "btn-active" : ""}`} onClick={() => { setView3D(false); setCanvasMode("draw_trace"); }}><PenTool size={12} /> رسم نحاس</button>
            <button className={`btn btn-sm ${!view3D && canvasMode === "edit_copper" ? "btn-active" : ""}`} onClick={() => { setView3D(false); setCanvasMode("edit_copper"); }}><Eraser size={12} /> حذف نحاس</button>
            <button className={`btn btn-sm ${!view3D && canvasMode === "scissors_cut" ? "btn-danger" : ""}`} onClick={() => { setView3D(false); setCanvasMode("scissors_cut"); }}><Scissors size={12} /> مقص</button>
            <button className={`btn btn-sm ${!view3D && canvasMode === "ruler" ? "btn-active" : ""}`} onClick={() => { setView3D(false); setCanvasMode("ruler"); }}><Ruler size={12} /> مسطرة</button>
            <button className={`btn btn-sm ${!view3D && canvasMode === "edit_drills" ? "btn-active" : ""}`} onClick={() => { setView3D(false); setCanvasMode("edit_drills"); }}>تعديل ثقب</button>
            <button className={`btn btn-sm ${!view3D && canvasMode === "pick_test_hole" ? "btn-active" : ""}`} onClick={() => { setView3D(false); setCanvasMode("pick_test_hole"); }}><Crosshair size={12} /> Stage_00</button>
            <button className={`btn btn-sm ${!view3D && canvasMode === "add_tab" ? "btn-active" : ""}`} onClick={() => { setView3D(false); setCanvasMode("add_tab"); }}>± جسر Tab</button>

            {activeBlocks.length > 0 && (
              <div style={{ display: "flex", alignItems: "center", gap: 5, marginInlineStart: "auto", fontSize: 11 }}>
                <button
                  className={`btn btn-sm ${simPlaying ? "btn-warn" : "btn-success"}`}
                  onClick={() => setSimPlaying((v) => !v)}
                  title="تشغيل محاكاة الحفر الحية على الكانفاس"
                >
                  {simPlaying ? <Pause size={12} /> : <Play size={12} />} {simPlaying ? "إيقاف" : "محاكاة الحفر"}
                </button>
                <input type="range" min={0} max={activeBlocks.length - 1} value={scrubIndex ?? activeBlocks.length - 1} onChange={(e) => { setSimPlaying(false); setScrubIndex(Number(e.target.value)); }} style={{ width: 90 }} />
                {scrubIndex !== null && <button className="btn btn-sm" onClick={() => { setSimPlaying(false); setScrubIndex(null); }}>الكل</button>}
              </div>
            )}
          </div>

          {!config ? (
            <div
              className="dropzone"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) handleFile(f); }}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={42} color="#38bdf8" />
              <h3 style={{ margin: 0 }}>اسحب ملف KiCad (`.kicad_pcb`) أو G-Code (`.nc / .gcode`) وأفلته هنا</h3>
              <p style={{ margin: 0, color: "#94a3b8", fontSize: 13 }}>
                البرنامج المتكامل البديل لـ Candle + bCNC + FlatCAM: تحويل، تحريك وتدوير، تعديل وحذف، كشف النحاس بالـ Pin، مسح السطح، وتحكم مباشر!
              </p>
              <button className="btn btn-success" style={{ marginTop: 8 }} onClick={(e) => { e.stopPropagation(); loadDemoBoard(); }}>
                <Play size={14} /> تجربة فورية بمثال جاهز (Demo Board)
              </button>
            </div>
          ) : view3D ? (
            <Pcb3DViewer
              plan={result?.plan ?? null}
              blocks={activeBlocks}
              nccBlocks={activeFace === "face1" ? result?.preview.ncc_blocks_face1 ?? [] : []}
              tracks={activeTracks}
              pads={activePads}
              drills={result?.preview.drill_points_face1 ?? []}
              showRapids={showRapids}
            />
          ) : (
            <CamCanvas
              config={config}
              plan={result?.plan ?? null}
              face1Blocks={result?.preview.face1_blocks ?? []}
              face2Blocks={result?.preview.face2_blocks ?? []}
              nccBlocks={result?.preview.ncc_blocks_face1 ?? []}
              drillPoints={result?.preview.drill_points_face1 ?? []}
              padOverlays={activePads}
              copperTracks={activeTracks}
              clearanceProblems={clearanceProblems}
              heightmap={heightmap}
              showHeatmap={showHeatmap}
              showCopperView={showCopperView}
              showRapids={showRapids}
              showProblems={showProblems}
              activeFace={activeFace}
              showDrills={showDrills}
              showCutout={showCutout}
              mode={canvasMode}
              selectedBlockIds={selectedBlockIds}
              scrubIndex={scrubIndex}
              spindlePos={grblStatus.connected ? grblStatus.wpos : null}
              liveProbePoint={liveProbePoint}
              simToolPos={simToolPos}
              drawTraceWidthMm={drawTraceWidth}
              onSelectBlocks={setSelectedBlockIds}
              onToggleBlockSelect={(id) => setSelectedBlockIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))}
              onMoveBoardCustomXY={(nx, ny) => updatePlacement({ anchor: "custom", custom_x_mm: nx, custom_y_mm: ny }, true, false)}
              onAddCustomTrack={(x1, y1, x2, y2) => {
                const cur = config.staging.copper_edits || { added_tracks: [], deleted_track_indices: [], widened_tracks: {}, scissors_cuts: [] };
                const added = [...cur.added_tracks, { id: `tr_${Date.now()}`, face: activeFace, x1, y1, x2, y2, width_mm: drawTraceWidth, net: drawTraceNet }];
                updateConfig({ ...config, staging: { ...config.staging, copper_edits: { ...cur, added_tracks: added } } }, true);
                notify(`تم رسم مسار نحاس جديد (${drawTraceWidth}mm / ${drawTraceNet}) وتحديث العزل تلقائياً!`);
              }}
              onToggleDeleteTrack={(tIdx) => {
                const cur = config.staging.copper_edits || { added_tracks: [], deleted_track_indices: [], widened_tracks: {}, scissors_cuts: [] };
                const exists = cur.deleted_track_indices.includes(tIdx);
                const nextDel = exists ? cur.deleted_track_indices.filter((x) => x !== tIdx) : [...cur.deleted_track_indices, tIdx];
                updateConfig({ ...config, staging: { ...config.staging, copper_edits: { ...cur, deleted_track_indices: nextDel } } }, true);
                notify(exists ? `تمت استعادة المسار النحاسي #${tIdx}` : `تم حذف المسار النحاسي #${tIdx} وإعادة حساب العزل!`);
              }}
              onWidenTrack={(tIdx) => {
                const cur = config.staging.copper_edits || { added_tracks: [], deleted_track_indices: [], widened_tracks: {}, scissors_cuts: [] };
                const nextExtra = Number(((cur.widened_tracks[tIdx] ?? 0) + 0.3).toFixed(2));
                updateConfig({ ...config, staging: { ...config.staging, copper_edits: { ...cur, widened_tracks: { ...cur.widened_tracks, [tIdx]: nextExtra } } } }, true);
                notify(`تم تعريض المسار النحاسي #${tIdx} بمقدار +${nextExtra}mm!`);
              }}
              onScissorsCut={(x1, y1, x2, y2) => {
                const cur = config.staging.copper_edits || { added_tracks: [], deleted_track_indices: [], widened_tracks: {}, scissors_cuts: [] };
                const cuts = [...cur.scissors_cuts, { id: `cut_${Date.now()}`, face: activeFace, x1, y1, x2, y2, gap_mm: scissorsGap }];
                updateConfig({ ...config, staging: { ...config.staging, copper_edits: { ...cur, scissors_cuts: cuts } } }, true);
                notify(`تم قص وفصل المسار بالمقص (فتحة ${scissorsGap}mm)!`);
              }}
              onToggleDeleteDrill={(padIdx) => {
                const cur = config.staging.drill_edits || { deleted_indices: [], added_drills: [], diameter_overrides: {} };
                const exists = cur.deleted_indices.includes(padIdx);
                const nextDel = exists ? cur.deleted_indices.filter((x) => x !== padIdx) : [...cur.deleted_indices, padIdx];
                updateConfig({ ...config, staging: { ...config.staging, drill_edits: { ...cur, deleted_indices: nextDel } } }, true);
                notify(exists ? `تمت استعادة الثقب #${padIdx}` : `تم حذف الثقب #${padIdx} من ملفات التثقيب`);
              }}
              onAddCustomDrill={(x, y) => {
                const cur = config.staging.drill_edits || { deleted_indices: [], added_drills: [], diameter_overrides: {} };
                const added = [...cur.added_drills, { id: `cd_${Date.now()}`, x, y, drill_mm: customDrillDia }];
                updateConfig({ ...config, staging: { ...config.staging, drill_edits: { ...cur, added_drills: added } } }, true);
                notify(`تمت إضافة ثقب مخصص ${customDrillDia}mm عند (${x}, ${y})`);
              }}
              onPickTestHole={(xy) => {
                updateConfig({ ...config, staging: { ...config.staging, test_hole_xy: xy } }, true);
                notify(`تم تعيين ثقب اختبار Stage_00 عند (${xy[0].toFixed(2)}, ${xy[1].toFixed(2)})`);
              }}
              onAddCustomTab={(newTab: CustomTab) => {
                updateConfig({ ...config, cutout: { ...config.cutout, custom_tabs: [...config.cutout.custom_tabs, newTab] } }, true);
                notify(`تمت إضافة جسر تثبيت Tab على حافة ${newTab.edge}`);
              }}
              onDeleteCustomTab={(tabIdx) => {
                updateConfig({ ...config, cutout: { ...config.cutout, custom_tabs: config.cutout.custom_tabs.filter((_, i) => i !== tabIdx) } }, true);
                notify("تم حذف جسر التثبيت Tab");
              }}
            />
          )}

          {toast && (
            <div style={{ position: "absolute", bottom: 48, right: 16, background: "#0284c7", color: "#fff", padding: "8px 14px", borderRadius: 8, fontSize: 12, fontWeight: 700, boxShadow: "0 6px 20px rgba(0,0,0,0.4)", zIndex: 20 }}>
              {toast}
            </div>
          )}
        </main>

        {/* Right Info, Problem Finder & Clickable Files */}
        <aside className="right-col">
          <div className="card">
            <div className="card-title"><span>ملخص اللوحة والإحداثيات</span></div>
            {board && result ? (
              <div dir="ltr" style={{ fontSize: 11, display: "flex", flexDirection: "column", gap: 4, fontFamily: "monospace", textAlign: "left" }}>
                <div>File: <b>{board.file_name}</b></div>
                <div>Size: {board.width_mm.toFixed(2)} x {board.height_mm.toFixed(2)} mm | Rot: {pl.rotation_deg}°</div>
                <div>Flip Axis: X = {result.plan.flip_axis_x.toFixed(2)} mm</div>
                <div>X Bounds: [{result.plan.work_bbox[0].toFixed(2)}, {result.plan.work_bbox[2].toFixed(2)}]</div>
                <div>Y Bounds: [{result.plan.work_bbox[1].toFixed(2)}, {result.plan.work_bbox[3].toFixed(2)}]</div>
                <div>Drills: {result.preview.drill_points_face1.length} holes</div>
                {estTimeStr && <div style={{ color: "#38bdf8" }}>Est. Face 1 Time: <b>{estTimeStr}</b></div>}
              </div>
            ) : (
              <div style={{ fontSize: 11, color: "#64748b" }}>لم يتم تحميل لوحة بعد.</div>
            )}
          </div>

          {result && result.preflight.issues.length > 0 && (
            <div className="card" style={{ borderColor: "#991b1b" }}>
              <div className="card-title" style={{ color: "#f87171" }}><span>فاحص الأمان والتماس ({result.preflight.issues.length})</span></div>
              {result.preflight.issues.map((iss, i) => (
                <div key={i} dir="ltr" style={{ fontSize: 11, color: iss.severity === "error" ? "#fca5a5" : "#fde047", marginBottom: 4, textAlign: "left" }}>
                  • [{iss.code}] {iss.message}
                </div>
              ))}
            </div>
          )}

          <div className="card" style={{ flex: 1 }}>
            <div className="card-title">
              <span>الملفات الجاهزة ({result?.generated_files.length ?? 0})</span>
              <span style={{ fontSize: 10, color: "#94a3b8" }}>انقر للتعديل</span>
            </div>
            <div dir="ltr" style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11, fontFamily: "monospace", textAlign: "left" }}>
              {(result?.generated_files ?? []).map((fname) => (
                <button
                  key={fname}
                  onClick={() => handleOpenInspector(fname)}
                  style={{
                    padding: "5px 6px",
                    background: "#0b1325",
                    color: "#e2e8f0",
                    borderRadius: 5,
                    border: "1px solid #1e293b",
                    wordBreak: "break-all",
                    textAlign: "left",
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    gap: 5,
                  }}
                >
                  <FileCode2 size={12} color="#38bdf8" style={{ flexShrink: 0 }} />
                  <span>{fname}</span>
                </button>
              ))}
            </div>
          </div>
        </aside>
      </div>

      {inspectFile && (
        <GcodeInspectorModal
          fileName={inspectFile.name}
          initialContent={inspectFile.content}
          onClose={() => setInspectFile(null)}
          onSaveEdited={(fname, updated) => {
            if (projectId) saveEditedGeneratedFile(projectId, fname, updated);
            notify(`تم حفظ التعديلات على ${fname} داخل حزمة ZIP!`);
          }}
        />
      )}

      {reportHtml && (
        <div
          style={{ position: "fixed", inset: 0, background: "rgba(2,6,23,0.85)", zIndex: 110, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}
          onClick={() => setReportHtml(null)}
        >
          <div
            className="card"
            style={{ width: "min(1040px, 95vw)", height: "min(820px, 92vh)", display: "flex", flexDirection: "column", gap: 8, background: "#0f172a" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <b style={{ color: "#38bdf8" }}>التقرير الهندسي ودليل التشغيل القابل للطباعة (PCB_Workshop_Report.html)</b>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  className="btn btn-success btn-sm"
                  onClick={() => {
                    const blob = new Blob([reportHtml], { type: "text/html" });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = "PCB_Workshop_Report.html";
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                >
                  تنزيل HTML / PDF
                </button>
                <button className="btn btn-sm" onClick={() => setReportHtml(null)}>إغلاق</button>
              </div>
            </div>
            <iframe
              title="PCB Workshop Report"
              srcDoc={reportHtml}
              style={{ flex: 1, border: "1px solid #334155", borderRadius: 8, background: "#fff" }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
