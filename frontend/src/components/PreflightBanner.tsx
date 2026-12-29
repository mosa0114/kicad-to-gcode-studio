import React from "react";
import { CheckCircle2, AlertTriangle, Download, FolderOutput, Smartphone } from "lucide-react";
import type { PreflightReport } from "../types/studio";

interface PreflightBannerProps {
  projectId: string | null;
  preflight: PreflightReport | null;
  loading: boolean;
  onDownloadZip: () => void;
  onExportFolder: () => void;
}

export const PreflightBanner: React.FC<PreflightBannerProps> = ({
  projectId,
  preflight,
  loading,
  onDownloadZip,
  onExportFolder,
}) => {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      {preflight && (
        <>
          <span className={`badge ${preflight.ok ? "badge-ok" : "badge-err"}`}>
            {preflight.ok ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
            {preflight.ok ? "جاهز آمن للـ CNC" : `${preflight.issues.length} تحذير/خطأ`}
          </span>
          {preflight.min_screw_clearance_mm !== null && (
            <span className="badge badge-info">
              أمان البراغي: {preflight.min_screw_clearance_mm.toFixed(1)}mm
            </span>
          )}
          {preflight.max_drill_offset_mm !== null && (
            <span className="badge badge-info">
              تطابق الثقوب: {preflight.max_drill_offset_mm.toFixed(3)}mm
            </span>
          )}
          {preflight.perimeter_nets_verified.length > 0 && (
            <span className="badge badge-ok">
              محيط محمي: {preflight.perimeter_nets_verified.join(", ")}
            </span>
          )}
        </>
      )}

      {projectId && (
        <>
          <button className="btn btn-success btn-sm" disabled={loading} onClick={onDownloadZip}>
            <Download size={14} /> تحميل GCODE_READY.zip
          </button>
          <button className="btn btn-primary btn-sm" disabled={loading} onClick={onExportFolder}>
            <FolderOutput size={14} /> حفظ بمجلد مباشر
          </button>
        </>
      )}

      <a className="btn btn-sm" href="/pendant" target="_blank" rel="noreferrer" title="bCNC Mobile Pendant">
        <Smartphone size={14} /> Pendant الموبايل
      </a>
    </div>
  );
};
