import { describe, expect, it } from "vitest";
import { createBrowserProject, exportBrowserSubset, generateBrowserProject } from "./browserCam";
import { SAMPLE_KICAD_PCB } from "./sampleBoard";

describe("Standalone Browser CAM Engine (GitHub Pages mode)", () => {
  it("parses KiCad 10 string nets, builds 2x1 dual panel centered between screws, and preserves +3.3V", () => {
    const proj = createBrowserProject("Demo_Walkie.kicad_pcb", SAMPLE_KICAD_PCB);
    const cfg = { ...proj.config, panel: { rows: 2, cols: 1, gap_mm: 5.0 } };
    const res = generateBrowserProject(proj, cfg);

    expect(res.preflight.ok).toBe(true);
    expect(res.preflight.perimeter_nets_verified).toContain("+3.3V");
    expect(res.plan.flip_axis_x).toBe(-150);
    expect(res.plan.centerline_y).toBe(90);
    expect(res.preview.face1_blocks.length).toBeGreaterThanOrEqual(4);
    expect(res.preview.drill_points_face1.length).toBe(24);
    expect(res.generated_files).toContain("00_Fixing_2_Screws_Centerline_3.175mm.nc");
    expect(res.generated_files).toContain("01_Face1_Bottom_Copper_Isolation.nc");
    expect(res.generated_files).toContain("Drills_Staged_Phases/Stage_00_SINGLE_TEST_HOLE_Verify_Alignment.nc");

    const repair = exportBrowserSubset(proj, {
      mode: "selected",
      face: "face1",
      block_ids: [res.preview.face1_blocks[0].id],
      override_z: -0.08,
    });
    expect(repair.gcode).toContain("Z-0.0800");
  });
});
