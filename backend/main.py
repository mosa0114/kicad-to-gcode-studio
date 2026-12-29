"""KiCad-to-GCode Studio FastAPI Main Server + bCNC-style Mobile Web Pendant (/pendant)."""
from __future__ import annotations
from pathlib import Path
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
from backend.api.routes import router

app = FastAPI(title="KiCad-to-GCode Studio (K2G + bCNC)", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(router)


PENDANT_HTML = """<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
<title>K2G Studio — CNC Mobile Pendant</title>
<style>
  body { margin:0; font-family:system-ui,sans-serif; background:#0f172a; color:#f8fafc; padding:14px; }
  h2 { margin:0 0 10px; font-size:18px; color:#38bdf8; display:flex; justify-content:space-between; }
  .card { background:#1e293b; border-radius:12px; padding:12px; margin-bottom:12px; border:1px solid #334155; }
  .pos { display:grid; grid-template-columns:repeat(3,1fr); gap:8px; text-align:center; font-family:monospace; font-size:16px; }
  .pos div { background:#0f172a; padding:8px; border-radius:8px; }
  .grid { display:grid; grid-template-columns:repeat(3,1fr); gap:8px; margin-top:8px; }
  button { padding:14px 8px; border:none; border-radius:10px; font-size:15px; font-weight:700; cursor:pointer; background:#334155; color:#fff; }
  button:active { transform:scale(0.96); }
  .accent { background:#0284c7; }
  .warn { background:#d97706; }
  .danger { background:#dc2626; }
  .ok { background:#16a34a; }
  .steps { display:flex; gap:6px; margin-bottom:10px; }
  .steps button { flex:1; padding:8px; font-size:13px; }
  .steps button.active { background:#38bdf8; color:#0f172a; }
</style>
</head>
<body>
  <h2><span>K2G Mobile Pendant</span><span id="state">Offline</span></h2>
  <div class="card pos">
    <div>X<br><b id="px">0.00</b></div>
    <div>Y<br><b id="py">0.00</b></div>
    <div>Z<br><b id="pz">0.00</b></div>
  </div>
  <div class="card">
    <div class="steps" id="steps">
      <button onclick="setStep(0.1,this)">0.1mm</button>
      <button onclick="setStep(1,this)" class="active">1mm</button>
      <button onclick="setStep(5,this)">5mm</button>
      <button onclick="setStep(10,this)">10mm</button>
    </div>
    <div class="grid">
      <button onclick="jog(0,0,step)" class="accent">Z+</button>
      <button onclick="jog(0,step,0)" class="accent">Y+</button>
      <button onclick="jog(0,0,-step)" class="warn">Z-</button>
      <button onclick="jog(-step,0,0)" class="accent">X-</button>
      <button onclick="cmd('G92 X0 Y0')" class="ok">Zero XY</button>
      <button onclick="jog(step,0,0)" class="accent">X+</button>
      <button onclick="cmd('G92 Z0')">Zero Z</button>
      <button onclick="jog(0,-step,0)" class="accent">Y-</button>
      <button onclick="cmd('G91\\nG38.2 Z-15 F25\\nG92 Z0\\nG0 Z5\\nG90')">Z-Probe</button>
    </div>
  </div>
  <div class="card grid">
    <button onclick="rt('resume')" class="ok">Resume</button>
    <button onclick="rt('hold')" class="warn">Pause</button>
    <button onclick="rt('estop')" class="danger">E-STOP</button>
  </div>
<script>
let step = 1;
function setStep(s, el){ step = s; document.querySelectorAll('#steps button').forEach(b=>b.classList.remove('active')); el.classList.add('active'); }
async function jog(dx,dy,dz){ await fetch('/api/grbl/jog',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({dx,dy,dz,feed:600})}); }
async function cmd(c){ await fetch('/api/grbl/command',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({command:c})}); }
async function rt(a){ await fetch('/api/grbl/realtime/'+a,{method:'POST'}); }
setInterval(async()=>{
  try {
    const r = await (await fetch('/api/grbl/status')).json();
    document.getElementById('state').textContent = r.status.state || 'Offline';
    const w = r.status.wpos || [0,0,0];
    document.getElementById('px').textContent = w[0].toFixed(2);
    document.getElementById('py').textContent = w[1].toFixed(2);
    document.getElementById('pz').textContent = w[2].toFixed(2);
  } catch {}
}, 800);
</script>
</body>
</html>"""


@app.get("/pendant", response_class=HTMLResponse)
def mobile_pendant() -> HTMLResponse:
    """bCNC-style lightweight smartphone/tablet CNC jog & control pendant."""
    return HTMLResponse(content=PENDANT_HTML)


# Mount built React frontend if present
_FRONTEND_DIST = Path(__file__).resolve().parent.parent / "frontend" / "dist"
if _FRONTEND_DIST.is_dir():
    app.mount("/", StaticFiles(directory=str(_FRONTEND_DIST), html=True), name="frontend")
