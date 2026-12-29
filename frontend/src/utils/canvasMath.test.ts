import { describe, expect, it } from "vitest";
import { cncToScreen, fitStockToCanvas, screenToCnc } from "./canvasMath";

describe("canvasMath CNC <-> Screen projection", () => {
  it("round-trips bottom-right (-X, +Y) CNC coordinates accurately", () => {
    const vp = fitStockToCanvas(900, 600, 300, 180, "bottom_right");
    const [sx, sy] = cncToScreen(-150, 90, vp);
    expect(Math.abs(sx - 450)).toBeLessThan(1e-6);
    expect(Math.abs(sy - 300)).toBeLessThan(1e-6);

    const [cx, cy] = screenToCnc(sx, sy, vp);
    expect(Math.abs(cx - -150)).toBeLessThan(1e-6);
    expect(Math.abs(cy - 90)).toBeLessThan(1e-6);
  });
});
