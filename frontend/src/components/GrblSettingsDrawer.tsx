import React, { useState } from "react";
import { Settings2, Send } from "lucide-react";
import { sendGrblCommand } from "../api/client";

const GRBL_PARAMS = [
  { code: "$100", label: "X Steps/mm (دقة محور X)", defaultVal: "800.000" },
  { code: "$101", label: "Y Steps/mm (دقة محور Y)", defaultVal: "800.000" },
  { code: "$102", label: "Z Steps/mm (دقة محور Z)", defaultVal: "800.000" },
  { code: "$110", label: "X Max Rate mm/min", defaultVal: "1000.000" },
  { code: "$111", label: "Y Max Rate mm/min", defaultVal: "1000.000" },
  { code: "$112", label: "Z Max Rate mm/min", defaultVal: "500.000" },
  { code: "$130", label: "X Max Travel mm", defaultVal: "300.000" },
  { code: "$131", label: "Y Max Travel mm", defaultVal: "180.000" },
  { code: "$132", label: "Z Max Travel mm", defaultVal: "45.000" },
  { code: "$3", label: "Dir Port Invert Mask (عكس اتجاه المحاور)", defaultVal: "0" },
  { code: "$20", label: "Soft Limits (0/1 حدود برمجية)", defaultVal: "0" },
  { code: "$21", label: "Hard Limits (0/1 مفاتيح نهاية الشوط)", defaultVal: "0" },
  { code: "$22", label: "Homing Cycle (0/1 تفعيل الهوم)", defaultVal: "0" },
];

export const GrblSettingsPanel: React.FC<{ onNotify: (msg: string) => void }> = ({ onNotify }) => {
  const [open, setOpen] = useState(false);
  const [vals, setVals] = useState<Record<string, string>>(
    Object.fromEntries(GRBL_PARAMS.map((p) => [p.code, p.defaultVal]))
  );

  const pushParam = async (code: string) => {
    try {
      await sendGrblCommand(`${code}=${vals[code]}`);
      onNotify(`تم إرسال ${code}=${vals[code]} إلى لوحة GRBL`);
    } catch (e: any) {
      onNotify(`فشل الإرسال: ${e.message}`);
    }
  };

  return (
    <div className="card">
      <div className="card-title" style={{ cursor: "pointer" }} onClick={() => setOpen((v) => !v)}>
        <span style={{ display: "flex", alignItems: "center", gap: 5 }}>
          <Settings2 size={13} /> محرر إعدادات GRBL ($$ EEPROM — bCNC)
        </span>
        <span style={{ fontSize: 10 }}>{open ? "▲ إخفاء" : "▼ فتح"}</span>
      </div>
      {open && (
        <div style={{ display: "flex", flexDirection: "column", gap: 5, marginTop: 6 }}>
          <button
            className="btn btn-sm"
            onClick={() => sendGrblCommand("$$").then(() => onNotify("تم طلب قراءة إعدادات $$ من الماكينة")).catch((e) => onNotify(e.message))}
          >
            قراءة كل إعدادات الماكينة ($$)
          </button>
          {GRBL_PARAMS.map((p) => (
            <div key={p.code} style={{ display: "grid", gridTemplateColumns: "1fr 78px 34px", gap: 4, alignItems: "center", fontSize: 10 }}>
              <span title={p.label} style={{ color: "#cbd5e1" }}>
                <b style={{ color: "#38bdf8" }}>{p.code}</b> {p.label}
              </span>
              <input
                type="text"
                dir="ltr"
                value={vals[p.code]}
                onChange={(e) => setVals({ ...vals, [p.code]: e.target.value })}
                style={{ padding: "3px 5px", fontSize: 11, fontFamily: "monospace" }}
              />
              <button className="btn btn-primary btn-sm" title={`إرسال ${p.code}`} onClick={() => pushParam(p.code)}>
                <Send size={11} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
