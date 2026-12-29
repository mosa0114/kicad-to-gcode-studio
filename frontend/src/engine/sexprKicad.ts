/** Pure TypeScript S-Expression parser & KiCad 8/9/10/11 .kicad_pcb analyzer (runs 100% in browser). */

export type SExpr = string | SExpr[];

export interface RawPad {
  footprintRef: string;
  footprintLibId: string;
  padNumber: string;
  padType: string;
  shape: string;
  absX: number;
  absY: number;
  sizeX: number;
  sizeY: number;
  drill: number;
  netName: string;
  layers: string[];
  angleDeg: number;
}

export interface RawTrack {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  layer: string;
  netName: string;
}

export interface RawVia {
  x: number;
  y: number;
  size: number;
  drill: number;
  netName: string;
}

export interface RawBoardData {
  fileName: string;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  footprintCount: number;
  pads: RawPad[];
  tracks: RawTrack[];
  vias: RawVia[];
  perimeterNets: string[];
  drillHistogram: Record<string, number>;
}

export function parseSExpr(text: string): SExpr[] {
  const stack: SExpr[][] = [[]];
  const n = text.length;
  let i = 0;

  while (i < n) {
    const ch = text[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i++;
      continue;
    }
    if (ch === "(") {
      const list: SExpr[] = [];
      stack[stack.length - 1].push(list);
      stack.push(list);
      i++;
      continue;
    }
    if (ch === ")") {
      if (stack.length > 1) stack.pop();
      i++;
      continue;
    }
    if (ch === '"') {
      i++;
      let out = "";
      while (i < n) {
        const c = text[i];
        if (c === "\\" && i + 1 < n) {
          out += text[i + 1];
          i += 2;
        } else if (c === '"') {
          i++;
          break;
        } else {
          out += c;
          i++;
        }
      }
      stack[stack.length - 1].push(out);
      continue;
    }
    const start = i;
    while (i < n && !' \t\r\n()"'.includes(text[i])) i++;
    stack[stack.length - 1].push(text.slice(start, i));
  }

  const root = stack[0];
  return root.length === 1 && Array.isArray(root[0]) ? root[0] : root;
}

function children(node: SExpr[], tag: string): SExpr[][] {
  const out: SExpr[][] = [];
  for (let i = 1; i < node.length; i++) {
    const c = node[i];
    if (Array.isArray(c) && c[0] === tag) out.push(c);
  }
  return out;
}

function first(node: SExpr[], tag: string): SExpr[] | undefined {
  for (let i = 1; i < node.length; i++) {
    const c = node[i];
    if (Array.isArray(c) && c[0] === tag) return c;
  }
  return undefined;
}

function num(v: SExpr | undefined, fallback = 0): number {
  if (typeof v !== "string") return fallback;
  const f = parseFloat(v);
  return Number.isFinite(f) ? f : fallback;
}

export function parseKicadPcbText(text: string, fileName: string): RawBoardData {
  const tree = parseSExpr(text);

  // Nets map (supports KiCad 8/9 int net IDs + KiCad 10 string net names)
  const netsById = new Map<number, string>();
  for (const netNode of children(tree, "net")) {
    if (netNode.length >= 3 && typeof netNode[1] === "string" && typeof netNode[2] === "string") {
      const id = parseInt(netNode[1], 10);
      if (Number.isFinite(id)) netsById.set(id, netNode[2]);
    }
  }

  const resolveNet = (nt: SExpr[] | undefined): string => {
    if (!nt || nt.length < 2 || typeof nt[1] !== "string") return "";
    if (nt.length >= 3 && typeof nt[2] === "string") return nt[2];
    const asInt = parseInt(nt[1], 10);
    if (String(asInt) === nt[1] && netsById.has(asInt)) return netsById.get(asInt) || "";
    return nt[1];
  };

  // Edge.Cuts bbox
  const edgeXs: number[] = [];
  const edgeYs: number[] = [];
  for (const tag of ["gr_rect", "gr_line", "gr_arc"]) {
    for (const item of children(tree, tag)) {
      const ly = first(item, "layer");
      if (!ly || ly[1] !== "Edge.Cuts") continue;
      for (const ptTag of ["start", "end", "mid"]) {
        const pt = first(item, ptTag);
        if (pt && pt.length >= 3) {
          edgeXs.push(num(pt[1]));
          edgeYs.push(num(pt[2]));
        }
      }
    }
  }
  for (const poly of children(tree, "gr_poly")) {
    const ly = first(poly, "layer");
    if (!ly || ly[1] !== "Edge.Cuts") continue;
    const pts = first(poly, "pts");
    if (pts) {
      for (const xy of children(pts, "xy")) {
        if (xy.length >= 3) {
          edgeXs.push(num(xy[1]));
          edgeYs.push(num(xy[2]));
        }
      }
    }
  }

  // Footprints & Pads
  const footprints = children(tree, "footprint");
  const pads: RawPad[] = [];
  const drillHistogram: Record<string, number> = {};

  for (const fp of footprints) {
    const libId = typeof fp[1] === "string" ? fp[1] : "";
    let ref = "";
    for (const prop of children(fp, "property")) {
      if (prop[1] === "Reference" && typeof prop[2] === "string") ref = prop[2];
    }
    if (!ref) {
      for (const ft of children(fp, "fp_text")) {
        if (ft[1] === "reference" && typeof ft[2] === "string") ref = ft[2];
      }
    }
    const at = first(fp, "at");
    const fpX = at ? num(at[1]) : 0;
    const fpY = at ? num(at[2]) : 0;
    const fpAngle = at ? num(at[3]) : 0;
    const rad = (-fpAngle * Math.PI) / 180;
    const cosA = Math.cos(rad);
    const sinA = Math.sin(rad);

    for (const pad of children(fp, "pad")) {
      if (pad.length < 4) continue;
      const pAt = first(pad, "at");
      const lx = pAt ? num(pAt[1]) : 0;
      const ly = pAt ? num(pAt[2]) : 0;
      const pAngle = pAt ? num(pAt[3], fpAngle) : fpAngle;
      const absX = fpX + (lx * cosA - ly * sinA);
      const absY = fpY + (lx * sinA + ly * cosA);

      const pSize = first(pad, "size");
      const sizeX = pSize ? num(pSize[1]) : 1.6;
      const sizeY = pSize ? num(pSize[2]) : 1.6;

      const pDrill = first(pad, "drill");
      let drill = 0;
      if (pDrill && pDrill.length >= 2) {
        drill = pDrill[1] === "oval" ? num(pDrill[2]) : num(pDrill[1]);
      }
      if (drill > 0) {
        const k = `${drill.toFixed(2)}mm`;
        drillHistogram[k] = (drillHistogram[k] || 0) + 1;
      }

      const pLayers = first(pad, "layers");
      const layers = pLayers ? pLayers.slice(1).filter((x): x is string => typeof x === "string") : ["*.Cu"];

      pads.push({
        footprintRef: ref,
        footprintLibId: libId,
        padNumber: String(pad[1]),
        padType: String(pad[2]),
        shape: String(pad[3]),
        absX: Number(absX.toFixed(4)),
        absY: Number(absY.toFixed(4)),
        sizeX,
        sizeY,
        drill,
        netName: resolveNet(first(pad, "net")),
        layers,
        angleDeg: pAngle,
      });
    }
  }

  let minX = edgeXs.length ? Math.min(...edgeXs) : pads.length ? Math.min(...pads.map((p) => p.absX)) - 2 : 0;
  let maxX = edgeXs.length ? Math.max(...edgeXs) : pads.length ? Math.max(...pads.map((p) => p.absX)) + 2 : 60;
  let minY = edgeYs.length ? Math.min(...edgeYs) : pads.length ? Math.min(...pads.map((p) => p.absY)) - 2 : 0;
  let maxY = edgeYs.length ? Math.max(...edgeYs) : pads.length ? Math.max(...pads.map((p) => p.absY)) + 2 : 40;

  // Tracks & perimeter nets
  const tracks: RawTrack[] = [];
  const edgeTouches = new Map<string, Set<string>>();
  for (const seg of children(tree, "segment")) {
    const st = first(seg, "start");
    const en = first(seg, "end");
    const wd = first(seg, "width");
    const ly = first(seg, "layer");
    if (!st || !en || !wd || !ly) continue;
    const x1 = num(st[1]);
    const y1 = num(st[2]);
    const x2 = num(en[1]);
    const y2 = num(en[2]);
    const width = num(wd[1], 0.5);
    const layer = String(ly[1]);
    const netName = resolveNet(first(seg, "net"));
    tracks.push({ x1, y1, x2, y2, width, layer, netName });

    if (netName && maxX > minX) {
      const s = edgeTouches.get(netName) || new Set<string>();
      if (Math.min(x1, x2) <= minX + 3.0) s.add("left");
      if (Math.max(x1, x2) >= maxX - 3.0) s.add("right");
      if (Math.min(y1, y2) <= minY + 3.0) s.add("top");
      if (Math.max(y1, y2) >= maxY - 3.0) s.add("bottom");
      edgeTouches.set(netName, s);
    }
  }

  const vias: RawVia[] = [];
  for (const v of children(tree, "via")) {
    const at = first(v, "at");
    const sz = first(v, "size");
    const dr = first(v, "drill");
    if (!at) continue;
    vias.push({
      x: num(at[1]),
      y: num(at[2]),
      size: sz ? num(sz[1], 0.8) : 0.8,
      drill: dr ? num(dr[1], 0.4) : 0.4,
      netName: resolveNet(first(v, "net")),
    });
  }

  const perimeterNets = Array.from(edgeTouches.entries())
    .filter(([, sides]) => sides.size >= 2)
    .map(([name]) => name)
    .sort();

  return {
    fileName,
    minX: Number(minX.toFixed(4)),
    minY: Number(minY.toFixed(4)),
    maxX: Number(maxX.toFixed(4)),
    maxY: Number(maxY.toFixed(4)),
    width: Number((maxX - minX).toFixed(4)),
    height: Number((maxY - minY).toFixed(4)),
    footprintCount: footprints.length,
    pads,
    tracks,
    vias,
    perimeterNets,
    drillHistogram,
  };
}
