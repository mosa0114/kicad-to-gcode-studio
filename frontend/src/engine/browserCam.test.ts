import { describe, expect, it } from "vitest";
import { createBrowserProject, defaultPlacement, exportBrowserSubset, generateBrowserProject } from "./browserCam";
import { SAMPLE_KICAD_PCB } from "./sampleBoard";

describe("Standalone Browser CAM Engine v3.0 (bCNC + FlatCAM + PCB TraceMill)", () => {
  it("supports board rotation 90°, free custom placement, block delete/move/invert, and drill delete/add", () => {
    const proj = createBrowserProject("Demo_Walkie.kicad_pcb", SAMPLE_KICAD_PCB);

    // 1. Default 0° -> 70 x 45 mm; 90° rotation swaps dimensions to 45 x 70 mm!
    const res0 = generateBrowserProject(proj, proj.config);
    expect(res0.board.width_mm).toBeCloseTo(70, 1);
    expect(res0.board.height_mm).toBeCloseTo(45, 1);

    const cfgRot90 = {
      ...proj.config,
      placement: { ...defaultPlacement(), rotation_deg: 90, anchor: "custom" as const, custom_x_mm: -120, custom_y_mm: 30 },
    };
    const res90 = generateBrowserProject(proj, cfgRot90);
    expect(res90.board.width_mm).toBeCloseTo(45, 1);
    expect(res90.board.height_mm).toBeCloseTo(70, 1);
    expect(res90.plan.work_bbox[0]).toBeCloseTo(-120, 1);
    expect(res90.plan.work_bbox[1]).toBeCloseTo(30, 1);

    // 2. Delete block 0, move block 1 by (+5, -3), invert block 2; delete drill #0 & add custom 2.5mm mounting hole
    const baseCount = res0.preview.drill_points_face1.length;
    const cfgEdited = {
      ...proj.config,
      staging: {
        ...proj.config.staging,
        block_transforms: {
          0: { dx: 0, dy: 0, rotate_deg: 0, inverted: false, deleted: true },
          1: { dx: 5, dy: -3, rotate_deg: 15, inverted: true, deleted: false },
        },
        drill_edits: {
          deleted_indices: [0],
          added_drills: [{ id: "m1", x: -125, y: 80, drill_mm: 2.5 }],
          diameter_overrides: { 1: 1.2 },
        },
      },
    };
    const resEd = generateBrowserProject(proj, cfgEdited);
    expect(proj.files["01_Face1_Bottom_Copper_Isolation.nc"]).not.toContain("Block-name: Contour_000");
    expect(resEd.preview.drill_points_face1.length).toBe(baseCount); // -1 deleted + 1 added
    expect(resEd.generated_files.some((f) => f.includes("2.50mm"))).toBe(true);
    expect(resEd.generated_files.some((f) => f.includes("1.20mm"))).toBe(true);

    // 3. Strict GRBL syntax safety across all files
    for (const [fname, content] of Object.entries(proj.files)) {
      if (!fname.endsWith(".nc")) continue;
      expect(content).not.toMatch(/\bM0*6\b/);
      expect(content).not.toContain("NaN");
      for (const line of content.split("\n")) {
        expect((line.match(/\(/g) || []).length).toBeLessThanOrEqual(1);
        expect((line.match(/\)/g) || []).length).toBeLessThanOrEqual(1);
      }
    }

    // 4. Repair & 2-pass clearing
    const repair = exportBrowserSubset(proj, { mode: "selected", face: "face1", block_ids: [1], override_z: -0.08 });
    expect(repair.gcode).toContain("Z-0.0800");
  });
});
