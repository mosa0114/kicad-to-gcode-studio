import React, { useEffect, useMemo, useState } from "react";
import { X, Download, Save, CheckCircle2, AlertTriangle } from "lucide-react";
import { estimateGcodeStats, formatDuration } from "../engine/camMath";

interface GcodeInspectorModalProps {
  fileName: string;
  initialContent: string;
  onClose: () => void;
  onSaveEdited: (fileName: string, updatedContent: string) => void;
}

export const GcodeInspectorModal: React.FC<GcodeInspectorModalProps> = ({
  fileName,
  initialContent,
  onClose,
  onSaveEdited,
}) => {
  const [content, setContent] = useState(initialContent);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const stats = useMemo(() => estimateGcodeStats(content), [content]);

  const safetyErrors = useMemo(() => {
    const errs: string[] = [];
    if (/\bM0*6\b/.test(content)) errs.push("يحتوي على أمر M6 غير مدعوم في GRBL 1.1");
    if (/G0*4\s+P0(\.0*)?\b/.test(content)) errs.push("يحتوي على G04 P0");
    if (content.includes("NaN") || content.includes("Infinity")) errs.push("يحتوي على قيم غير رقمية NaN/Infinity");
    for (const l of content.split("\n")) {
      if ((l.match(/\(/g) || []).length > 1 || (l.match(/\)/g) || []).length > 1) {
        errs.push(`أقواس متداخلة في السطر: ${l.slice(0, 45)}`);
        break;
      }
    }
    return errs;
  }, [content]);

  const handleDownload = () => {
    const blob = new Blob([content], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName.split("/").pop() || fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(2, 6, 23, 0.82)",
        zIndex: 100,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 20,
      }}
      onClick={onClose}
    >
      <div
        className="card"
        style={{ width: "min(960px, 95vw)", height: "min(760px, 90vh)", display: "flex", flexDirection: "column", gap: 10, background: "#0f172a" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <div>
            <div dir="ltr" style={{ fontFamily: "monospace", fontWeight: 800, fontSize: 14, color: "#38bdf8" }}>{fileName}</div>
            <div style={{ fontSize: 11, color: "#94a3b8", display: "flex", gap: 12, marginTop: 3 }} dir="ltr">
              <span>Lines: {stats.lines}</span>
              <span>Cut: {stats.cut_mm} mm</span>
              <span>Rapid: {stats.rapid_mm} mm</span>
              <span>Plunges: {stats.plunges}</span>
              <span>Est. Time: <b>{formatDuration(stats.estimated_seconds)}</b></span>
            </div>
          </div>

          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <span className={`badge ${safetyErrors.length === 0 ? "badge-ok" : "badge-err"}`}>
              {safetyErrors.length === 0 ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />}
              {safetyErrors.length === 0 ? "GRBL 1.1 نظيف 100%" : `${safetyErrors.length} تنبيه`}
            </span>
            <button
              className="btn btn-primary btn-sm"
              onClick={() => {
                onSaveEdited(fileName, content);
                setSavedNotice(true);
                setTimeout(() => setSavedNotice(false), 2000);
              }}
            >
              <Save size={13} /> {savedNotice ? "تم الحفظ ✓" : "حفظ التعديل داخل ZIP"}
            </button>
            <button className="btn btn-success btn-sm" onClick={handleDownload}>
              <Download size={13} /> تنزيل هذا الملف
            </button>
            <button className="btn btn-sm" onClick={onClose} aria-label="إغلاق" title="إغلاق (Esc)"><X size={14} /></button>
          </div>
        </div>

        {safetyErrors.length > 0 && (
          <div style={{ background: "#450a0a", border: "1px solid #991b1b", borderRadius: 6, padding: "6px 10px", fontSize: 11, color: "#fca5a5" }}>
            {safetyErrors.map((e, i) => <div key={i}>• {e}</div>)}
          </div>
        )}

        <textarea
          dir="ltr"
          spellCheck={false}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          style={{
            flex: 1,
            background: "#020617",
            color: "#e2e8f0",
            border: "1px solid #334155",
            borderRadius: 8,
            padding: 12,
            fontFamily: "Consolas, monospace",
            fontSize: 12,
            lineHeight: 1.5,
            resize: "none",
          }}
        />
      </div>
    </div>
  );
};
