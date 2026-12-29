import { describe, expect, it } from "vitest";
import {
  applyBilinearAutolevel,
  calcMultiPassTrenchWidth,
  calcVbitEffectiveWidth,
  estimateGcodeStats,
  parseBcncProbeText,
} from "./camMath";

describe("Production CAM Math (V-bit, Multi-Pass, bCNC .probe, Time Estimator)", () => {
  it("computes exact V-bit effective width W = tip + 2*D*tan(angle/2)", () => {
    // 30 deg V-bit, 0.1mm tip, -0.05mm depth -> 0.1 + 0.1 * tan(15deg) = 0.1268mm
    expect(calcVbitEffectiveWidth(0.1, 30, -0.05)).toBeCloseTo(0.1268, 3);
    // 2 passes with 20% overlap -> 0.2 + 0.2*0.8 = 0.36mm
    expect(calcMultiPassTrenchWidth(0.2, 2, 20)).toBeCloseTo(0.36, 3);
  });

  it("parses bCNC .probe file and warps G-code Z with bilinear subdivision", () => {
    const probeTxt = [
      "-200.0000 -100.0000 2",
      "0.0000 100.0000 2",
      "0.0000 0.0000 0.0000",
      "-200.0000 0.0000 0.0000",
      "-100.0000 0.0000 0.2000",
      "-200.0000 100.0000 0.0000",
      "-100.0000 100.0000 0.2000",
    ].join("\n");
    const grid = parseBcncProbeText(probeTxt);
    expect(grid.x_coords).toEqual([-200, -100]);
    expect(grid.z_matrix[0][1]).toBe(0.2);

    const gcode = "G21\nG90\nG0 X-200 Y50\nG1 Z-0.05 F80\nG1 X-100 Y50 F200\nM2";
    const warped = applyBilinearAutolevel(gcode, grid, 10.0);
    expect(warped).toContain("X-150.0000");
    expect(warped).toContain("Z0.0500");

    const stats = estimateGcodeStats(warped);
    expect(stats.cut_mm).toBeGreaterThan(99);
    expect(stats.estimated_seconds).toBeGreaterThan(25);
  });
});
