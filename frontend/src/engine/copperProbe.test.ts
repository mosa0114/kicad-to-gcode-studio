import { describe, expect, it } from "vitest";
import { parseGrblProbeLine, parseGrblStatusLine, WebSerialGrblController } from "./webSerialGrbl";
import {
  formatBcncProbeFile,
  runLiveAutolevelScan,
  runProbeBoardAngle,
  runProbeCopperCorner,
  runProbeHoleCenter,
  runProbeZZero,
  type ProbeDriver,
} from "./copperProbe";
import { parseBcncProbeText } from "./camMath";
import { parseRawGcodeToBlocks } from "./gcodeImport";
import { createBrowserProject, generateBrowserProject } from "./browserCam";

describe("GRBL 1.1 Full-Duplex Parser & Copper Probe Pin Suite", () => {
  it("parses GRBL status with Pn:P copper contact, WCO, and overrides", () => {
    const parsed = parseGrblStatusLine("<Idle|MPos:-10.000,20.000,-1.500|WCO:-5.000,10.000,0.000|FS:200,10000|Pn:P|Ov:110,50,90>");
    expect(parsed).not.toBeNull();
    expect(parsed!.state).toBe("Idle");
    expect(parsed!.probeTriggered).toBe(true);
    expect(parsed!.pins).toBe("P");
    expect(parsed!.wpos).toEqual([-5, 10, -1.5]);
    expect(parsed!.overrides).toEqual([110, 50, 90]);
  });

  it("parses [PRB:x,y,z:1] probe contact response", () => {
    const prb = parseGrblProbeLine("[PRB:-150.000,90.000,-0.042:1]", [-10, 5, 0]);
    expect(prb).not.toBeNull();
    expect(prb!.success).toBe(true);
    expect(prb!.wpos).toEqual([-140, 85, -0.042]);
  });

  it("runs Z-Zero, Corner Finder, Hole Center, Edge Angle & Live Autolevel Scan on Virtual GRBL", async () => {
    const ctrl = new WebSerialGrblController();
    ctrl.connectVirtual();
    const driver: ProbeDriver = {
      sendCommand: (c) => ctrl.sendCommand(c),
      probeAndWait: (c) => ctrl.probeAndWait(c),
    };

    const zRes = await runProbeZZero(driver, { maxDepthMm: 10, feedMmMin: 25, plateThicknessMm: 0, retractMm: 3 });
    expect(zRes.success).toBe(true);
    expect(ctrl.status.wpos[2]).toBeCloseTo(3.0, 2);

    const cornerRes = await runProbeCopperCorner(driver, {
      corner: "bottom_right",
      toolDiameterMm: 3.175,
      plateThicknessMm: 0,
      dropDepthMm: 2.5,
      stepOutMm: 6,
      feedMmMin: 25,
      safeZMm: 4,
    });
    expect(cornerRes.z.success && cornerRes.x.success && cornerRes.y.success).toBe(true);

    const center = await runProbeHoleCenter(driver, 10, 30, true);
    expect(Number.isFinite(center.centerX)).toBe(true);
    expect(Number.isFinite(center.centerY)).toBe(true);

    const ang = await runProbeBoardAngle(driver, 50, "Y+", 12, 25);
    expect(Number.isFinite(ang.angleDeg)).toBe(true);

    const grid = await runLiveAutolevelScan(driver, [-200, 50, -100, 120], 3, 2, 2, -3, 25, () => false);
    expect(grid.x_coords.length).toBe(3);
    expect(grid.y_coords.length).toBe(2);
    // Roundtrip export -> parse in bCNC .probe format
    const probeText = formatBcncProbeFile(grid);
    const reparsed = parseBcncProbeText(probeText);
    expect(reparsed.x_coords.length).toBe(3);
    expect(reparsed.y_coords.length).toBe(2);
  });

  it("imports raw .nc G-code directly and transforms/exports cleanly", () => {
    const rawNc = [
      "G21 G90",
      "G0 Z5",
      "(Block-name: Track_01)",
      "G0 X-50 Y20",
      "G1 Z-0.05 F80",
      "G1 X-10 Y20 F200",
      "G1 X-10 Y50 F200",
      "G0 Z3",
      "G0 X-30 Y35",
      "G1 Z-2.0 F100",
      "G0 Z5",
    ].join("\n");
    const parsed = parseRawGcodeToBlocks("custom_board.nc", rawNc);
    expect(parsed.blocks.length).toBe(1);
    expect(parsed.drills.length).toBe(1);

    const proj = createBrowserProject("custom_board.nc", rawNc);
    const res = generateBrowserProject(proj, proj.config);
    expect(res.preview.face1_blocks.length).toBe(1);
    expect(res.generated_files).toContain("custom_board.nc");
  });
});
