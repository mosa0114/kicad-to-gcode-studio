import React, { useEffect, useRef, useState } from "react";
import {
  Cpu,
  Sliders,
  Layers,
  Zap,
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
  Box,
  Scissors,
  PenTool,
  Eraser,
  FileText,
  Globe,
  Download,
  ChevronDown,
  ChevronLeft,
  X,
  PanelRightClose,
  PanelRightOpen,
  FolderArchive,
  MousePointer2,
  CircleDot,
  Smartphone,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Copy,
  ClipboardPaste,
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
import { CamCanvas, type CanvasMode, type EraseStrokeHits, type PasteGhostPayload } from "./components/CamCanvas";
import { Pcb3DViewer } from "./components/Pcb3DViewer";
import { GrblSenderPanel } from "./components/GrblSenderPanel";
import { CopperProbePanel } from "./components/CopperProbePanel";
import { GcodeInspectorModal } from "./components/GcodeInspectorModal";

type WorkspaceStage = "design" | "probe" | "run";
type AccordionKey = "placement" | "milling" | "blocks" | "machine";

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

  // Clean Studio Navigation State
  const [stage, setStage] = useState<WorkspaceStage>("design");
  const [openAcc, setOpenAcc] = useState<Record<AccordionKey, boolean>>({
    placement: true,
    milling: false,
    blocks: false,
    machine: false,
  });
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [filesDrawerOpen, setFilesDrawerOpen] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [preflightOpen, setPreflightOpen] = useState(false);

  // Canvas & Visual Inspector states
  const [view3D, setView3D] = useState(false);
  const [lang, setLang] = useState<"ar" | "en">("ar");
  const [activeFace, setActiveFace] = useState<"face1" | "face2">("face1");
  const [showDrills, setShowDrills] = useState(true);
  const [showCutout, setShowCutout] = useState(true);
  const [showCopperView, setShowCopperView] = useState(true); // Copper visible by default for richer visual clarity!
  const [showRapids, setShowRapids] = useState(false);
  const [showProblems, setShowProblems] = useState(true);
  const [canvasMode, setCanvasMode] = useState<CanvasMode>("select_block");
  const [selectedBlockIds, setSelectedBlockIds] = useState<number[]>([]);
  const [scrubIndex, setScrubIndex] = useState<number | null>(null);
  const [repairDepth, setRepairDepth] = useState<number>(-0.08);
  const [customDrillDia, setCustomDrillDia] = useState<number>(1.0);
  const [drawTraceWidth, setDrawTraceWidth] = useState<number>(1.0);
  const [drawTraceNet, setDrawTraceNet] = useState<string>("+3.3V");
  const [addPadDia, setAddPadDia] = useState<number>(2.2);
  const [addPadDrill, setAddPadDrill] = useState<number>(1.0);
  const [addPadShape, setAddPadShape] = useState<"circle" | "rect" | "oval">("circle");
  const [wipeToolDia, setWipeToolDia] = useState<number>(0.8);
  const [wipeClearAll, setWipeClearAll] = useState<boolean>(true);
  const [eraserRadiusMm, setEraserRadiusMm] = useState<number>(3.5);
  const [snap45Deg, setSnap45Deg] = useState<boolean>(true);
  const [scissorsGap, setScissorsGap] = useState<number>(1.0);
  const [clipboardBlocks, setClipboardBlocks] = useState<Array<{ name: string; points: [number, number][] }>>([]);
  const [boardCopied, setBoardCopied] = useState<boolean>(false);
  const [pasteGhost, setPasteGhost] = useState<PasteGhostPayload | null>(null);
  const [heightmap, setHeightmap] = useState<HeightMapGrid | null>(null);
  const [showHeatmap, setShowHeatmap] = useState(true);
  const [inspectFile, setInspectFile] = useState<{ name: string; content: string } | null>(null);
  const [reportHtml, setReportHtml] = useState<string | null>(null);
  const [estTimeStr, setEstTimeStr] = useState<string>("");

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
    setTimeout(() => setToast(""), 3800);
  };

  const toggleAcc = (key: AccordionKey) => {
    setOpenAcc((prev) => ({ ...prev, [key]: !prev[key] }));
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
    notify("تم التراجع عن آخر تعديل");
  };

  const handleRedo = () => {
    if (!config || redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((s) => s.slice(0, -1));
    setUndoStack((s) => [...s, config]);
    setConfig(next);
    if (projectId) runGenerate(projectId, next);
    notify("تمت إعادة التعديل");
  };

  const handleDeleteSelectedBlocks = () => {
    if (!config || selectedBlockIds.length === 0) return;
    const transforms = { ...(config.staging.block_transforms || {}) };
    for (const id of selectedBlockIds) {
      const cur: BlockTransform = transforms[id] || { dx: 0, dy: 0, rotate_deg: 0, inverted: false, deleted: false };
      transforms[id] = { ...cur, deleted: true };
    }
    const count = selectedBlockIds.length;
    setSelectedBlockIds([]);
    updateConfig({ ...config, staging: { ...config.staging, block_transforms: transforms } }, true);
    notify(`تم حذف ${count} مسار (Ctrl+Z للتراجع)`);
  };

  const startGhostPasteBlocks = (picked: Array<{ name: string; points: [number, number][] }>) => {
    if (picked.length === 0) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const b of picked) {
      for (const [px, py] of b.points) {
        if (px < minX) minX = px;
        if (py < minY) minY = py;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
      }
    }
    setPasteGhost({
      kind: "blocks",
      blocks: picked,
      centerX: (minX + maxX) / 2,
      centerY: (minY + maxY) / 2,
      rotationDeg: 0,
    });
    setView3D(false);
    setCanvasMode("paste_ghost");
    notify(`حرّك الماوس للمكان المطلوب وانقر للصق ${picked.length} مسار (اضغط R للتدوير، Esc للإلغاء)`);
  };

  const startGhostPasteBoard = () => {
    if (!result) return;
    const [wx0, wy0, wx1, wy1] = result.plan.work_bbox;
    setPasteGhost({
      kind: "board",
      width: wx1 - wx0,
      height: wy1 - wy0,
      rotationDeg: 0,
    });
    setView3D(false);
    setCanvasMode("paste_ghost");
    notify("حرّك الماوس لمكان لصق اللوحة (أخضر=آمن، أحمر=قريب من البرغي) وانقر للوضع — R للتدوير");
  };

  const handleCopySelection = () => {
    if (!config || !result) return;
    if (selectedBlockIds.length > 0) {
      const blocks = activeFace === "face1" ? result.preview.face1_blocks : result.preview.face2_blocks;
      const picked = blocks
        .filter((b) => selectedBlockIds.includes(b.id) && !b.deleted && b.points.length >= 2)
        .map((b) => ({ name: b.name, points: b.points.map(([x, y]) => [x, y] as [number, number]) }));
      setClipboardBlocks(picked);
      setBoardCopied(false);
      notify(`تم نسخ ${picked.length} مسار — اضغط لصق (Ctrl+V) لوضعه بالماوس في أي مكان`);
    } else {
      setClipboardBlocks([]);
      setBoardCopied(true);
      notify("تم نسخ اللوحة كاملة — اضغط لصق (Ctrl+V) لوضع النسخة بالماوس");
    }
  };

  const handlePasteSelection = () => {
    if (!config || !result) return;
    if (clipboardBlocks.length > 0) {
      startGhostPasteBlocks(clipboardBlocks);
    } else {
      startGhostPasteBoard();
    }
  };

  const handleCommitPasteAt = (cx: number, cy: number) => {
    if (!config || !result || !pasteGhost) return;
    const cur = config.staging.copper_edits || { added_tracks: [], deleted_track_indices: [], widened_tracks: {}, scissors_cuts: [] };
    if (pasteGhost.kind === "board") {
      const [wx0, wy0, wx1, wy1] = result.plan.work_bbox;
      const boardCx = (wx0 + wx1) / 2, boardCy = (wy0 + wy1) / 2;
      const offX = Number((cx - boardCx).toFixed(2));
      const offY = Number((cy - boardCy).toFixed(2));
      const nextClones = [
        ...(cur.board_clones || []),
        { id: `bc_${Date.now()}`, offset_x_mm: offX, offset_y_mm: offY, rotation_deg: pasteGhost.rotationDeg },
      ];
      updateConfig(
        { ...config, staging: { ...config.staging, copper_edits: { ...cur, board_clones: nextClones } } },
        true
      );
      setPasteGhost(null);
      setCanvasMode("move_board");
      notify(`تم لصق نسخة اللوحة #${nextClones.length} بدقة في المكان المحدد`);
    } else {
      const existing = cur.cloned_blocks || [];
      const baseId = 20000 + existing.length * 100 + (Date.now() % 1000);
      const rad = ((pasteGhost.rotationDeg || 0) * Math.PI) / 180;
      const cosR = Math.cos(rad), sinR = Math.sin(rad);
      const pasted = pasteGhost.blocks.map((cb, idx) => ({
        id: baseId + idx,
        face: activeFace,
        name: `${cb.name}_Copy`,
        points: cb.points.map(([px, py]) => {
          const rx = px - pasteGhost.centerX, ry = py - pasteGhost.centerY;
          return [
            Number((cx + rx * cosR - ry * sinR).toFixed(4)),
            Number((cy + rx * sinR + ry * cosR).toFixed(4)),
          ] as [number, number];
        }),
      }));
      updateConfig(
        { ...config, staging: { ...config.staging, copper_edits: { ...cur, cloned_blocks: [...existing, ...pasted] } } },
        true
      );
      setSelectedBlockIds(pasted.map((p) => p.id));
      setPasteGhost(null);
      setCanvasMode("select_block");
      notify(`تم لصق ${pasted.length} مسار في المكان المحدد — يمكنك سحبها بالماوس مباشرة`);
    }
  };

  const handleCloneWholeBoard = () => {
    startGhostPasteBoard();
  };

  const handleEraseStroke = (hits: EraseStrokeHits) => {
    if (!config) return;
    const cur = config.staging.copper_edits || { added_tracks: [], deleted_track_indices: [], widened_tracks: {}, scissors_cuts: [] };
    const nextDeletedTracks = Array.from(new Set([...cur.deleted_track_indices, ...hits.origTrackIndices]));
    const delCustomTracks = new Set(hits.customTrackIds);
    const delCustomPads = new Set(hits.customPadIds);
    const delCustomZones = new Set(hits.customZoneIds);
    const delWipes = new Set(hits.wipeAreaIds);
    const delCloned = new Set(hits.clonedBlockIds);

    const nextTransforms = { ...(config.staging.block_transforms || {}) };
    for (const cid of hits.contourBlockIds) {
      const prev = nextTransforms[cid] || { dx: 0, dy: 0, rotate_deg: 0, inverted: false, deleted: false };
      nextTransforms[cid] = { ...prev, deleted: true };
    }

    const totalErased =
      hits.origTrackIndices.length +
      hits.customTrackIds.length +
      hits.customPadIds.length +
      hits.customZoneIds.length +
      hits.wipeAreaIds.length +
      hits.clonedBlockIds.length +
      hits.contourBlockIds.length;

    updateConfig(
      {
        ...config,
        staging: {
          ...config.staging,
          block_transforms: nextTransforms,
          copper_edits: {
            ...cur,
            deleted_track_indices: nextDeletedTracks,
            added_tracks: cur.added_tracks.filter((t) => !delCustomTracks.has(t.id)),
            added_pads: (cur.added_pads || []).filter((p) => !delCustomPads.has(p.id)),
            added_zones: (cur.added_zones || []).filter((z) => !delCustomZones.has(z.id)),
            wipe_areas: (cur.wipe_areas || []).filter((w) => !delWipes.has(w.id)),
            cloned_blocks: (cur.cloned_blocks || []).filter((c) => !delCloned.has(c.id)),
          },
        },
      },
      true
    );
    notify(`تم مسح ${totalErased} عنصر بالممحاة (Ctrl+Z للتراجع)`);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
        e.preventDefault();
        handleCopySelection();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") {
        e.preventDefault();
        handlePasteSelection();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        startGhostPasteBoard();
      } else if (e.key.toLowerCase() === "r" && canvasMode === "paste_ghost" && pasteGhost) {
        e.preventDefault();
        setPasteGhost({ ...pasteGhost, rotationDeg: (pasteGhost.rotationDeg + 90) % 360 });
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "y" || (e.shiftKey && e.key.toLowerCase() === "z"))) {
        e.preventDefault();
        handleRedo();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedBlockIds.length > 0) {
          e.preventDefault();
          handleDeleteSelectedBlocks();
        }
      } else if (e.key === "Escape") {
        setPasteGhost(null);
        if (canvasMode === "paste_ghost") setCanvasMode("select_block");
        setSelectedBlockIds([]);
        setLayersOpen(false);
        setPreflightOpen(false);
        setFilesDrawerOpen(false);
        setReportHtml(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const handleFile = async (file: File) => {
    setLoading(true);
    try {
      const res = await uploadPcbFile(file);
      setProjectId(res.project_id);
      setBoard(res.board);
      setConfig(res.config);
      setUndoStack([]);
      setRedoStack([]);
      setSelectedBlockIds([]);
      setScrubIndex(null);
      setHeightmap(null);
      setInspectFile(null);
      setReportHtml(null);
      setSimPlaying(false);
      setClipboardBlocks([]);
      setBoardCopied(false);
      setPasteGhost(null);
      setCanvasMode("select_block");
      await runGenerate(res.project_id, res.config);
      notify(`تم فتح ${file.name}`);
    } catch (e: any) {
      notify(`تعذر فتح الملف: ${e.message}`);
      setLoading(false);
    }
  };

  const loadDemoBoard = () => {
    const demoFile = new File([SAMPLE_KICAD_PCB], "Demo_WalkieTalkie_CNC.kicad_pcb", { type: "text/plain" });
    handleFile(demoFile);
  };

  const handleSetHeightmap = async (grid: HeightMapGrid | null, nextCfg?: JobConfig) => {
    setHeightmap(grid);
    if (!projectId) return;
    await setProjectHeightmap(projectId, grid);
    const effective = nextCfg ?? config;
    if (nextCfg) setConfig(nextCfg);
    if (effective) await runGenerate(projectId, effective);
  };

  const updatePlacement = (patch: Partial<NonNullable<JobConfig["placement"]>>, autoRegen = true, recordUndo = true) => {
    if (!config) return;
    const cur = config.placement || defaultPlacement();
    updateConfig({ ...config, placement: { ...cur, ...patch } }, autoRegen, recordUndo);
  };

  const nudgeOffset = (dx: number, dy: number, face2Only = false) => {
    if (!config) return;
    const next: JobConfig = {
      ...config,
      offsets: {
        ...config.offsets,
        global_shift_x_mm: face2Only ? config.offsets.global_shift_x_mm : Number((config.offsets.global_shift_x_mm + dx).toFixed(3)),
        global_shift_y_mm: face2Only ? config.offsets.global_shift_y_mm : Number((config.offsets.global_shift_y_mm + dy).toFixed(3)),
        face2_shift_x_mm: face2Only ? Number((config.offsets.face2_shift_x_mm + dx).toFixed(3)) : config.offsets.face2_shift_x_mm,
        face2_shift_y_mm: face2Only ? Number((config.offsets.face2_shift_y_mm + dy).toFixed(3)) : config.offsets.face2_shift_y_mm,
      },
    };
    updateConfig(next, true);
  };

  const transformSelectedBlocks = (updater: (cur: BlockTransform) => BlockTransform, label: string) => {
    if (!config || selectedBlockIds.length === 0) return;
    const transforms = { ...(config.staging.block_transforms || {}) };
    for (const id of selectedBlockIds) {
      const cur: BlockTransform = transforms[id] || { dx: 0, dy: 0, rotate_deg: 0, inverted: false, deleted: false };
      transforms[id] = updater(cur);
    }
    updateConfig({ ...config, staging: { ...config.staging, block_transforms: transforms } }, true);
    notify(label);
  };

  const reorderBlock = (blockId: number, dir: -1 | 1) => {
    if (!config || !result) return;
    const list = (result.preview.face1_blocks || []).map((b) => b.id);
    const idx = list.indexOf(blockId);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= list.length) return;
    [list[idx], list[target]] = [list[target], list[idx]];
    updateConfig({ ...config, staging: { ...config.staging, block_order: list } }, true);
  };

  const handleOpenInspector = async (fname: string) => {
    if (!projectId) return;
    try {
      const content = await readGeneratedFile(projectId, fname);
      if (fname.endsWith(".html")) setReportHtml(content);
      else setInspectFile({ name: fname, content });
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
    notify(`تم تنزيل ${res.file_name}`);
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
    notify("تم حفظ إعدادات المشروع (.k2g.json)");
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

  // Live Milling Simulation Loop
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
      for (const pt of enabledBlocks[bi].points) pathPts.push({ pt, blkIdx: bi });
    }
    let idx = 0;
    const step = Math.max(1, Math.ceil(pathPts.length / 240));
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

  const ar = lang === "ar";
  const hasCopperEdits =
    copperEdits.added_tracks.length > 0 ||
    (copperEdits.added_pads?.length ?? 0) > 0 ||
    (copperEdits.added_zones?.length ?? 0) > 0 ||
    (copperEdits.wipe_areas?.length ?? 0) > 0 ||
    (copperEdits.cloned_blocks?.length ?? 0) > 0 ||
    (copperEdits.board_clones?.length ?? 0) > 0 ||
    copperEdits.deleted_track_indices.length > 0 ||
    copperEdits.scissors_cuts.length > 0 ||
    Object.keys(copperEdits.widened_tracks).length > 0;

  return (
    <div className="studio-shell" dir={ar ? "rtl" : "ltr"}>
      {/* Minimal Precision Top Bar (52px) */}
      <header className="topbar">
        <div className="brand">
          <button
            className="btn btn-ghost btn-sm"
            style={{ padding: 5 }}
            onClick={() => setSidebarOpen((v) => !v)}
            title={ar ? "إظهار/إخفاء اللوحة الجانبية" : "Toggle Inspector"}
          >
            {sidebarOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
          </button>
          <div className="brand-mark">
            <Cpu size={15} />
          </div>
          <span>K2G Studio</span>

          <button
            className="btn btn-sm"
            onClick={() => fileInputRef.current?.click()}
            title={ar ? "فتح ملف KiCad أو G-Code" : "Open .kicad_pcb or .nc"}
          >
            <Upload size={13} />
            <bdi dir="ltr" style={{ maxWidth: 165, overflow: "hidden", textOverflow: "ellipsis" }}>
              {board ? board.file_name : ar ? "فتح ملف" : "Open File"}
            </bdi>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".kicad_pcb,.nc,.gcode,.tap,.ngc"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFile(f);
            }}
          />

          {config && (
            <div style={{ display: "flex", gap: 2 }}>
              <button className="btn btn-ghost btn-sm" style={{ padding: 5 }} disabled={undoStack.length === 0} onClick={handleUndo} title="تراجع Ctrl+Z">
                <Undo2 size={14} />
              </button>
              <button className="btn btn-ghost btn-sm" style={{ padding: 5 }} disabled={redoStack.length === 0} onClick={handleRedo} title="إعادة Ctrl+Y">
                <Redo2 size={14} />
              </button>
            </div>
          )}
        </div>

        {/* Center 3-Stage Studio Switcher */}
        <nav className="mode-switcher" aria-label="Workspace Mode">
          <button className={`mode-pill ${stage === "design" ? "active" : ""}`} onClick={() => { setStage("design"); setSidebarOpen(true); }}>
            <Sliders size={14} /> {ar ? "التصميم والتعديل" : "Design & Edit"}
          </button>
          <button className={`mode-pill ${stage === "probe" ? "active" : ""}`} onClick={() => { setStage("probe"); setSidebarOpen(true); }}>
            <Zap size={14} /> {ar ? "كشف النحاس" : "Copper Probe"}
            {grblStatus.probeTriggered && <span className="status-dot" style={{ background: "var(--ok)" }} />}
          </button>
          <button className={`mode-pill ${stage === "run" ? "active" : ""}`} onClick={() => { setStage("run"); setSidebarOpen(true); }}>
            <Radio size={14} /> {ar ? "التحكم والتشغيل" : "CNC Control"}
            {grblStatus.connected && <span className="status-dot" style={{ background: grblStatus.streaming ? "var(--accent)" : "var(--ok)" }} />}
          </button>
        </nav>

        {/* Right Quiet Actions */}
        <div className="topbar-actions">
          {/* Quiet Pre-Flight Status Popover Trigger */}
          {result && (
            <div style={{ position: "relative" }}>
              <button
                className={`badge ${result.preflight.ok ? "badge-ok" : "badge-err"}`}
                style={{ cursor: "pointer" }}
                onClick={() => setPreflightOpen((v) => !v)}
              >
                {result.preflight.ok ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
                <span>{result.preflight.ok ? (ar ? "آمن للـ CNC" : "CNC Ready") : `${result.preflight.issues.length} ${ar ? "تنبيه" : "Alerts"}`}</span>
              </button>
              {preflightOpen && (
                <div className="popover-menu" style={{ insetInlineStart: "auto", insetInlineEnd: 0, width: 300 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "4px 6px", fontWeight: 600, fontSize: 12.5 }}>
                    <span>{ar ? "تقرير الأمان السريع" : "Pre-Flight Summary"}</span>
                    <button className="btn btn-ghost btn-sm" style={{ padding: 2 }} onClick={() => setPreflightOpen(false)}><X size={13} /></button>
                  </div>
                  <div dir="ltr" style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, padding: "4px 8px", color: "var(--text-secondary)", display: "flex", flexDirection: "column", gap: 3 }}>
                    <div>Screw Clearance: <b>{result.plan.min_screw_clearance_mm.toFixed(1)} mm</b></div>
                    <div>Flip Axis: <b>X = {result.plan.flip_axis_x.toFixed(2)} mm</b></div>
                    <div>X Bounds: [{result.plan.work_bbox[0].toFixed(1)}, {result.plan.work_bbox[2].toFixed(1)}]</div>
                    <div>Y Bounds: [{result.plan.work_bbox[1].toFixed(1)}, {result.plan.work_bbox[3].toFixed(1)}]</div>
                    {result.preflight.perimeter_nets_verified.length > 0 && (
                      <div style={{ color: "var(--ok)" }}>Perimeter: ✓ {result.preflight.perimeter_nets_verified.join(", ")}</div>
                    )}
                  </div>
                  {result.preflight.issues.length > 0 && (
                    <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                      {result.preflight.issues.map((iss, i) => (
                        <div key={i} dir="ltr" style={{ fontSize: 11, padding: "4px 6px", borderRadius: 6, background: iss.severity === "error" ? "var(--err-bg)" : "var(--warn-bg)", color: iss.severity === "error" ? "var(--err)" : "var(--warn)" }}>
                          [{iss.code}] {iss.message}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {projectId && (
            <>
              <button
                className={`btn btn-sm ${filesDrawerOpen ? "btn-active" : ""}`}
                onClick={() => setFilesDrawerOpen((v) => !v)}
              >
                <FolderArchive size={13} />
                {ar ? `الملفات (${result?.generated_files.length ?? 0})` : `Files (${result?.generated_files.length ?? 0})`}
              </button>

              <button
                className="btn btn-cta btn-sm"
                disabled={loading}
                onClick={() => downloadProjectZip(projectId).catch((e) => notify(e.message))}
              >
                <Download size={13} /> {ar ? "تصدير ZIP" : "Export ZIP"}
              </button>
            </>
          )}

          <a
            className="btn btn-ghost btn-sm"
            href={runtimeMode === "local_server" ? "/pendant" : "./pendant.html"}
            target="_blank"
            rel="noreferrer"
            title={ar ? "ريموت الموبايل" : "Mobile Pendant"}
            style={{ padding: 6 }}
          >
            <Smartphone size={14} />
          </a>

          <button
            className="btn btn-ghost btn-sm"
            onClick={() => setLang((l) => (l === "ar" ? "en" : "ar"))}
            title="Switch Arabic / English"
            style={{ padding: "4px 7px", fontSize: 11.5 }}
          >
            <Globe size={13} /> {ar ? "EN" : "عربي"}
          </button>
        </div>
      </header>

      {/* Main Spatial Studio: Collapsible Sidebar + Full-Bleed Canvas */}
      <div className={`workspace-spatial ${!sidebarOpen || !config ? "sidebar-collapsed" : ""}`}>
        {/* Clean Contextual Inspector Sidebar */}
        <aside className="panel-col">
          <div className="panel-body">
            {!config ? (
              <div className="card" style={{ textAlign: "center", padding: 20 }}>
                <p style={{ fontSize: 13, color: "var(--text-secondary)", margin: "0 0 12px" }}>
                  {ar ? "ابدأ بفتح ملف KiCad أو ملف G-Code جاهز" : "Open a KiCad PCB or G-Code file to start"}
                </p>
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <button className="btn btn-primary" onClick={() => fileInputRef.current?.click()}>
                    <Upload size={14} /> {ar ? "اختيار ملف من الجهاز" : "Choose File"}
                  </button>
                  <button className="btn" onClick={loadDemoBoard}>
                    <Sparkles size={14} /> {ar ? "تجربة بلوحة جاهزة" : "Load Demo Board"}
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Stage 1: Design & Edit (Clean Accordion Inspector) */}
                {stage === "design" && (
                  <>
                    {/* Compact Board Metrics Strip */}
                    {board && result && (
                      <div className="metrics-strip">
                        <div className="metric-cell">
                          <span className="metric-label">{ar ? "الأبعاد (mm)" : "Size (mm)"}</span>
                          <span className="metric-value">{board.width_mm.toFixed(1)}×{board.height_mm.toFixed(1)}</span>
                        </div>
                        <div className="metric-cell">
                          <span className="metric-label">{ar ? "الثقوب" : "Drills"}</span>
                          <span className="metric-value">{result.preview.drill_points_face1.length}</span>
                        </div>
                        <div className="metric-cell">
                          <span className="metric-label">{ar ? "الوقت المقدر" : "Est. Time"}</span>
                          <span className="metric-value" style={{ color: "var(--accent)" }}>{estTimeStr || "—"}</span>
                        </div>
                      </div>
                    )}

                    {/* Accordion 1: Placement & Angle */}
                    <div className="accordion">
                      <button className="accordion-header" onClick={() => toggleAcc("placement")}>
                        <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <Move size={14} color="var(--accent)" />
                          {ar ? "الموضع والزاوية" : "Placement & Angle"}
                        </span>
                        <span style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--text-muted)", fontSize: 11.5 }}>
                          <bdi dir="ltr">{pl.rotation_deg}°</bdi>
                          {openAcc.placement ? <ChevronDown size={14} /> : <ChevronLeft size={14} />}
                        </span>
                      </button>
                      {openAcc.placement && (
                        <div className="accordion-body">
                          <div dir="ltr" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 4 }}>
                            {[0, 90, 180, 270].map((deg) => (
                              <button
                                key={deg}
                                className={`btn btn-sm ${pl.rotation_deg === deg ? "btn-active" : ""}`}
                                onClick={() => updatePlacement({ rotation_deg: deg })}
                              >
                                {deg}°
                              </button>
                            ))}
                          </div>

                          <div className="field-row">
                            <label className="field">{ar ? "زاوية مخصصة" : "Custom Angle"}
                              <input
                                type="number"
                                step="1"
                                min={-360}
                                max={360}
                                value={pl.rotation_deg}
                                onChange={(e) => updatePlacement({ rotation_deg: Number(e.target.value) || 0 }, false)}
                              />
                            </label>
                            <div className="field" style={{ justifyContent: "flex-end", gap: 5 }}>
                              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                                <input type="checkbox" checked={pl.mirror_x} onChange={(e) => updatePlacement({ mirror_x: e.target.checked })} />
                                {ar ? "قلب أفقي X" : "Mirror X"}
                              </label>
                              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                                <input type="checkbox" checked={pl.mirror_y} onChange={(e) => updatePlacement({ mirror_y: e.target.checked })} />
                                {ar ? "قلب عمودي Y" : "Mirror Y"}
                              </label>
                            </div>
                          </div>

                          <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>{ar ? "نقطة التثبيت على اللوح" : "Board Anchor"}</div>
                          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 4 }}>
                            {([
                              ["top_right", ar ? "أعلى-يمين" : "Top-R"],
                              ["center_screws", ar ? "وسط البراغي" : "Center"],
                              ["top_left", ar ? "أعلى-يسار" : "Top-L"],
                              ["bottom_right", ar ? "أسفل-يمين" : "Bot-R"],
                              ["custom", ar ? "حر بالماوس" : "Free Drag"],
                              ["bottom_left", ar ? "أسفل-يسار" : "Bot-L"],
                            ] as [PlacementAnchor, string][]).map(([val, lbl]) => (
                              <button
                                key={val}
                                className={`btn btn-sm ${pl.anchor === val ? "btn-active" : ""}`}
                                onClick={() => {
                                  if (val === "custom" && result) {
                                    updatePlacement({ anchor: "custom", custom_x_mm: result.plan.work_bbox[0], custom_y_mm: result.plan.work_bbox[1] });
                                    setView3D(false);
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

                          <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 8 }}>
                            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "var(--text-muted)", marginBottom: 5 }}>
                              <span>{ar ? "إزاحة دقيقة (mm)" : "Fine Nudge (mm)"}</span>
                              <bdi dir="ltr" style={{ fontFamily: "var(--font-mono)" }}>({config.offsets.global_shift_x_mm}, {config.offsets.global_shift_y_mm})</bdi>
                            </div>
                            <div dir="ltr" style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: 3, marginBottom: 4 }}>
                              {[-3, -1, -0.5, 0.5, 1, 3].map((d) => (
                                <button key={d} className="btn btn-sm" style={{ padding: "4px 2px", fontSize: 11 }} onClick={() => nudgeOffset(d, 0)}>
                                  X{d > 0 ? `+${d}` : d}
                                </button>
                              ))}
                            </div>
                            <div dir="ltr" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 3 }}>
                              {[-1, -0.5, 0.5, 1].map((d) => (
                                <button key={d} className="btn btn-sm" style={{ padding: "4px 2px", fontSize: 11 }} onClick={() => nudgeOffset(0, d)}>
                                  Y{d > 0 ? `+${d}` : d}
                                </button>
                              ))}
                            </div>
                          </div>

                          {/* Copy & Paste Board Clones (Free Placement!) */}
                          <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                              <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                                {ar ? `نسخ ولصق اللوحة (${(copperEdits.board_clones || []).length})` : `Board Clones (${(copperEdits.board_clones || []).length})`}
                              </span>
                              <button className="btn btn-sm" onClick={handleCloneWholeBoard}>
                                <Copy size={12} /> {ar ? "نسخ ولصق (+1)" : "Duplicate (+1)"}
                              </button>
                            </div>
                            {(copperEdits.board_clones || []).map((bc, bIdx) => (
                              <div key={bc.id} style={{ background: "var(--bg-input)", padding: 6, borderRadius: 7, marginBottom: 5, display: "grid", gridTemplateColumns: "1fr 1fr 64px auto", gap: 4, alignItems: "center" }}>
                                <label className="field" style={{ fontSize: 10 }}>ΔX
                                  <input type="number" step="1" value={bc.offset_x_mm} onChange={(e) => {
                                    const next = [...(copperEdits.board_clones || [])];
                                    next[bIdx] = { ...bc, offset_x_mm: Number(e.target.value) };
                                    updateConfig({ ...config, staging: { ...config.staging, copper_edits: { ...copperEdits, board_clones: next } } }, true);
                                  }} />
                                </label>
                                <label className="field" style={{ fontSize: 10 }}>ΔY
                                  <input type="number" step="1" value={bc.offset_y_mm} onChange={(e) => {
                                    const next = [...(copperEdits.board_clones || [])];
                                    next[bIdx] = { ...bc, offset_y_mm: Number(e.target.value) };
                                    updateConfig({ ...config, staging: { ...config.staging, copper_edits: { ...copperEdits, board_clones: next } } }, true);
                                  }} />
                                </label>
                                <label className="field" style={{ fontSize: 10 }}>Rot°
                                  <input type="number" step="90" value={bc.rotation_deg} onChange={(e) => {
                                    const next = [...(copperEdits.board_clones || [])];
                                    next[bIdx] = { ...bc, rotation_deg: Number(e.target.value) };
                                    updateConfig({ ...config, staging: { ...config.staging, copper_edits: { ...copperEdits, board_clones: next } } }, true);
                                  }} />
                                </label>
                                <button className="btn btn-ghost btn-sm" style={{ padding: 4 }} onClick={() => {
                                  const next = (copperEdits.board_clones || []).filter((_, i) => i !== bIdx);
                                  updateConfig({ ...config, staging: { ...config.staging, copper_edits: { ...copperEdits, board_clones: next } } }, true);
                                }}><Trash2 size={12} /></button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Accordion 2: Panel, V-Bit Milling, NCC Rub-Out & Cutout */}
                    <div className="accordion">
                      <button className="accordion-header" onClick={() => toggleAcc("milling")}>
                        <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <Layers size={14} color="var(--accent)" />
                          {ar ? "التكرار والحفر وتنظيف النحاس" : "Panel, Milling & NCC"}
                        </span>
                        {openAcc.milling ? <ChevronDown size={14} /> : <ChevronLeft size={14} />}
                      </button>
                      {openAcc.milling && (
                        <div className="accordion-body">
                          <div style={{ display: "flex", gap: 6 }}>
                            <button className={`btn btn-sm ${config.panel.rows === 1 && config.panel.cols === 1 ? "btn-active" : ""}`} style={{ flex: 1 }} onClick={() => updateConfig({ ...config, panel: { rows: 1, cols: 1, gap_mm: 5 } }, true)}>
                              {ar ? "لوحة مفردة 1×1" : "Single 1×1"}
                            </button>
                            <button className={`btn btn-sm ${config.panel.rows === 2 && config.panel.cols === 1 ? "btn-active" : ""}`} style={{ flex: 1 }} onClick={() => updateConfig({ ...config, panel: { rows: 2, cols: 1, gap_mm: 5 } }, true)}>
                              {ar ? "نسختين 2×1" : "Dual 2×1"}
                            </button>
                          </div>

                          <div className="field-row">
                            <label className="field">{ar ? "عمق الحفر Z (mm)" : "Cut Z (mm)"}
                              <input type="number" step="0.01" value={config.milling.z_work_mm} onChange={(e) => updateConfig({ ...config, milling: { ...config.milling, z_work_mm: Number(e.target.value) } })} />
                            </label>
                            <label className="field">{ar ? "عدد التمريرات" : "Passes"}
                              <input type="number" min={1} max={5} value={config.milling.passes ?? 1} onChange={(e) => updateConfig({ ...config, milling: { ...config.milling, passes: Math.max(1, Math.min(5, Number(e.target.value))) } })} />
                            </label>
                          </div>

                          <div className="field-row">
                            <label className="field">{ar ? "زاوية V-Bit (°)" : "V-Bit Angle"}
                              <input type="number" step="5" value={config.milling.vbit_angle_deg ?? 30} onChange={(e) => updateConfig({ ...config, milling: { ...config.milling, vbit_angle_deg: Number(e.target.value) } })} />
                            </label>
                            <label className="field">{ar ? "رأس الريشة (mm)" : "Tip (mm)"}
                              <input type="number" step="0.05" value={config.milling.vbit_tip_mm ?? 0.1} onChange={(e) => updateConfig({ ...config, milling: { ...config.milling, vbit_tip_mm: Number(e.target.value) } })} />
                            </label>
                          </div>

                          <div dir="ltr" style={{ fontSize: 11.5, fontFamily: "var(--font-mono)", background: "var(--bg-input)", padding: "6px 9px", borderRadius: 7, color: "var(--text-secondary)" }}>
                            {(() => {
                              const wEff = calcVbitEffectiveWidth(config.milling.vbit_tip_mm ?? 0.1, config.milling.vbit_angle_deg ?? 30, config.milling.z_work_mm);
                              const trench = calcMultiPassTrenchWidth(Math.max(wEff, config.milling.mill_diameter_mm), config.milling.passes ?? 1, config.milling.overlap_pct ?? 20);
                              return `W_eff: ${wEff.toFixed(3)} mm | Trench: ${trench.toFixed(3)} mm`;
                            })()}
                          </div>

                          {/* NCC Copper Rub-Out Hatch */}
                          <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}>
                            <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12.5, fontWeight: 500, marginBottom: 8, cursor: "pointer" }}>
                              <span>{ar ? "تنظيف النحاس الزائد (NCC Rub-Out)" : "Copper Clearing (NCC)"}</span>
                              <input
                                type="checkbox"
                                checked={nccCfg.enabled}
                                onChange={(e) =>
                                  updateConfig({ ...config, milling: { ...config.milling, ncc_clearing: { ...nccCfg, enabled: e.target.checked } } }, true)
                                }
                              />
                            </label>
                            {nccCfg.enabled && (
                              <div className="field-row">
                                <label className="field">{ar ? "قطر الريشة (mm)" : "Bit Dia (mm)"}
                                  <input type="number" step="0.1" value={nccCfg.tool_diameter_mm} onChange={(e) => updateConfig({ ...config, milling: { ...config.milling, ncc_clearing: { ...nccCfg, tool_diameter_mm: Number(e.target.value) || 0.8 } } })} />
                                </label>
                                <label className="field">{ar ? "زاوية التهشير" : "Hatch Angle"}
                                  <select value={nccCfg.angle_deg} onChange={(e) => updateConfig({ ...config, milling: { ...config.milling, ncc_clearing: { ...nccCfg, angle_deg: Number(e.target.value) } } }, true)}>
                                    <option value={0}>0°</option>
                                    <option value={45}>45°</option>
                                    <option value={90}>90°</option>
                                  </select>
                                </label>
                              </div>
                            )}
                          </div>

                          {/* Cutout & Tabs */}
                          <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}>
                            <div className="field-row">
                              <label className="field">{ar ? "عمق القص (mm)" : "Cutout Z"}
                                <input type="number" step="0.1" value={config.cutout.final_z_mm} onChange={(e) => updateConfig({ ...config, cutout: { ...config.cutout, final_z_mm: Number(e.target.value) } })} />
                              </label>
                              <label className="field">{ar ? "عرض الجسر Tab" : "Tab Width"}
                                <input type="number" step="0.5" value={config.cutout.tab_width_mm} onChange={(e) => updateConfig({ ...config, cutout: { ...config.cutout, tab_width_mm: Number(e.target.value) } })} />
                              </label>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Accordion 3: Blocks, Copper Edits & Repair (bCNC) */}
                    <div className="accordion">
                      <button className="accordion-header" onClick={() => toggleAcc("blocks")}>
                        <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <Scissors size={14} color="var(--accent)" />
                          {ar ? "تعديل المسارات والبلوكات" : "Blocks & Copper Edits"}
                        </span>
                        <span style={{ display: "flex", alignItems: "center", gap: 6, color: "var(--text-muted)", fontSize: 11.5 }}>
                          {selectedBlockIds.length > 0 ? `${selectedBlockIds.length} ${ar ? "محدد" : "sel"}` : activeBlocks.filter((b) => !b.deleted).length}
                          {openAcc.blocks ? <ChevronDown size={14} /> : <ChevronLeft size={14} />}
                        </span>
                      </button>
                      {openAcc.blocks && (
                        <div className="accordion-body">
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5 }}>
                            <button className="btn btn-danger btn-sm" disabled={selectedBlockIds.length === 0} onClick={handleDeleteSelectedBlocks}>
                              <Trash2 size={12} /> {ar ? "حذف المحدد" : "Delete"}
                            </button>
                            <button
                              className="btn btn-sm"
                              disabled={deletedBlockCount === 0}
                              onClick={() => {
                                const tfs = { ...(config.staging.block_transforms || {}) };
                                for (const k of Object.keys(tfs)) tfs[Number(k)] = { ...tfs[Number(k)], deleted: false };
                                updateConfig({ ...config, staging: { ...config.staging, block_transforms: tfs } }, true);
                                notify("تمت استعادة المسارات المحذوفة");
                              }}
                            >
                              {ar ? `استعادة (${deletedBlockCount})` : `Restore (${deletedBlockCount})`}
                            </button>
                            <button className="btn btn-sm" disabled={selectedBlockIds.length === 0} onClick={() => transformSelectedBlocks((c) => ({ ...c, inverted: !c.inverted }), "تم عكس اتجاه الحفر")}>
                              <FlipHorizontal2 size={12} /> {ar ? "عكس الاتجاه" : "Invert"}
                            </button>
                            <button className="btn btn-sm" disabled={selectedBlockIds.length === 0} onClick={() => transformSelectedBlocks((c) => ({ ...c, rotate_deg: (c.rotate_deg + 15) % 360 }), "تم التدوير +15°")}>
                              <RotateCw size={12} /> +15°
                            </button>
                          </div>

                          <div dir="ltr" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 4 }}>
                            <button className="btn btn-sm" disabled={selectedBlockIds.length === 0} onClick={() => transformSelectedBlocks((c) => ({ ...c, dx: Number((c.dx - 0.5).toFixed(2)) }), "X-0.5")}>X-0.5</button>
                            <button className="btn btn-sm" disabled={selectedBlockIds.length === 0} onClick={() => transformSelectedBlocks((c) => ({ ...c, dx: Number((c.dx + 0.5).toFixed(2)) }), "X+0.5")}>X+0.5</button>
                            <button className="btn btn-sm" disabled={selectedBlockIds.length === 0} onClick={() => transformSelectedBlocks((c) => ({ ...c, dy: Number((c.dy - 0.5).toFixed(2)) }), "Y-0.5")}>Y-0.5</button>
                            <button className="btn btn-sm" disabled={selectedBlockIds.length === 0} onClick={() => transformSelectedBlocks((c) => ({ ...c, dy: Number((c.dy + 0.5).toFixed(2)) }), "Y+0.5")}>Y+0.5</button>
                          </div>

                          <div className="field-row" style={{ alignItems: "flex-end" }}>
                            <label className="field">{ar ? "عمق الإصلاح" : "Repair Z"}
                              <input type="number" step="0.01" value={repairDepth} onChange={(e) => setRepairDepth(Number(e.target.value))} />
                            </label>
                            <button className="btn btn-warn btn-sm" disabled={selectedBlockIds.length === 0} onClick={() => handleExportRepair("selected")}>
                              <Wrench size={12} /> {ar ? "تصدير إصلاح" : "Export Repair"}
                            </button>
                          </div>

                          <button className="btn btn-sm" disabled={selectedBlockIds.length === 0} onClick={() => handleExportRepair("resume")}>
                            <Play size={12} /> {ar ? `استئناف من البلوك #${selectedBlockIds[0] ?? 0}` : `Resume from #${selectedBlockIds[0] ?? 0}`}
                          </button>

                          {(hasCopperEdits || drillEdits.deleted_indices.length > 0 || drillEdits.added_drills.length > 0) && (
                            <div style={{ display: "flex", gap: 5, flexWrap: "wrap", paddingTop: 4 }}>
                              {hasCopperEdits && (
                                <button
                                  className="btn btn-sm"
                                  onClick={() => updateConfig({ ...config, staging: { ...config.staging, copper_edits: { added_tracks: [], deleted_track_indices: [], widened_tracks: {}, scissors_cuts: [] } } }, true)}
                                >
                                  {ar ? "تصفير تعديلات النحاس" : "Reset Copper Edits"}
                                </button>
                              )}
                              {(drillEdits.deleted_indices.length > 0 || drillEdits.added_drills.length > 0) && (
                                <button
                                  className="btn btn-sm"
                                  onClick={() => updateConfig({ ...config, staging: { ...config.staging, drill_edits: { deleted_indices: [], added_drills: [], diameter_overrides: {} } } }, true)}
                                >
                                  {ar ? "استعادة الثقوب" : "Restore Drills"}
                                </button>
                              )}
                            </div>
                          )}

                          <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 190, overflowY: "auto" }}>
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
                                    <button className="btn btn-ghost btn-sm" style={{ padding: "2px 4px" }} onClick={() => reorderBlock(b.id, -1)}><ArrowUp size={11} /></button>
                                    <button className="btn btn-ghost btn-sm" style={{ padding: "2px 4px" }} onClick={() => reorderBlock(b.id, 1)}><ArrowDown size={11} /></button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Accordion 4: Machine Profile, Pad Upgrade Rules & 2-Point Orient */}
                    <div className="accordion">
                      <button className="accordion-header" onClick={() => toggleAcc("machine")}>
                        <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <Sliders size={14} color="var(--accent)" />
                          {ar ? "إعدادات الماكينة والترقية" : "Machine & Upgrade Rules"}
                        </span>
                        {openAcc.machine ? <ChevronDown size={14} /> : <ChevronLeft size={14} />}
                      </button>
                      {openAcc.machine && (
                        <div className="accordion-body">
                          <select
                            value={config.machine.name}
                            onChange={(e) => {
                              const found = presets.find((p) => p.name === e.target.value);
                              if (found) updateConfig({ ...config, machine: found }, true);
                            }}
                          >
                            {presets.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
                          </select>

                          <div className="field-row">
                            <label className="field">{ar ? "عرض اللوح X" : "Stock X"}
                              <input type="number" value={config.machine.stock_width_mm} onChange={(e) => updateConfig({ ...config, machine: { ...config.machine, stock_width_mm: Number(e.target.value) } })} />
                            </label>
                            <label className="field">{ar ? "ارتفاع اللوح Y" : "Stock Y"}
                              <input type="number" value={config.machine.stock_height_mm} onChange={(e) => updateConfig({ ...config, machine: { ...config.machine, stock_height_mm: Number(e.target.value) } })} />
                            </label>
                          </div>

                          <div className="field-row">
                            <label className="field">{ar ? "نقطة الصفر" : "Origin"}
                              <select value={config.machine.origin} onChange={(e) => updateConfig({ ...config, machine: { ...config.machine, origin: e.target.value as any } }, true)}>
                                <option value="bottom_right">أسفل-يمين (-X, +Y)</option>
                                <option value="bottom_left">أسفل-يسار (+X, +Y)</option>
                                <option value="top_right">أعلى-يمين (-X, -Y)</option>
                                <option value="top_left">أعلى-يسار (+X, -Y)</option>
                              </select>
                            </label>
                            <label className="field">WCS
                              <select value={config.machine.wcs} onChange={(e) => updateConfig({ ...config, machine: { ...config.machine, wcs: e.target.value as any } }, true)}>
                                {["G54", "G55", "G56", "G57", "G58", "G59"].map((w) => <option key={w} value={w}>{w}</option>)}
                              </select>
                            </label>
                          </div>

                          <div style={{ display: "flex", gap: 5 }}>
                            <button
                              className="btn btn-sm"
                              style={{ flex: 1 }}
                              onClick={() => {
                                const name = window.prompt("اسم البروفايل:", config.machine.name);
                                if (!name) return;
                                const nextProfile = { ...config.machine, name };
                                saveCustomProfile(nextProfile);
                                fetchPresets().then(setPresets);
                                updateConfig({ ...config, machine: nextProfile });
                                notify(`تم حفظ "${name}"`);
                              }}
                            >
                              <Save size={12} /> {ar ? "حفظ البروفايل" : "Save Profile"}
                            </button>
                            <button className="btn btn-sm" onClick={handleExportProjectJson}>.k2g.json</button>
                            <button className="btn btn-sm" onClick={() => configImportRef.current?.click()} title="استيراد .k2g.json">
                              <FolderOpen size={12} />
                            </button>
                            <input
                              ref={configImportRef}
                              type="file"
                              accept=".json,.k2g.json"
                              hidden
                              onChange={async (e) => {
                                const f = e.target.files?.[0];
                                if (!f) return;
                                try {
                                  updateConfig(JSON.parse(await f.text()), true);
                                  notify(`تم استيراد ${f.name}`);
                                } catch {
                                  notify("ملف .k2g.json غير صالح");
                                }
                              }}
                            />
                          </div>

                          {/* Pad Upgrade Rules Toggle */}
                          <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}>
                            <label style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12, marginBottom: 6 }}>
                              <span>{ar ? "ترقية البادات تلقائياً للـ CNC" : "Auto Pad CNC Upgrade"}</span>
                              <input type="checkbox" checked={config.upgrade.enabled} onChange={(e) => updateConfig({ ...config, upgrade: { ...config.upgrade, enabled: e.target.checked } }, true)} />
                            </label>
                            {config.upgrade.enabled && (
                              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                                {config.upgrade.pad_rules.map((rule, rIdx) => (
                                  <div key={rIdx} style={{ background: "var(--bg-input)", padding: 6, borderRadius: 7 }}>
                                    <div style={{ display: "flex", gap: 4, marginBottom: 4 }}>
                                      <input type="text" value={rule.name} onChange={(e) => { const rules = [...config.upgrade.pad_rules]; rules[rIdx] = { ...rule, name: e.target.value }; updateConfig({ ...config, upgrade: { ...config.upgrade, pad_rules: rules } }); }} />
                                      <button className="btn btn-ghost btn-sm" onClick={() => updateConfig({ ...config, upgrade: { ...config.upgrade, pad_rules: config.upgrade.pad_rules.filter((_, i) => i !== rIdx) } })}><Trash2 size={11} /></button>
                                    </div>
                                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 4 }}>
                                      <label className="field">W<input type="number" step="0.1" value={rule.pad_w_mm} onChange={(e) => { const rules = [...config.upgrade.pad_rules]; rules[rIdx] = { ...rule, pad_w_mm: Number(e.target.value) }; updateConfig({ ...config, upgrade: { ...config.upgrade, pad_rules: rules } }); }} /></label>
                                      <label className="field">H<input type="number" step="0.1" value={rule.pad_h_mm} onChange={(e) => { const rules = [...config.upgrade.pad_rules]; rules[rIdx] = { ...rule, pad_h_mm: Number(e.target.value) }; updateConfig({ ...config, upgrade: { ...config.upgrade, pad_rules: rules } }); }} /></label>
                                      <label className="field">Drill<input type="number" step="0.05" value={rule.drill_mm} onChange={(e) => { const rules = [...config.upgrade.pad_rules]; rules[rIdx] = { ...rule, drill_mm: Number(e.target.value) }; updateConfig({ ...config, upgrade: { ...config.upgrade, pad_rules: rules } }); }} /></label>
                                    </div>
                                  </div>
                                ))}
                                <button className="btn btn-sm" onClick={() => updateConfig({ ...config, upgrade: { ...config.upgrade, pad_rules: [...config.upgrade.pad_rules, { name: "Custom Rule", match_pattern: "U\\d+", pad_w_mm: 2.0, pad_h_mm: 2.0, drill_mm: 1.0 }] } })}>
                                  <Plus size={12} /> {ar ? "إضافة قاعدة" : "Add Rule"}
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    <button
                      className="btn btn-primary"
                      style={{ width: "100%", padding: 9 }}
                      disabled={loading || !projectId}
                      onClick={() => projectId && runGenerate(projectId, config)}
                    >
                      <RefreshCw size={14} />
                      {loading ? (ar ? "جاري التحديث..." : "Updating...") : ar ? "تحديث G-Code" : "Update G-Code"}
                    </button>
                  </>
                )}

                {/* Stage 2: Copper Probe Pin Suite */}
                {stage === "probe" && (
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

                {/* Stage 3: bCNC / Candle Machine Control */}
                {stage === "run" && (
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
              </>
            )}
          </div>
        </aside>

        {/* Full-Bleed Hero Canvas Stage */}
        <main
          className="canvas-stage"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files[0];
            if (f) handleFile(f);
          }}
        >
          {!config ? (
            /* Calm, Craft-Focused Studio Empty State */
            <div className="welcome-stage">
              <div className="welcome-card">
                <div className="welcome-icon">
                  <Cpu size={28} />
                </div>
                <h1 className="welcome-title">
                  {ar ? "افتح لوحة KiCad أو ملف G-Code للبدء" : "Open a KiCad PCB or G-Code File"}
                </h1>
                <p className="welcome-sub">
                  {ar
                    ? "اسحب ملف .kicad_pcb أو .nc وأفلته هنا، لتعديل النحاس والموضع، كشف اللوح بالـ Pin، وتشغيل ماكينة الـ CNC مباشرة."
                    : "Drop a .kicad_pcb or .nc file here to edit copper, probe your board with the pin, and stream directly to GRBL 1.1."}
                </p>
                <div className="welcome-actions">
                  <button className="btn btn-primary" onClick={() => fileInputRef.current?.click()}>
                    <Upload size={15} /> {ar ? "اختيار ملف من الجهاز" : "Choose File"}
                  </button>
                  <button className="btn" onClick={loadDemoBoard}>
                    <Play size={14} /> {ar ? "تجربة بلوحة جاهزة" : "Try Demo Board"}
                  </button>
                </div>
                <div className="welcome-hints">
                  <span>{ar ? "تعديل ورسم النحاس" : "Live Copper Edit"}</span>
                  <span>·</span>
                  <span>{ar ? "معاينة ثلاثية الأبعاد 3D" : "3D Orbit Preview"}</span>
                  <span>·</span>
                  <span>{ar ? "كشف النحاس بالـ Pin" : "Copper Pin Probing"}</span>
                  <span>·</span>
                  <span>{ar ? "تحكم USB مباشر" : "Direct GRBL USB"}</span>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Top-Start Floating View & Layers Pill */}
              <div className="floating-hud hud-top-start">
                <button className={`dock-btn ${!view3D ? "active" : ""}`} onClick={() => setView3D(false)}>2D</button>
                <button className={`dock-btn ${view3D ? "active" : ""}`} onClick={() => setView3D(true)}>
                  <Box size={13} /> 3D
                </button>
                <span className="dock-sep" />
                <button className={`dock-btn ${activeFace === "face1" ? "active" : ""}`} onClick={() => { setActiveFace("face1"); setScrubIndex(null); }}>
                  Face 1
                </button>
                <button className={`dock-btn ${activeFace === "face2" ? "active" : ""}`} onClick={() => { setActiveFace("face2"); setScrubIndex(null); }}>
                  Face 2
                </button>
                <span className="dock-sep" />
                <div style={{ position: "relative" }}>
                  <button className={`dock-btn ${layersOpen ? "active" : ""}`} onClick={() => setLayersOpen((v) => !v)}>
                    <Layers size={13} /> {ar ? "الطبقات" : "Layers"}
                  </button>
                  {layersOpen && (
                    <div className="popover-menu">
                      <label className="popover-row">
                        <span>{ar ? "النحاس الواقعي" : "Realistic Copper"}</span>
                        <input type="checkbox" checked={showCopperView} onChange={(e) => setShowCopperView(e.target.checked)} />
                      </label>
                      <label className="popover-row">
                        <span>{ar ? "مسارات التنقل G0" : "Rapid Travel G0"}</span>
                        <input type="checkbox" checked={showRapids} onChange={(e) => setShowRapids(e.target.checked)} />
                      </label>
                      <label className="popover-row">
                        <span>{ar ? "الثقوب" : "Drills"}</span>
                        <input type="checkbox" checked={showDrills} onChange={(e) => setShowDrills(e.target.checked)} />
                      </label>
                      <label className="popover-row">
                        <span>{ar ? "إطار القص" : "Board Cutout"}</span>
                        <input type="checkbox" checked={showCutout} onChange={(e) => setShowCutout(e.target.checked)} />
                      </label>
                      {heightmap && (
                        <label className="popover-row">
                          <span>{ar ? "خريطة السطح Z" : "Z-Heightmap"}</span>
                          <input type="checkbox" checked={showHeatmap} onChange={(e) => setShowHeatmap(e.target.checked)} />
                        </label>
                      )}
                      {clearanceProblems.length > 0 && (
                        <label className="popover-row">
                          <span>{ar ? `فحص التماس (${clearanceProblems.length})` : `Clearance (${clearanceProblems.length})`}</span>
                          <input type="checkbox" checked={showProblems} onChange={(e) => setShowProblems(e.target.checked)} />
                        </label>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Active 2D or 3D Viewport */}
              {view3D ? (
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
                  addPadDiaMm={addPadDia}
                  eraserRadiusMm={eraserRadiusMm}
                  snap45Deg={snap45Deg}
                  pasteGhost={pasteGhost}
                  onSelectBlocks={setSelectedBlockIds}
                  onToggleBlockSelect={(id) => setSelectedBlockIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))}
                  onMoveBoardCustomXY={(nx, ny) => updatePlacement({ anchor: "custom", custom_x_mm: nx, custom_y_mm: ny }, true, false)}
                  onMoveBoardClone={(ci, ox, oy) => {
                    const cur = config.staging.copper_edits || { added_tracks: [], deleted_track_indices: [], widened_tracks: {}, scissors_cuts: [] };
                    const clones = [...(cur.board_clones || [])];
                    if (!clones[ci]) return;
                    clones[ci] = { ...clones[ci], offset_x_mm: ox, offset_y_mm: oy };
                    updateConfig({ ...config, staging: { ...config.staging, copper_edits: { ...cur, board_clones: clones } } }, true, false);
                  }}
                  onMoveSelectedBlocks={(dx, dy) =>
                    transformSelectedBlocks(
                      (c) => ({ ...c, dx: Number((c.dx + dx).toFixed(2)), dy: Number((c.dy + dy).toFixed(2)) }),
                      `تم تحريك ${selectedBlockIds.length} مسار (${dx >= 0 ? "+" : ""}${dx}, ${dy >= 0 ? "+" : ""}${dy}mm)`
                    )
                  }
                  onCommitPasteAt={handleCommitPasteAt}
                  onCancelPaste={() => { setPasteGhost(null); setCanvasMode("select_block"); }}
                  onEraseStroke={handleEraseStroke}
                  onAddCustomTrack={(x1, y1, x2, y2, snappedNet) => {
                    const cur = config.staging.copper_edits || { added_tracks: [], deleted_track_indices: [], widened_tracks: {}, scissors_cuts: [] };
                    const effNet = snappedNet || drawTraceNet;
                    const added = [...cur.added_tracks, { id: `tr_${Date.now()}`, face: activeFace, x1, y1, x2, y2, width_mm: drawTraceWidth, net: effNet }];
                    updateConfig({ ...config, staging: { ...config.staging, copper_edits: { ...cur, added_tracks: added } } }, true);
                    notify(`تم رسم مسار نحاس (${drawTraceWidth}mm / ${effNet})`);
                  }}
                  onAddCustomPad={(x, y) => {
                    const cur = config.staging.copper_edits || { added_tracks: [], deleted_track_indices: [], widened_tracks: {}, scissors_cuts: [] };
                    const pads = [
                      ...(cur.added_pads || []),
                      { id: `pad_${Date.now()}`, face: activeFace, x, y, w_mm: addPadDia, h_mm: addPadDia, drill_mm: addPadDrill, shape: addPadShape, net: drawTraceNet },
                    ];
                    updateConfig({ ...config, staging: { ...config.staging, copper_edits: { ...cur, added_pads: pads } } }, true);
                    notify(`تمت إضافة بادة نحاس ${addPadDia}mm (ثقب ${addPadDrill}mm)`);
                  }}
                  onAddCustomZone={(x1, y1, x2, y2) => {
                    const cur = config.staging.copper_edits || { added_tracks: [], deleted_track_indices: [], widened_tracks: {}, scissors_cuts: [] };
                    const zones = [...(cur.added_zones || []), { id: `zn_${Date.now()}`, face: activeFace, x1, y1, x2, y2, net: drawTraceNet }];
                    updateConfig({ ...config, staging: { ...config.staging, copper_edits: { ...cur, added_zones: zones } } }, true);
                    notify(`تمت إضافة منطقة نحاس (${Math.abs(x2 - x1).toFixed(1)}×${Math.abs(y2 - y1).toFixed(1)}mm)`);
                  }}
                  onAddWipeArea={(x1, y1, x2, y2) => {
                    const cur = config.staging.copper_edits || { added_tracks: [], deleted_track_indices: [], widened_tracks: {}, scissors_cuts: [] };
                    const wipes = [
                      ...(cur.wipe_areas || []),
                      { id: `wp_${Date.now()}`, face: activeFace, x1, y1, x2, y2, tool_diameter_mm: wipeToolDia, angle_deg: 45, clear_all_copper: wipeClearAll },
                    ];
                    updateConfig({ ...config, staging: { ...config.staging, copper_edits: { ...cur, wipe_areas: wipes } } }, true);
                    notify(`تم تحديد منطقة مسح النحاس وتوليد مسارات التنظيف (${Math.abs(x2 - x1).toFixed(1)}×${Math.abs(y2 - y1).toFixed(1)}mm)`);
                  }}
                  onToggleDeleteTrack={(tIdx) => {
                    const cur = config.staging.copper_edits || { added_tracks: [], deleted_track_indices: [], widened_tracks: {}, scissors_cuts: [] };
                    const exists = cur.deleted_track_indices.includes(tIdx);
                    const nextDel = exists ? cur.deleted_track_indices.filter((x) => x !== tIdx) : [...cur.deleted_track_indices, tIdx];
                    updateConfig({ ...config, staging: { ...config.staging, copper_edits: { ...cur, deleted_track_indices: nextDel } } }, true);
                    notify(exists ? `تمت استعادة المسار #${tIdx}` : `تم حذف المسار النحاسي #${tIdx}`);
                  }}
                  onWidenTrack={(tIdx) => {
                    const cur = config.staging.copper_edits || { added_tracks: [], deleted_track_indices: [], widened_tracks: {}, scissors_cuts: [] };
                    const nextExtra = Number(((cur.widened_tracks[tIdx] ?? 0) + 0.3).toFixed(2));
                    updateConfig({ ...config, staging: { ...config.staging, copper_edits: { ...cur, widened_tracks: { ...cur.widened_tracks, [tIdx]: nextExtra } } } }, true);
                    notify(`تم تعريض المسار #${tIdx} (+${nextExtra}mm)`);
                  }}
                  onScissorsCut={(x1, y1, x2, y2) => {
                    const cur = config.staging.copper_edits || { added_tracks: [], deleted_track_indices: [], widened_tracks: {}, scissors_cuts: [] };
                    const cuts = [...cur.scissors_cuts, { id: `cut_${Date.now()}`, face: activeFace, x1, y1, x2, y2, gap_mm: scissorsGap }];
                    updateConfig({ ...config, staging: { ...config.staging, copper_edits: { ...cur, scissors_cuts: cuts } } }, true);
                    notify(`تم قص المسار بالمقص (فتحة ${scissorsGap}mm)`);
                  }}
                  onToggleDeleteDrill={(padIdx) => {
                    const cur = config.staging.drill_edits || { deleted_indices: [], added_drills: [], diameter_overrides: {} };
                    const exists = cur.deleted_indices.includes(padIdx);
                    const nextDel = exists ? cur.deleted_indices.filter((x) => x !== padIdx) : [...cur.deleted_indices, padIdx];
                    updateConfig({ ...config, staging: { ...config.staging, drill_edits: { ...cur, deleted_indices: nextDel } } }, true);
                    notify(exists ? `تمت استعادة الثقب #${padIdx}` : `تم حذف الثقب #${padIdx}`);
                  }}
                  onAddCustomDrill={(x, y) => {
                    const cur = config.staging.drill_edits || { deleted_indices: [], added_drills: [], diameter_overrides: {} };
                    const added = [...cur.added_drills, { id: `cd_${Date.now()}`, x, y, drill_mm: customDrillDia }];
                    updateConfig({ ...config, staging: { ...config.staging, drill_edits: { ...cur, added_drills: added } } }, true);
                    notify(`تمت إضافة ثقب ${customDrillDia}mm`);
                  }}
                  onPickTestHole={(xy) => {
                    updateConfig({ ...config, staging: { ...config.staging, test_hole_xy: xy } }, true);
                    notify(`تم تعيين ثقب Stage_00 عند (${xy[0].toFixed(1)}, ${xy[1].toFixed(1)})`);
                  }}
                  onAddCustomTab={(newTab: CustomTab) => {
                    updateConfig({ ...config, cutout: { ...config.cutout, custom_tabs: [...config.cutout.custom_tabs, newTab] } }, true);
                    notify(`تمت إضافة جسر Tab على حافة ${newTab.edge}`);
                  }}
                  onDeleteCustomTab={(tabIdx) => {
                    updateConfig({ ...config, cutout: { ...config.cutout, custom_tabs: config.cutout.custom_tabs.filter((_, i) => i !== tabIdx) } }, true);
                    notify("تم حذف جسر التثبيت");
                  }}
                />
              )}

              {/* Contextual Action Pill Above Tool Dock (Shows ONLY what is relevant to current tool/selection!) */}
              {!view3D && (
                <>
                  {canvasMode === "paste_ghost" && pasteGhost && (
                    <div className="floating-hud hud-context-pill" style={{ borderColor: "var(--accent-border)" }}>
                      <span style={{ color: "var(--accent)", fontWeight: 600 }}>
                        {pasteGhost.kind === "board"
                          ? ar ? "حرّك الماوس لمكان لصق اللوحة وانقر للوضع" : "Move mouse & click to place board copy"
                          : ar ? `حرّك الماوس وانقر للصق ${pasteGhost.blocks.length} مسار` : `Click to paste ${pasteGhost.blocks.length} paths`}
                      </span>
                      <button
                        className="btn btn-sm"
                        onClick={() => setPasteGhost({ ...pasteGhost, rotationDeg: (pasteGhost.rotationDeg + 90) % 360 })}
                      >
                        <RotateCw size={12} /> {ar ? `تدوير 90° (${pasteGhost.rotationDeg}°)` : `Rotate (${pasteGhost.rotationDeg}°)`}
                      </button>
                      <button className="btn btn-danger btn-sm" onClick={() => { setPasteGhost(null); setCanvasMode("select_block"); }}>
                        <X size={12} /> {ar ? "إلغاء" : "Cancel"}
                      </button>
                    </div>
                  )}

                  {canvasMode === "select_block" && (selectedBlockIds.length > 0 || clipboardBlocks.length > 0 || boardCopied) && (
                    <div className="floating-hud hud-context-pill">
                      {selectedBlockIds.length > 0 && (
                        <>
                          <span style={{ color: "var(--accent)", fontWeight: 600 }}>{selectedBlockIds.length} {ar ? "محدد (اسحب للتحريك)" : "sel (drag to move)"}</span>
                          <button className="btn btn-sm" onClick={handleCopySelection} title="Ctrl+C"><Copy size={12} /> {ar ? "نسخ" : "Copy"}</button>
                        </>
                      )}
                      {(clipboardBlocks.length > 0 || boardCopied) && (
                        <button className="btn btn-primary btn-sm" onClick={handlePasteSelection} title="Ctrl+V"><ClipboardPaste size={12} /> {ar ? "لصق بالماوس" : "Paste at Cursor"}</button>
                      )}
                      {selectedBlockIds.length > 0 && (
                        <>
                          <button className="btn btn-danger btn-sm" onClick={handleDeleteSelectedBlocks}><Trash2 size={12} /> {ar ? "حذف" : "Delete"}</button>
                          <button className="btn btn-sm" onClick={() => transformSelectedBlocks((c) => ({ ...c, inverted: !c.inverted }), "تم عكس الاتجاه")}><FlipHorizontal2 size={12} /> {ar ? "عكس" : "Invert"}</button>
                          <button className="btn btn-sm" onClick={() => transformSelectedBlocks((c) => ({ ...c, rotate_deg: (c.rotate_deg + 15) % 360 }), "+15°")}><RotateCw size={12} /> +15°</button>
                          <button className="btn btn-ghost btn-sm" onClick={() => setSelectedBlockIds([])}><X size={12} /></button>
                        </>
                      )}
                    </div>
                  )}

                  {(canvasMode === "draw_trace" || canvasMode === "add_pad" || canvasMode === "add_zone") && (
                    <div className="floating-hud hud-context-pill">
                      <button className={`btn btn-sm ${canvasMode === "draw_trace" ? "btn-active" : ""}`} onClick={() => setCanvasMode("draw_trace")}>{ar ? "مسار متصل" : "Trace"}</button>
                      <button className={`btn btn-sm ${canvasMode === "add_pad" ? "btn-active" : ""}`} onClick={() => setCanvasMode("add_pad")}>{ar ? "بادة" : "Pad"}</button>
                      <button className={`btn btn-sm ${canvasMode === "add_zone" ? "btn-active" : ""}`} onClick={() => setCanvasMode("add_zone")}>{ar ? "منطقة نحاس" : "Zone"}</button>
                      <span className="dock-sep" />
                      {canvasMode === "draw_trace" && (
                        <>
                          <span style={{ fontSize: 11 }}>{ar ? "العرض" : "W"}:</span>
                          <input type="number" step="0.1" value={drawTraceWidth} onChange={(e) => setDrawTraceWidth(Number(e.target.value) || 1.0)} style={{ width: 56, padding: "3px 6px" }} />
                          <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11.5, cursor: "pointer" }}>
                            <input type="checkbox" checked={snap45Deg} onChange={(e) => setSnap45Deg(e.target.checked)} />
                            45°/90°
                          </label>
                        </>
                      )}
                      {canvasMode === "add_pad" && (
                        <>
                          <select value={addPadShape} onChange={(e) => setAddPadShape(e.target.value as any)} style={{ width: 72, padding: "3px 5px" }}>
                            <option value="circle">{ar ? "دائري" : "Circle"}</option>
                            <option value="rect">{ar ? "مربع" : "Rect"}</option>
                            <option value="oval">{ar ? "بيضاوي" : "Oval"}</option>
                          </select>
                          <span style={{ fontSize: 11 }}>{ar ? "القطر" : "Dia"}:</span>
                          <input type="number" step="0.2" value={addPadDia} onChange={(e) => setAddPadDia(Number(e.target.value) || 2.2)} style={{ width: 54, padding: "3px 6px" }} />
                          <span style={{ fontSize: 11 }}>{ar ? "ثقب" : "Hole"}:</span>
                          <input type="number" step="0.1" value={addPadDrill} onChange={(e) => setAddPadDrill(Number(e.target.value) || 0)} style={{ width: 50, padding: "3px 6px" }} />
                        </>
                      )}
                      {canvasMode === "add_zone" && (
                        <span style={{ fontSize: 11.5 }}>{ar ? "اسحب مستطيلاً لإضافة نحاس:" : "Drag box to add copper:"}</span>
                      )}
                      <input type="text" dir="ltr" value={drawTraceNet} onChange={(e) => setDrawTraceNet(e.target.value)} style={{ width: 70, padding: "3px 6px" }} title="Net Name" />
                    </div>
                  )}

                  {(canvasMode === "eraser_brush" || canvasMode === "wipe_copper" || canvasMode === "edit_copper") && (
                    <div className="floating-hud hud-context-pill">
                      <button className={`btn btn-sm ${canvasMode === "eraser_brush" ? "btn-danger" : ""}`} onClick={() => setCanvasMode("eraser_brush")}>{ar ? "ممحاة فرشاة حرة" : "Eraser Brush"}</button>
                      <button className={`btn btn-sm ${canvasMode === "wipe_copper" ? "btn-active" : ""}`} onClick={() => setCanvasMode("wipe_copper")}>{ar ? "تفريغ مربع (Rub-Out)" : "Wipe Box"}</button>
                      <button className={`btn btn-sm ${canvasMode === "edit_copper" ? "btn-active" : ""}`} onClick={() => setCanvasMode("edit_copper")}>{ar ? "تعريض مسار" : "Widen Trace"}</button>
                      <span className="dock-sep" />
                      {canvasMode === "eraser_brush" && (
                        <>
                          <span style={{ fontSize: 11.5, whiteSpace: "nowrap" }}>{ar ? "الفرشاة:" : "Brush:"}</span>
                          {[2, 4, 8].map((sz) => (
                            <button key={sz} className={`btn btn-sm ${eraserRadiusMm === sz ? "btn-active" : ""}`} style={{ padding: "2px 7px" }} onClick={() => setEraserRadiusMm(sz)}>
                              {sz}mm
                            </button>
                          ))}
                        </>
                      )}
                      {canvasMode === "wipe_copper" && (
                        <>
                          <span style={{ fontSize: 11 }}>{ar ? "ريشة" : "Bit"}:</span>
                          <input type="number" step="0.1" value={wipeToolDia} onChange={(e) => setWipeToolDia(Number(e.target.value) || 0.8)} style={{ width: 54, padding: "3px 6px" }} />
                          <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11.5, cursor: "pointer" }}>
                            <input type="checkbox" checked={wipeClearAll} onChange={(e) => setWipeClearAll(e.target.checked)} />
                            {ar ? "مسح كامل النحاس" : "Wipe All"}
                          </label>
                        </>
                      )}
                      {canvasMode === "edit_copper" && (
                        <span style={{ fontSize: 11.5 }}>{ar ? "انقر لحذف/استعادة · Ctrl+Click لتعريض +0.3mm" : "Click toggle · Ctrl+Click widen +0.3mm"}</span>
                      )}
                    </div>
                  )}

                  {canvasMode === "scissors_cut" && (
                    <div className="floating-hud hud-context-pill">
                      <span>{ar ? "اسحب خطاً لقص المسارات · فتحة القص:" : "Drag across paths to cut · Gap:"}</span>
                      <input type="number" step="0.2" value={scissorsGap} onChange={(e) => setScissorsGap(Number(e.target.value) || 1.0)} style={{ width: 60, padding: "3px 6px" }} />
                      <span style={{ fontSize: 11 }}>mm</span>
                    </div>
                  )}
                  {canvasMode === "edit_drills" && (
                    <div className="floating-hud hud-context-pill">
                      <span>{ar ? "انقر على ثقب لحذفه · Ctrl+Click لإضافة ثقب بقطر:" : "Click hole to delete · Ctrl+Click to add drill:"}</span>
                      <input type="number" step="0.1" value={customDrillDia} onChange={(e) => setCustomDrillDia(Number(e.target.value) || 1.0)} style={{ width: 62, padding: "3px 6px" }} />
                      <span style={{ fontSize: 11 }}>mm</span>
                    </div>
                  )}
                  {canvasMode === "move_board" && (
                    <div className="floating-hud hud-context-pill">
                      <span>{ar ? "اسحب اللوحة بالماوس" : "Drag board freely"}</span>
                      <span className="dock-sep" />
                      <button className="btn btn-primary btn-sm" onClick={handleCloneWholeBoard}>
                        <Copy size={12} /> {ar ? "نسخ ولصق نسخة جديدة (+1)" : "Duplicate Board (+1)"}
                      </button>
                      {(copperEdits.board_clones?.length ?? 0) > 0 && (
                        <button className="btn btn-danger btn-sm" onClick={() => updateConfig({ ...config, staging: { ...config.staging, copper_edits: { ...copperEdits, board_clones: [] } } }, true)}>
                          {ar ? `حذف النسخ (${copperEdits.board_clones!.length})` : `Clear (${copperEdits.board_clones!.length})`}
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}

              {/* Bottom-Center Floating Tool Dock (Figma / Shapr3D Style) */}
              <div className="floating-hud hud-bottom-dock">
                <button className={`dock-btn ${!view3D && canvasMode === "select_block" ? "active" : ""}`} onClick={() => { setView3D(false); setCanvasMode("select_block"); }} title={ar ? "تحديد ونسخ/لصق المسارات (Ctrl+C/V)" : "Select & Copy/Paste"}>
                  <MousePointer2 size={14} /> {ar ? "تحديد" : "Select"}
                </button>
                <button className={`dock-btn ${!view3D && canvasMode === "move_board" ? "active" : ""}`} onClick={() => { setView3D(false); setCanvasMode("move_board"); }} title={ar ? "تحريك ونسخ اللوحة" : "Move & Duplicate Board"}>
                  <Move size={14} /> {ar ? "تحريك ونسخ" : "Move/Copy"}
                </button>
                <span className="dock-sep" />
                <button className={`dock-btn ${!view3D && (canvasMode === "draw_trace" || canvasMode === "add_pad" || canvasMode === "add_zone") ? "active" : ""}`} onClick={() => { setView3D(false); setCanvasMode("draw_trace"); }} title={ar ? "إضافة نحاس: مسار / بادة / منطقة" : "Add Copper (Trace / Pad / Zone)"}>
                  <PenTool size={14} /> {ar ? "إضافة نحاس" : "Add Copper"}
                </button>
                <button className={`dock-btn ${!view3D && (canvasMode === "eraser_brush" || canvasMode === "wipe_copper" || canvasMode === "edit_copper") ? "danger-active" : ""}`} onClick={() => { setView3D(false); setCanvasMode("eraser_brush"); }} title={ar ? "ممحاة فرشاة حرة أو تفريغ منطقة نحاس" : "Eraser Brush / Wipe Copper"}>
                  <Eraser size={14} /> {ar ? "مسح نحاس" : "Erase"}
                </button>
                <button className={`dock-btn ${!view3D && canvasMode === "scissors_cut" ? "danger-active" : ""}`} onClick={() => { setView3D(false); setCanvasMode("scissors_cut"); }} title={ar ? "قص وفصل مسار بالمقص" : "Scissors Cut"}>
                  <Scissors size={14} /> {ar ? "مقص" : "Cut"}
                </button>
                <span className="dock-sep" />
                <button className={`dock-btn ${!view3D && canvasMode === "edit_drills" ? "active" : ""}`} onClick={() => { setView3D(false); setCanvasMode("edit_drills"); }} title={ar ? "تعديل وحذف وإضافة الثقوب" : "Edit Drills"}>
                  <CircleDot size={14} /> {ar ? "ثقوب" : "Drills"}
                </button>
                <button className={`dock-btn ${!view3D && canvasMode === "add_tab" ? "active" : ""}`} onClick={() => { setView3D(false); setCanvasMode("add_tab"); }} title={ar ? "إضافة أو حذف جسور التثبيت Tab" : "Holding Tabs"}>
                  {ar ? "جسور" : "Tabs"}
                </button>
                <button className={`dock-btn ${!view3D && canvasMode === "pick_test_hole" ? "active" : ""}`} onClick={() => { setView3D(false); setCanvasMode("pick_test_hole"); }} title="تحديد ثقب الاختبار Stage_00">
                  <Crosshair size={14} /> Stage 0
                </button>
                <button className={`dock-btn ${!view3D && canvasMode === "ruler" ? "active" : ""}`} onClick={() => { setView3D(false); setCanvasMode("ruler"); }} title={ar ? "مسطرة قياس" : "Ruler"}>
                  <Ruler size={14} /> {ar ? "مسطرة" : "Ruler"}
                </button>
                <span className="dock-sep" />
                <button
                  className={`dock-btn ${simPlaying ? "active" : ""}`}
                  onClick={() => { setView3D(false); setSimPlaying((v) => !v); }}
                  title={ar ? "تشغيل محاكاة الحفر الحية" : "Simulate Milling"}
                >
                  {simPlaying ? <Pause size={14} /> : <Play size={14} />} {simPlaying ? (ar ? "إيقاف" : "Stop") : ar ? "محاكاة" : "Sim"}
                </button>
              </div>
            </>
          )}

          {/* Slide-Over Files & Workshop Report Drawer (Zero Permanent Clutter!) */}
          {filesDrawerOpen && projectId && result && (
            <div className="files-drawer">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontWeight: 600, fontSize: 14 }}>
                  {ar ? `ملفات المشروع (${result.generated_files.length})` : `Generated Files (${result.generated_files.length})`}
                </span>
                <button className="btn btn-ghost btn-sm" onClick={() => setFilesDrawerOpen(false)}><X size={15} /></button>
              </div>

              <div style={{ display: "flex", gap: 6 }}>
                <button className="btn btn-primary btn-sm" style={{ flex: 1 }} onClick={() => downloadProjectZip(projectId).catch((e) => notify(e.message))}>
                  <Download size={13} /> {ar ? "تحميل GCODE_READY.zip" : "Download ZIP"}
                </button>
                {result.generated_files.includes("PCB_Workshop_Report.html") && (
                  <button className="btn btn-sm" onClick={() => handleOpenInspector("PCB_Workshop_Report.html")}>
                    <FileText size={13} /> {ar ? "التقرير الهندسي" : "Report"}
                  </button>
                )}
              </div>

              {runtimeMode === "local_server" && (
                <button className="btn btn-sm" onClick={handleExportFolder}>
                  <FolderOpen size={13} /> {ar ? "حفظ مباشر بمجلد على الجهاز" : "Export to Local Folder"}
                </button>
              )}

              <div style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: 5 }}>
                {result.generated_files.map((fname) => (
                  <button key={fname} className="file-row" onClick={() => handleOpenInspector(fname)}>
                    {fname.endsWith(".html") ? (
                      <FileText size={14} color="var(--ok)" style={{ flexShrink: 0 }} />
                    ) : (
                      <FileCode2 size={14} color="var(--accent)" style={{ flexShrink: 0 }} />
                    )}
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{fname}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Subtle Toast */}
          {toast && (
            <div className="studio-toast">
              <span className="status-dot" style={{ background: "var(--accent)" }} />
              <span>{toast}</span>
            </div>
          )}
        </main>
      </div>

      {/* Live G-Code Inspector Modal */}
      {inspectFile && (
        <GcodeInspectorModal
          fileName={inspectFile.name}
          initialContent={inspectFile.content}
          onClose={() => setInspectFile(null)}
          onSaveEdited={(fname, updated) => {
            if (projectId) saveEditedGeneratedFile(projectId, fname, updated);
            notify(`تم حفظ التعديل على ${fname}`);
          }}
        />
      )}

      {/* Printable Engineering Workshop Report Modal */}
      {reportHtml && (
        <div className="modal-backdrop" onClick={() => setReportHtml(null)}>
          <div
            className="card"
            style={{ width: "min(1040px, 95vw)", height: "min(820px, 92vh)", display: "flex", flexDirection: "column", gap: 10, background: "var(--bg-surface)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontWeight: 600, fontSize: 14, color: "var(--accent)" }}>
                {ar ? "التقرير الهندسي ودليل التشغيل القابل للطباعة" : "Printable CNC Workshop Report"}
              </span>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  className="btn btn-primary btn-sm"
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
                  <Download size={13} /> HTML / PDF
                </button>
                <button className="btn btn-sm" onClick={() => setReportHtml(null)}>
                  <X size={14} /> {ar ? "إغلاق" : "Close"}
                </button>
              </div>
            </div>
            <iframe
              title="PCB Workshop Report"
              srcDoc={reportHtml}
              style={{ flex: 1, border: "1px solid var(--border-subtle)", borderRadius: 8, background: "#fff" }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
