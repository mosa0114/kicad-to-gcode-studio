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
});
