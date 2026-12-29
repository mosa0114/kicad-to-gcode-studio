import React, { useRef, useState } from "react";
import {
  Zap,
  Crosshair,
  Compass,
  ScanLine,
  Square,
  Download,
  Upload,
  CheckCircle2,
  AlertTriangle,
  CircleDot,
  Sparkles,
  SquareDashedBottomCode,
} from "lucide-react";
import type { CoordinatePlan, HeightMapGrid, JobConfig, OriginCorner } from "../types/studio";
import type { GrblStatusSnapshot } from "../engine/webSerialGrbl";
import { webSerialGrbl } from "../engine/webSerialGrbl";
import {
  formatBcncProbeFile,
  runLiveAutolevelScan,
  runProbeBoardAngle,
  runProbeCopperCorner,
  runProbeEdge,
  runProbeHoleCenter,
  runProbeZZero,
  runTraceBoardBounds,
  type EdgeDirection,
  type ProbeDriver,
} from "../engine/copperProbe";
import { connectGrbl, fetchProbeGrid, probeGrblCommand, sendGrblCommand } from "../api/client";
import { generateSampleHeightMap, parseBcncProbeText } from "../engine/camMath";

interface CopperProbePanelProps {
  projectId: string | null;
  config: JobConfig;
  plan: CoordinatePlan | null;
  grblStatus: GrblStatusSnapshot;
  heightmap: HeightMapGrid | null;
  onChangeConfig: (next: JobConfig, autoRegen?: boolean) => void;
  onSetHeightmap: (grid: HeightMapGrid | null, nextConfig?: JobConfig) => void;
  onLiveProbePoint: (pt: [number, number] | null) => void;
  onNotify: (msg: string) => void;
}

export const CopperProbePanel: React.FC<CopperProbePanelProps> = ({
  projectId,
  config,
  plan,
  grblStatus,
  heightmap,
  onChangeConfig,
  onSetHeightmap,
  onLiveProbePoint,
  onNotify,
}) => {
  const [plateThickness, setPlateThickness] = useState(0.0); // 0mm = direct copper clip
  const [toolDia, setToolDia] = useState(3.175); // 1/8" shank or V-bit diameter for edge find
  const [probeFeed, setProbeFeed] = useState(25);
  const [maxTravel, setMaxTravel] = useState(12);
  const [corner, setCorner] = useState<OriginCorner>(config.machine.origin);
  const [angleSpan, setAngleSpan] = useState(50);

  const [busy, setBusy] = useState(false);
  const [stepMsg, setStepMsg] = useState("");
  const [scanProgress, setScanProgress] = useState<{ done: number; total: number } | null>(null);
  const [measuredAngle, setMeasuredAngle] = useState<number | null>(null);
  const stopScanRef = useRef(false);
  const probeFileRef = useRef<HTMLInputElement>(null);

  const driver: ProbeDriver = {
    sendCommand: (cmd) => sendGrblCommand(cmd),
    probeAndWait: (cmd) => probeGrblCommand(cmd),
  };

  const ensureConnected = async (): Promise<boolean> => {
    if (grblStatus.connected) return true;
    onNotify("الماكينة غير متصلة — يمكنك الضغط على (تفعيل محاكاة CNC) للتجربة أو الاتصال بـ USB في تبويب GRBL.");
    return false;
  };

  const runRoutine = async (label: string, fn: () => Promise<void>) => {
    if (!(await ensureConnected())) return;
    setBusy(true);
    setStepMsg(label);
    try {
      await fn();
    } catch (e: any) {
      onNotify(`فشل ${label}: ${e.message}`);
      setStepMsg(`خطأ: ${e.message}`);
    } finally {
      setBusy(false);
      onLiveProbePoint(null);
    }
  };

  const handleZZero = () =>
    runRoutine("كشف سطح النحاس Z=0", async () => {
      const res = await runProbeZZero(driver, {
        maxDepthMm: maxTravel,
        feedMmMin: probeFeed,
        plateThicknessMm: plateThickness,
        retractMm: 3.0,
      });
      setStepMsg(`✓ تم لمس النحاس عند Z=${res.wpos[2].toFixed(3)}mm وتصفير Z=${plateThickness.toFixed(2)}mm`);
      onNotify("تم كشف سطح النحاس وتصفير المحور Z بنجاح!");
    });

  const handleEdge = (dir: EdgeDirection) =>
    runRoutine(`كشف حافة النحاس ${dir}`, async () => {
      const res = await runProbeEdge(driver, {
        direction: dir,
        maxTravelMm: maxTravel,
        feedMmMin: probeFeed,
        toolDiameterMm: toolDia,
        retractMm: 2.0,
        zeroAxis: true,
      });
      setStepMsg(`✓ تم كشف الحافة ${dir} عند (${res.wpos[0].toFixed(2)}, ${res.wpos[1].toFixed(2)}) مع تعويض نصف قطر الريشة`);
      onNotify(`تم تحديد حافة اللوح النحاس (${dir}) بنجاح!`);
    });

  const handleCornerAuto = () =>
    runRoutine("كشف زاوية اللوح النحاس (Z→X→Y)", async () => {
      await runProbeCopperCorner(
        driver,
        {
          corner,
          toolDiameterMm: toolDia,
          plateThicknessMm: plateThickness,
          dropDepthMm: 2.5,
          stepOutMm: 6.0,
          feedMmMin: probeFeed,
          safeZMm: 4.0,
        },
        setStepMsg
      );
      onNotify("✓ تم كشف مكان وزاوية اللوح النحاس وتصفير (X=0, Y=0, Z=0)!");
    });

  const handleHoleCenter = () =>
    runRoutine("كشف مركز ثقب التثبيت (bCNC Center)", async () => {
      const res = await runProbeHoleCenter(driver, maxTravel, probeFeed, true, setStepMsg);
      onNotify(`✓ تم إيجاد مركز الثقب (${res.centerX.toFixed(2)}, ${res.centerY.toFixed(2)}) وتصفير XY!`);
    });

  const handleBoardAngle = () =>
    runRoutine("قياس زاوية ميلان اللوح بالـ Pin", async () => {
      const res = await runProbeBoardAngle(driver, angleSpan, "Y+", maxTravel, probeFeed, setStepMsg);
      setMeasuredAngle(res.angleDeg);
      onNotify(`زاوية ميلان اللوح المقاسة = ${res.angleDeg.toFixed(3)}° — يمكنك تطبيقها مباشرة على اللوحة!`);
    });

  const handleTraceBounds = () =>
    runRoutine("تتبع حدود اللوحة على اللوح النحاس (Dry Run)", async () => {
      if (!plan) throw new Error("حمّل لوحة أولاً");
      await runTraceBoardBounds(driver, plan.work_bbox, Math.max(4, config.machine.safe_z_mm), 900);
      setStepMsg("✓ انتهى تتبع حدود اللوحة الأربعة بأمان على ارتفاع Z آمن!");
      onNotify("تم تتبع حدود اللوحة على النحاس بنجاح!");
    });

  const handleLiveAutolevelScan = () =>
    runRoutine("مسح سطح النحاس الحي (bCNC Autolevel)", async () => {
      if (!plan) throw new Error("حمّل لوحة أولاً");
      stopScanRef.current = false;
      const nx = config.autolevel.grid_nx;
      const ny = config.autolevel.grid_ny;
      setScanProgress({ done: 0, total: nx * ny });
      const finalGrid = await runLiveAutolevelScan(
        driver,
        plan.work_bbox,
        nx,
        ny,
        config.autolevel.probe_z_safe_mm,
        config.autolevel.probe_z_min_mm,
        probeFeed,
        () => stopScanRef.current,
        (prog) => {
          setScanProgress({ done: prog.done, total: prog.total });
          onLiveProbePoint(prog.currentXY);
          onSetHeightmap(prog.grid);
          setStepMsg(`مسح النقطة ${prog.done}/${prog.total} عند (${prog.currentXY[0].toFixed(1)}, ${prog.currentXY[1].toFixed(1)})`);
        }
      );
      const nextCfg = { ...config, autolevel: { ...config.autolevel, enabled: true } };
      onSetHeightmap(finalGrid, nextCfg);
      setScanProgress(null);
      setStepMsg(`✓ اكتمل مسح سطح النحاس (${nx}×${ny}) وتم تشويه Z تلقائياً لكل ملفات الـ G-Code!`);
      onNotify("✓ اكتمل المسح الحي للنحاس وتفعيل Autolevel Z-Warp تلقائياً!");
    });

  const handleExportProbeFile = () => {
    if (!heightmap) return;
    const text = formatBcncProbeFile(heightmap);
    const blob = new Blob([text], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "copper_surface.probe";
    a.click();
    URL.revokeObjectURL(url);
    onNotify("تم حفظ ملف copper_surface.probe المتوافق 100% مع bCNC!");
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {/* Live Probe Pin Contact Sensor (Pn:P) */}
      <div
        className="card"
        style={{
          borderColor: grblStatus.probeTriggered ? "var(--ok-border)" : "var(--border-subtle)",
          background: grblStatus.probeTriggered ? "rgba(52, 211, 153, 0.08)" : "var(--bg-elevated)",
        }}
      >
        <div className="card-title">
          <span style={{ display: "flex", alignItems: "center", gap: 5 }}>
            <Zap size={14} color={grblStatus.probeTriggered ? "#4ade80" : "#fbbf24"} />
            حساس سلك كشف النحاس (Probe Pin A5)
          </span>
          <span className={`badge ${grblStatus.probeTriggered ? "badge-ok" : "badge-info"}`}>
            {grblStatus.probeTriggered ? "ملامس للنحاس Pn:P ✓" : "مفتوح (بانتظار اللمس)"}
          </span>
        </div>

        <p style={{ fontSize: 11, color: "#94a3b8", margin: "0 0 8px", lineHeight: 1.45 }}>
          اشبك طرف الـ Probe (المنفذ <code>A5</code>) بلوح النحاس والطرف الآخر بالريشة، ثم المس الريشة بالنحاس للتأكد من تحول المؤشر للأخضر قبل بدء الفحص.
        </p>

        {!grblStatus.connected ? (
          <button
            className="btn btn-primary btn-sm"
            style={{ width: "100%" }}
            onClick={() => connectGrbl("VIRTUAL_CNC").then(() => onNotify("تم تفعيل وضع محاكاة CNC الافتراضية لتجربة كشف النحاس!"))}
          >
            <Sparkles size={13} /> تفعيل محاكاة CNC افتراضية للتجربة الفورية
          </button>
        ) : (
          grblStatus.virtualMode && (
            <button
              className={`btn btn-sm ${grblStatus.probeTriggered ? "btn-success" : ""}`}
              style={{ width: "100%" }}
              onClick={() => webSerialGrbl.setVirtualProbeContact(!grblStatus.probeTriggered)}
            >
              <Zap size={13} /> {grblStatus.probeTriggered ? "فصل تلامس سلك النحاس (محاكاة)" : "اختبار لمس سلك النحاس Pn:P (محاكاة)"}
            </button>
          )
        )}
      </div>

      {/* Probe Calibration Settings */}
      <div className="card">
        <div className="card-title"><span>إعدادات مجس النحاس (Probe Settings)</span></div>
        <div className="field-row">
          <label className="field">سُمك لوح التلامس (0 = نحاس مباشر)
            <input type="number" step="0.1" value={plateThickness} onChange={(e) => setPlateThickness(Number(e.target.value) || 0)} />
          </label>
          <label className="field">قطر الريشة/المجس (mm)
            <input type="number" step="0.05" value={toolDia} onChange={(e) => setToolDia(Number(e.target.value) || 0)} />
          </label>
        </div>
        <div className="field-row">
          <label className="field">سرعة الفحص Feed (mm/min)
            <input type="number" step="5" value={probeFeed} onChange={(e) => setProbeFeed(Number(e.target.value) || 25)} />
          </label>
          <label className="field">أقصى مسافة بحث (mm)
            <input type="number" step="1" value={maxTravel} onChange={(e) => setMaxTravel(Number(e.target.value) || 10)} />
          </label>
        </div>
      </div>

      {/* 1. Z-Zero & Edge/Corner Copper Finder */}
      <div className="card">
        <div className="card-title"><span>كشف مكان وزاوية اللوح النحاس بالـ Pin</span></div>

        <button className="btn btn-success" style={{ width: "100%", marginBottom: 8 }} disabled={busy} onClick={handleZZero}>
          <Crosshair size={14} /> كشف سطح النحاس وتصفير (Z = {plateThickness.toFixed(2)}mm)
        </button>

        <div style={{ fontSize: 11, color: "#94a3b8", marginBottom: 4 }}>كشف حافة واحدة (مع تعويض قطر الريشة):</div>
        <div dir="ltr" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 4, marginBottom: 8 }}>
          {(["X-", "X+", "Y-", "Y+"] as EdgeDirection[]).map((dir) => (
            <button key={dir} className="btn btn-sm" disabled={busy} onClick={() => handleEdge(dir)}>
              Edge {dir}
            </button>
          ))}
        </div>

        <div className="field-row" style={{ alignItems: "flex-end", marginBottom: 6 }}>
          <label className="field">الزاوية المستهدفة للوح النحاس
            <select value={corner} onChange={(e) => setCorner(e.target.value as OriginCorner)}>
              <option value="bottom_right">أسفل-يمين (CNC 3018)</option>
              <option value="bottom_left">أسفل-يسار</option>
              <option value="top_right">أعلى-يمين</option>
              <option value="top_left">أعلى-يسار</option>
            </select>
          </label>
          <button className="btn btn-primary btn-sm" disabled={busy} onClick={handleCornerAuto}>
            <Compass size={13} /> كشف زاوية تلقائي (Z→X→Y)
          </button>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5 }}>
          <button className="btn btn-sm" disabled={busy} onClick={handleHoleCenter}>
            <CircleDot size={13} /> كشف مركز ثقب
          </button>
          <button className="btn btn-warn btn-sm" disabled={busy || !plan} onClick={handleTraceBounds}>
            <SquareDashedBottomCode size={13} /> تتبع حدود اللوحة
          </button>
        </div>
      </div>

      {/* 2. Copper Edge Angle Auto-Orient */}
      <div className="card">
        <div className="card-title"><span>قياس زاوية ميلان اللوح النحاس تلقائياً</span></div>
        <div className="field-row" style={{ alignItems: "flex-end" }}>
          <label className="field">المسافة بين النقطتين (mm)
            <input type="number" step="5" value={angleSpan} onChange={(e) => setAngleSpan(Number(e.target.value) || 50)} />
          </label>
          <button className="btn btn-sm" disabled={busy} onClick={handleBoardAngle}>
            قياس ميلان الحافة
          </button>
        </div>
        {measuredAngle !== null && (
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12, color: "var(--text-primary)", background: "var(--bg-input)", padding: "8px 10px", borderRadius: 8 }}>
            <span dir="ltr">Angle: <b>{measuredAngle.toFixed(3)}°</b></span>
            <button
              className="btn btn-primary btn-sm"
              onClick={() => {
                const pl = config.placement || { rotation_deg: 0, mirror_x: false, mirror_y: false, anchor: "center_screws", custom_x_mm: -210, custom_y_mm: 40 };
                onChangeConfig({ ...config, placement: { ...pl, rotation_deg: Number((pl.rotation_deg + measuredAngle).toFixed(2)) } }, true);
                onNotify(`تم تدوير اللوحة تلقائياً بمقدار ${measuredAngle.toFixed(2)}° لمطابقة ميلان النحاس!`);
              }}
            >
              تطبيق الزاوية على اللوحة
            </button>
          </div>
        )}
      </div>

      {/* 3. LIVE Copper Surface Autolevel Scan (bCNC Autolevel) */}
      <div className="card">
        <div className="card-title">
          <span>مسح سطح النحاس الحي (bCNC Autolevel)</span>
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

        <div style={{ display: "flex", gap: 5, marginBottom: 6 }}>
          <button className="btn btn-primary btn-sm" style={{ flex: 1 }} disabled={busy || !plan} onClick={handleLiveAutolevelScan}>
            <ScanLine size={13} /> {scanProgress ? `مسح ${scanProgress.done}/${scanProgress.total}...` : "بدء المسح الحي بالـ Pin الآن"}
          </button>
          {scanProgress && (
            <button className="btn btn-danger btn-sm" onClick={() => { stopScanRef.current = true; }}>
              <Square size={12} /> إيقاف
            </button>
          )}
        </div>

        {scanProgress && (
          <div style={{ background: "#020617", borderRadius: 6, height: 8, overflow: "hidden", marginBottom: 6 }}>
            <div style={{ width: `${(scanProgress.done / Math.max(1, scanProgress.total)) * 100}%`, height: "100%", background: "#22c55e", transition: "width 0.15s" }} />
          </div>
        )}

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5 }}>
          <button className="btn btn-sm" onClick={() => probeFileRef.current?.click()}>
            <Upload size={12} /> رفع .probe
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
                onSetHeightmap(grid, { ...config, autolevel: { ...config.autolevel, enabled: true } });
                onNotify(`تم تحميل خريطة السطح (${grid.x_coords.length}×${grid.y_coords.length}) وتفعيل Z-Warp!`);
              } catch (err: any) {
                onNotify(err.message);
              }
            }}
          />
          <button className="btn btn-sm" disabled={!heightmap} onClick={handleExportProbeFile}>
            <Download size={12} /> حفظ .probe
          </button>
          <button
            className="btn btn-sm"
            disabled={!projectId}
            onClick={async () => {
              if (!projectId) return;
              const res = await fetchProbeGrid(projectId);
              const blob = new Blob([res.gcode], { type: "text/plain" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = "Autolevel_ZProbe_Grid.nc";
              a.click();
              URL.revokeObjectURL(url);
              onNotify("تم تنزيل ملف مسح Z-Probe Grid (.nc)");
            }}
          >
            تصدير Grid .nc
          </button>
          <button
            className="btn btn-sm"
            disabled={!plan}
            onClick={() => {
              if (!plan) return;
              const sample = generateSampleHeightMap(plan.work_bbox, config.autolevel.grid_nx, config.autolevel.grid_ny);
              onSetHeightmap(sample, { ...config, autolevel: { ...config.autolevel, enabled: true } });
              onNotify("تم توليد خريطة ارتفاع تجريبية وتفعيل Heatmap + Z-Warp!");
            }}
          >
            <Sparkles size={12} /> تجربة Heatmap
          </button>
        </div>

        {heightmap && (
          <div style={{ fontSize: 11, color: "#4ade80", display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 6 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <CheckCircle2 size={12} /> خريطة سطح نشطة ({heightmap.x_coords.length}×{heightmap.y_coords.length})
            </span>
            <button className="btn btn-sm" onClick={() => onSetHeightmap(null, { ...config, autolevel: { ...config.autolevel, enabled: false } })}>
              مسح
            </button>
          </div>
        )}
      </div>

      {stepMsg && (
        <div className="card" style={{ borderColor: stepMsg.startsWith("خطأ") ? "#991b1b" : "#0369a1", fontSize: 11, color: stepMsg.startsWith("خطأ") ? "#fca5a5" : "#bae6fd", display: "flex", alignItems: "center", gap: 6 }}>
          {stepMsg.startsWith("خطأ") ? <AlertTriangle size={14} /> : <CheckCircle2 size={14} />}
          <span>{stepMsg}</span>
        </div>
      )}
    </div>
  );
};
