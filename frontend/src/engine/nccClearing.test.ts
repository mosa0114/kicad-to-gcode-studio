import { describe, expect, it } from "vitest";
import { applyScissorsCuts, generateNccRubOutBlocks } from "./nccClearing";
import { createBrowserProject, generateBrowserProject } from "./browserCam";
import { SAMPLE_KICAD_PCB } from "./sampleBoard";

describe("v5.0 World-Class Copper Editor, Scissors Cut, NCC Rub-Out & Workshop Report", () => {
  it("generates NCC Copper Rub-Out hatch lines inside dead copper pockets", () => {
    const keepout: [number, number][][][] = [
      [
        [
          [-160, 80],
          [-140, 80],
          [-140, 100],
          [-160, 100],
          [-160, 80],
        ],
      ],
    ];
    const blocks = generateNccRubOutBlocks([-180, 60, -120, 120], keepout, 1.0, 20, 45);
    expect(blocks.length).toBeGreaterThan(20);
    expect(blocks[0].name.startsWith("NCC_Hatch_")).toBe(true);
  });

  it("splits and opens a clean gap in a contour using Scissors Cut", () => {
    const blocks = [
      {
        id: 0,
        name: "Contour_000",
        enabled: true,
        bbox: [0, 0, 20, 0] as [number, number, number, number],
        points: [
          [0, 0],
          [20, 0],
        ] as [number, number][],
      },
    ];
    const cut = applyScissorsCuts(blocks, [{ x1: 10, y1: -5, x2: 10, y2: 5, gap_mm: 2.0 }]);
    expect(cut.length).toBe(2);
    expect(cut[0].points[1][0]).toBeCloseTo(9.0, 2);
    expect(cut[1].points[0][0]).toBeCloseTo(11.0, 2);
  });

  it("runs full v5.0 pipeline: Draw Copper Trace, Scissors Cut, NCC Clearing & Workshop Report HTML", () => {
    const proj = createBrowserProject("demo.kicad_pcb", SAMPLE_KICAD_PCB);
    const cfg = {
      ...proj.config,
      milling: {
        ...proj.config.milling,
        ncc_clearing: { enabled: true, tool_diameter_mm: 1.0, overlap_pct: 20, angle_deg: 45, clearance_margin_mm: 0.3 },
      },
      staging: {
        ...proj.config.staging,
        copper_edits: {
          added_tracks: [{ id: "t1", face: "face1" as const, x1: -170, y1: 75, x2: -130, y2: 75, width_mm: 1.2, net: "+3.3V" }],
          deleted_track_indices: [0],
          widened_tracks: { 1: 0.3 },
          scissors_cuts: [{ id: "c1", face: "face1" as const, x1: -150, y1: 60, x2: -150, y2: 120, gap_mm: 1.0 }],
        },
      },
    };
    const res = generateBrowserProject(proj, cfg);
    expect(res.generated_files).toContain("05_Copper_Clearing_NCC_RubOut.nc");
    expect(res.generated_files).toContain("PCB_Workshop_Report.html");
    expect((res.preview.ncc_blocks_face1 ?? []).length).toBeGreaterThan(5);
    expect(proj.files["PCB_Workshop_Report.html"]).toContain("تقرير هندسي ودليل تشغيل CNC");
    expect(proj.files["05_Copper_Clearing_NCC_RubOut.nc"]).not.toMatch(/\bM0?6\b/);
  });

  it("supports Copy/Paste Board Clones, Added Pads+Drills, Solid Copper Zones, Selective Copper Wipe & Cloned Blocks", () => {
    const proj = createBrowserProject("demo.kicad_pcb", SAMPLE_KICAD_PCB);
    const baseRes = generateBrowserProject(proj, proj.config);
    const baseDrills = baseRes.preview.drill_points_face1.length;

    const cfg = {
      ...proj.config,
      staging: {
        ...proj.config.staging,
        copper_edits: {
          added_tracks: [],
          added_pads: [{ id: "p1", face: "face1" as const, x: -120, y: 80, w_mm: 2.4, h_mm: 2.4, drill_mm: 1.0, shape: "circle" as const, net: "+3.3V" }],
          added_zones: [{ id: "z1", face: "face1" as const, x1: -175, y1: 65, x2: -155, y2: 80, net: "GND" }],
          wipe_areas: [{ id: "w1", face: "face1" as const, x1: -145, y1: 95, x2: -125, y2: 110, tool_diameter_mm: 0.8, angle_deg: 45, clear_all_copper: true }],
          cloned_blocks: [{ id: 25001, face: "face1" as const, name: "Pasted_01", points: [[-110, 60], [-100, 60], [-100, 70], [-110, 60]] as [number, number][] }],
          board_clones: [{ id: "bc1", offset_x_mm: 0, offset_y_mm: 55, rotation_deg: 0 }],
          deleted_track_indices: [],
          widened_tracks: {},
          scissors_cuts: [],
        },
      },
    };
    const res = generateBrowserProject(proj, cfg);
    // Board clone doubles all drills + 1 added custom pad drill!
    expect(res.preview.drill_points_face1.length).toBe((baseDrills + 1) * 2);
    // Selective copper wipe generates NCC clearing file automatically!
    expect(res.generated_files).toContain("05_Copper_Clearing_NCC_RubOut.nc");
    expect((res.preview.ncc_blocks_face1 ?? []).length).toBeGreaterThan(5);
    // Pasted block exists in face1_blocks
    expect(res.preview.face1_blocks.some((b) => b.name.includes("Pasted_01") || b.id === 25001)).toBe(true);
  });
});
