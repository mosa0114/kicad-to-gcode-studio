/**
 * Professional Printable Engineering & CNC Workshop Dossier Generator (HTML Report)
 * Bundles into GCODE_READY.zip and opens in one click for workshop printing / sign-off!
 */

import type { GenerateResponse, JobConfig } from "../types/studio";
import { calcMultiPassTrenchWidth, calcVbitEffectiveWidth, estimateGcodeStats, formatDuration } from "./camMath";

export function generateWorkshopReportHtml(
  res: GenerateResponse,
  cfg: JobConfig,
  files: Record<string, string>
): string {
  const wEff = calcVbitEffectiveWidth(
    cfg.milling.vbit_tip_mm ?? 0.1,
    cfg.milling.vbit_angle_deg ?? 30,
    cfg.milling.z_work_mm
  );
  const trench = calcMultiPassTrenchWidth(
    Math.max(wEff, cfg.milling.mill_diameter_mm),
    cfg.milling.passes ?? 1,
    cfg.milling.overlap_pct ?? 20
  );

  const fileRows = Object.entries(files)
    .filter(([k]) => k.endsWith(".nc"))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, txt]) => {
      const st = estimateGcodeStats(txt);
      return `<tr>
        <td style="font-family:monospace;direction:ltr">${name}</td>
        <td>${st.lines}</td>
        <td>${st.cut_mm.toFixed(1)} mm</td>
        <td>${st.rapid_mm.toFixed(1)} mm</td>
        <td>${st.plunges}</td>
        <td><b>${formatDuration(st.estimated_seconds)}</b></td>
      </tr>`;
    })
    .join("\n");

  const issueRows =
    res.preflight.issues.length === 0
      ? `<div class="ok">✓ جميع فحوصات الأمان للماكينة ناجحة بدون أي أخطاء (GRBL 1.1 Ready).</div>`
      : res.preflight.issues
          .map(
            (i) =>
              `<div class="${i.severity === "error" ? "err" : "warn"}">• [${i.code}] ${i.message}</div>`
          )
          .join("\n");

  const [wx0, wy0, wx1, wy1] = res.plan.work_bbox;

  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8" />
  <title>PCB CNC Workshop Report — ${res.board.file_name}</title>
  <style>
    body { font-family: "Segoe UI", Tahoma, sans-serif; background: #f8fafc; color: #0f172a; margin: 24px; line-height: 1.5; }
    .header { display: flex; justify-content: space-between; align-items: center; border-bottom: 3px solid #0284c7; padding-bottom: 12px; margin-bottom: 18px; }
    h1 { margin: 0; font-size: 20px; color: #0369a1; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 18px; }
    .box { background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; padding: 12px; }
    .box h3 { margin: 0 0 6px; font-size: 13px; color: #0284c7; }
    .mono { font-family: Consolas, monospace; direction: ltr; text-align: left; font-size: 12px; }
    table { width: 100%; border-collapse: collapse; background: #fff; margin-bottom: 18px; font-size: 12px; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: right; }
    th { background: #e0f2fe; color: #0369a1; }
    .ok { background: #dcfce7; color: #166534; padding: 8px 12px; border-radius: 6px; font-weight: bold; }
    .warn { background: #fef9c3; color: #854d0e; padding: 6px 10px; border-radius: 6px; margin-bottom: 4px; }
    .err { background: #fee2e2; color: #991b1b; padding: 6px 10px; border-radius: 6px; margin-bottom: 4px; }
    .checklist li { margin-bottom: 5px; }
    @media print { body { margin: 8px; background: #fff; } }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <h1>تقرير هندسي ودليل تشغيل CNC — KiCad-to-GCode Studio v5.0</h1>
      <div class="mono">${res.board.file_name} | Generated: ${new Date().toISOString().slice(0, 19).replace("T", " ")}</div>
    </div>
    <button onclick="window.print()" style="padding:8px 16px;background:#0284c7;color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:bold">طباعة / PDF</button>
  </div>

  <div class="grid">
    <div class="box">
      <h3>1. أبعاد اللوحة والموضع</h3>
      <div class="mono">
        Board: ${res.board.width_mm.toFixed(2)} x ${res.board.height_mm.toFixed(2)} mm<br/>
        Panel: ${cfg.panel.rows}x${cfg.panel.cols} (Gap ${cfg.panel.gap_mm}mm)<br/>
        Rotation: ${cfg.placement?.rotation_deg ?? 0}° | Mirror X/Y: ${cfg.placement?.mirror_x ? "Y" : "N"}/${cfg.placement?.mirror_y ? "Y" : "N"}<br/>
        X Bounds: [${wx0.toFixed(2)}, ${wx1.toFixed(2)}]<br/>
        Y Bounds: [${wy0.toFixed(2)}, ${wy1.toFixed(2)}]<br/>
        Flip Axis: X = ${res.plan.flip_axis_x.toFixed(2)} mm
      </div>
    </div>
    <div class="box">
      <h3>2. إعدادات الحفر والريش</h3>
      <div class="mono">
        V-Bit: ${cfg.milling.vbit_angle_deg}° / Tip ${cfg.milling.vbit_tip_mm}mm<br/>
        Cut Depth Z: ${cfg.milling.z_work_mm} mm (DeepCut: ${cfg.milling.deepcut_z_mm} mm)<br/>
        W_eff: ${wEff.toFixed(3)} mm | Passes: ${cfg.milling.passes} (Trench: ${trench.toFixed(3)} mm)<br/>
        NCC Rub-Out: ${cfg.milling.ncc_clearing?.enabled ? `ON (${cfg.milling.ncc_clearing.tool_diameter_mm}mm)` : "OFF"}<br/>
        Autolevel Z-Warp: ${cfg.autolevel.enabled ? "ENABLED" : "OFF"}<br/>
        Cutout: ${cfg.cutout.tool_diameter_mm}mm EndMill (${cfg.cutout.passes} passes to ${cfg.cutout.final_z_mm}mm)
      </div>
    </div>
    <div class="box">
      <h3>3. فحص الأمان والجودة</h3>
      <div class="mono">
        Machine: ${cfg.machine.name}<br/>
        WCS: ${cfg.machine.wcs} | Origin: ${cfg.machine.origin}<br/>
        Screw Clearance: ${res.plan.min_screw_clearance_mm.toFixed(1)} mm<br/>
        Drills Total: ${res.preview.drill_points_face1.length} holes<br/>
        Perimeter Nets: ${res.preflight.perimeter_nets_verified.join(", ") || "N/A"}<br/>
        Clearance Alerts: ${res.preview.clearance_problems?.length ?? 0}
      </div>
    </div>
  </div>

  <h3>نتائج فحص الأمان (Pre-Flight Audit)</h3>
  <div style="margin-bottom:16px">${issueRows}</div>

  <h3>جدول ملفات الـ G-Code وأوقات التشغيل التقديرية</h3>
  <table>
    <thead>
      <tr><th>اسم الملف</th><th>الأسطر</th><th>مسافة القطع</th><th>حركة سريعة G0</th><th>النزولات</th><th>الوقت التقديري</th></tr>
    </thead>
    <tbody>${fileRows}</tbody>
  </table>

  <div class="box">
    <h3>دليل خطوات التشغيل الآمن على الماكينة (CNC Operator Checklist)</h3>
    <ol class="checklist">
      <li>ثبّت لوح النحاس بإحكام، اشبك سلك الـ <b>Probe Pin (A5)</b> وتأكد من إضاءة مؤشر <code>Pn:P ✓</code>.</li>
      <li>نفّذ <b>كشف زاوية اللوح (Z→X→Y)</b> أو صفّر سطح النحاس <code>Z=0</code> عند نقطة الأصل <code>${cfg.machine.origin}</code>.</li>
      <li>اضغط <b>تتبع حدود اللوحة (Trace Box)</b> للتأكد من أن اللوحة داخل النحاس وبعيدة عن البراغي بمسافة <code>${res.plan.min_screw_clearance_mm.toFixed(1)}mm</code>.</li>
      <li>شغّل <b>المسح الحي لسطح النحاس (Live Autolevel Scan)</b> لتعويض ميلان ألواح FR4 تلقائياً.</li>
      <li>ابدأ بملف <code>01_Face1_Bottom_Copper_Isolation.nc</code> بريشة V-Bit، ثم <code>Stage_00</code> للتحقق من تطابق الثقب، ثم ملفات التثقيب حسب القطر، ثم القص النهائي <code>04_Board_Cutout</code>.</li>
    </ol>
  </div>
</body>
</html>`;
}
