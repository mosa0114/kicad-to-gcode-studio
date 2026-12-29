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
    expect(res.generated_files.some((f) => f.startsWith("Face1_Milling_Staged_Phases/"))).toBe(true);

    // Strict GRBL safety audit: ZERO nested parentheses, ZERO M6, ZERO NaN across EVERY .nc file!
    for (const [fname, content] of Object.entries(proj.files)) {
      if (!fname.endsWith(".nc")) continue;
      expect(content).not.toMatch(/\bM0*6\b/);
      expect(content).not.toContain("NaN");
      for (const line of content.split("\n")) {
        const opens = (line.match(/\(/g) || []).length;
        const closes = (line.match(/\)/g) || []).length;
        expect(opens, `Nested '(' in ${fname}: ${line}`).toBeLessThanOrEqual(1);
        expect(closes, `Nested ')' in ${fname}: ${line}`).toBeLessThanOrEqual(1);
      }
    }

    // Verify custom tabs emit cleanly into 04_Board_Cutout
    const cfgWithTabs = {
      ...cfg,
      cutout: { ...cfg.cutout, custom_tabs: [{ edge: "bottom" as const, position_mm: -130.0, width_mm: 4.0 }] },
    };
    generateBrowserProject(proj, cfgWithTabs);
    expect(proj.files["04_Board_Cutout_2mm_EndMill.nc"]).toContain("X-128.0000");
    expect(proj.files["04_Board_Cutout_2mm_EndMill.nc"]).toContain("X-132.0000");

    const repair = exportBrowserSubset(proj, {
      mode: "selected",
      face: "face1",
      block_ids: [res.preview.face1_blocks[0].id],
      override_z: -0.08,
    });
    expect(repair.gcode).toContain("Z-0.0800");

    // Verify 2-pass FlatCAM clearing produces concentric passes
    const cfg2Pass = { ...cfg, milling: { ...cfg.milling, passes: 2, overlap_pct: 20 } };
    const res2 = generateBrowserProject(proj, cfg2Pass);
    expect(res2.preview.face1_blocks.length).toBeGreaterThan(res.preview.face1_blocks.length);
  });
});
