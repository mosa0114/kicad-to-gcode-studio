import type { GenerateResponse, JobConfig, MachineProfile, ParsedBoard } from "../types/studio";
import {
  createBrowserProject,
  downloadBrowserZip,
  exportBrowserSubset,
  generateBrowserProbeGrid,
  generateBrowserProject,
  getBuiltInPresets,
  type BrowserProject,
} from "../engine/browserCam";
import { webSerialGrbl, WebSerialGrblController } from "../engine/webSerialGrbl";

let _backendAvailable: boolean | null = null;
let _detectPromise: Promise<"local_server" | "browser_standalone"> | null = null;
const _browserProjects = new Map<string, BrowserProject>();

export async function detectRuntimeMode(): Promise<"local_server" | "browser_standalone"> {
  if (_backendAvailable !== null) {
    return _backendAvailable ? "local_server" : "browser_standalone";
  }
  if (_detectPromise) return _detectPromise;

  _detectPromise = (async () => {
    // On static hosts (GitHub Pages), skip /api/health probe so DevTools has ZERO 404 errors
    if (typeof window !== "undefined" && (window.location.hostname.endsWith("github.io") || window.location.protocol === "file:")) {
      _backendAvailable = false;
      return "browser_standalone";
    }
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 900);
      const res = await fetch("/api/health", { signal: ctrl.signal });
      clearTimeout(t);
      const ct = res.headers.get("content-type") || "";
      _backendAvailable = res.ok && ct.includes("application/json");
    } catch {
      _backendAvailable = false;
    }
    return _backendAvailable ? "local_server" : "browser_standalone";
  })();
  return _detectPromise;
}

export function isLocalServerMode(): boolean {
  return _backendAvailable === true;
}

export async function fetchPresets(): Promise<MachineProfile[]> {
  const mode = await detectRuntimeMode();
  if (mode === "local_server") {
    const res = await fetch("/api/presets");
    if (res.ok) return res.json();
  }
  return getBuiltInPresets();
}

export async function uploadPcbFile(file: File): Promise<{
  project_id: string;
  board: ParsedBoard;
  config: JobConfig;
}> {
  const mode = await detectRuntimeMode();
  if (mode === "local_server") {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch("/api/projects/upload", { method: "POST", body: form });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }
  const rawText = await file.text();
  const proj = createBrowserProject(file.name, rawText);
  _browserProjects.set(proj.id, proj);
  const initial = generateBrowserProject(proj, proj.config);
  return { project_id: proj.id, board: initial.board, config: proj.config };
}

export async function generateProject(projectId: string, config: JobConfig): Promise<GenerateResponse> {
  const bp = _browserProjects.get(projectId);
  if (bp || !isLocalServerMode()) {
    if (!bp) throw new Error("Project not found in browser memory");
    return generateBrowserProject(bp, config);
  }
  const res = await fetch(`/api/projects/${projectId}/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function exportSubset(
  projectId: string,
  payload: {
    mode: "selected" | "resume";
    face: "face1" | "face2";
    block_ids?: number[];
    start_block_index?: number;
    override_z?: number | null;
    title?: string;
  }
): Promise<{ file_name: string; gcode: string }> {
  const bp = _browserProjects.get(projectId);
  if (bp || !isLocalServerMode()) {
    if (!bp) throw new Error("Project not found");
    return exportBrowserSubset(bp, payload);
  }
  const res = await fetch(`/api/projects/${projectId}/export-subset`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function downloadProjectZip(projectId: string): Promise<void> {
  const bp = _browserProjects.get(projectId);
  if (bp || !isLocalServerMode()) {
    if (!bp) throw new Error("Project not found");
    await downloadBrowserZip(bp);
    return;
  }
  window.location.href = `/api/projects/${projectId}/download-zip`;
}

export async function exportToLocalFolder(projectId: string, destinationDir: string): Promise<{ destination: string; files_copied: number }> {
  if (!isLocalServerMode()) {
    throw new Error("الحفظ بمجلد محلي مباشر يتطلب تشغيل launch.ps1؛ على GitHub Pages استخدم زر تحميل GCODE_READY.zip.");
  }
  const res = await fetch(`/api/projects/${projectId}/export-folder`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ destination_dir: destinationDir }),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

export async function fetchProbeGrid(projectId: string): Promise<{ gcode: string }> {
  const bp = _browserProjects.get(projectId);
  if (bp || !isLocalServerMode()) {
    if (!bp) throw new Error("Project not found");
    return { gcode: generateBrowserProbeGrid(bp) };
  }
  const res = await fetch(`/api/projects/${projectId}/probe-grid`, { method: "POST" });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

// --- GRBL 1.1: Automatic Local PySerial OR Browser Web Serial API ---

export async function fetchGrblPorts(): Promise<Array<{ port: string; description: string }>> {
  if (isLocalServerMode()) {
    const res = await fetch("/api/grbl/ports");
    return res.ok ? res.json() : [];
  }
  return WebSerialGrblController.isSupported()
    ? [{ port: "WEBSERIAL", description: "Chrome/Edge USB Serial (Direct from GitHub Pages)" }]
    : [];
}

export async function fetchGrblStatus(): Promise<{ status: any; log: string[] }> {
  if (isLocalServerMode()) {
    const res = await fetch("/api/grbl/status");
    return res.json();
  }
  return {
    status: {
      connected: webSerialGrbl.connected,
      state: webSerialGrbl.state,
      wpos: [0, 0, 0],
      streaming: webSerialGrbl.streaming,
    },
    log: [],
  };
}

export async function connectGrbl(port: string, baudrate = 115200): Promise<any> {
  if (isLocalServerMode()) {
    const res = await fetch("/api/grbl/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ port, baudrate }),
    });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  }
  await webSerialGrbl.connect(baudrate);
  return { connected: true, state: webSerialGrbl.state };
}

export async function disconnectGrbl(): Promise<void> {
  if (isLocalServerMode()) {
    await fetch("/api/grbl/disconnect", { method: "POST" });
    return;
  }
  await webSerialGrbl.disconnect();
}

export async function jogGrbl(dx: number, dy: number, dz: number, feed = 600): Promise<any> {
  if (isLocalServerMode()) {
    const res = await fetch("/api/grbl/jog", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dx, dy, dz, feed }),
    });
    return res.json();
  }
  await webSerialGrbl.jog(dx, dy, dz, feed);
  return { ok: true };
}

export async function sendGrblCommand(command: string): Promise<any> {
  if (isLocalServerMode()) {
    const res = await fetch("/api/grbl/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command }),
    });
    return res.json();
  }
  await webSerialGrbl.sendCommand(command);
  return { ok: true };
}

export async function sendGrblRealtime(action: string): Promise<any> {
  if (isLocalServerMode()) {
    const res = await fetch(`/api/grbl/realtime/${action}`, { method: "POST" });
    return res.json();
  }
  await webSerialGrbl.sendRealtime(action);
  return { ok: true };
}

export async function streamFileToGrbl(projectId: string, fileName: string): Promise<any> {
  const bp = _browserProjects.get(projectId);
  if (bp || !isLocalServerMode()) {
    const content = bp?.files[fileName];
    if (!content) throw new Error("G-code file not found");
    await webSerialGrbl.streamGcode(content);
    return { status: "done" };
  }
  const res = await fetch(`/api/projects/${projectId}/grbl/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ file_name: fileName }),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}
