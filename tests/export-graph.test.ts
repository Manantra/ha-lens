import { describe, expect, it } from "vitest";
import { exportFrame } from "../apps/web/src/exportGraph";

describe("graph export frame", () => {
  it("covers every node and routed line, wherever the canvas is scrolled", () => {
    expect(exportFrame([
      { x: 0, y: 0, width: 200, height: 80 },
      { x: 300, y: 900, width: 200, height: 80 },
      { x: -60, y: 40, width: 60, height: 500 },
    ])).toEqual({ width: 640, height: 1060, offsetX: 100, offsetY: 40, pixelRatio: 2 });
  });

  it("lowers the resolution of huge graphs instead of exceeding canvas limits", () => {
    const frame = exportFrame([{ x: 0, y: 0, width: 9000, height: 6000 }])!;
    expect(frame.width * frame.pixelRatio * frame.height * frame.pixelRatio).toBeLessThanOrEqual(16_000_000);
    const tall = exportFrame([{ x: 0, y: 0, width: 200, height: 20_000 }])!;
    expect(tall.height * tall.pixelRatio).toBeLessThanOrEqual(8192);
  });

  it("has no frame for an empty graph", () => {
    expect(exportFrame([])).toBeNull();
  });
});
