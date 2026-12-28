import { describe, expect, it } from "vitest";
import {
  runStatus,
  sanitizeRuns,
  sanitizeAutomationReferences,
  sanitizeCompanionTrace,
  sanitizeTargetMap,
  sanitizeTargetMetadata,
  sanitizeTraceResult,
} from "../apps/web/src/companionPayload";

describe("companion payload sanitization", () => {
  it("keeps only bounded known trace result fields", () => {
    expect(sanitizeTraceResult({
      result: true,
      choice: "then",
      timeout: false,
      stop: "done",
      wait: { completed: true, secret: "drop" },
      domain: "light",
      service: "turn_on",
      huge: "x".repeat(20_000),
    })).toEqual({
      result: true,
      choice: "then",
      timeout: false,
      stop: "done",
      wait: { completed: true },
      domain: "light",
      service: "turn_on",
    });
  });

  it("caps trace paths, steps, strings, and target IDs", () => {
    const trace = sanitizeCompanionTrace({
      runId: "r".repeat(400),
      paths: Array.from({ length: 2100 }, (_, index) => `action/${index}`),
      steps: Array.from({ length: 2100 }, (_, index) => ({
        path: `action/${index}`,
        error: "e".repeat(2000),
        occurrence: index,
        repeatIndex: index + 1,
        result: { result: index % 2 === 0, arbitrary: "drop" },
        targets: { entity_id: ["light.hall"], garbage: ["drop"] },
      })),
    });
    expect(trace?.runId).toHaveLength(300);
    expect(trace?.paths).toHaveLength(2000);
    expect(trace?.steps).toHaveLength(2000);
    expect(trace?.steps?.[0].error).toHaveLength(1000);
    expect(trace?.steps?.[0].targets).toEqual({ entity_id: ["light.hall"] });
    expect(trace?.truncated).toBe(true);
  });

  it("rejects malformed traces and unknown target keys", () => {
    expect(sanitizeCompanionTrace({ paths: [] })).toBeNull();
    expect(sanitizeTargetMap({ arbitrary: ["x"] })).toBeNull();
  });

  it("bounds target metadata and related references", () => {
    const metadata = sanitizeTargetMetadata({
      area: { living: { name: "Living room" } },
    });
    expect(metadata.area.living.name).toBe("Living room");

    const references = sanitizeAutomationReferences({
      entity: ["light.hall", 123, "binary_sensor.motion"],
    });
    expect(references.entity).toEqual(["light.hall", "binary_sensor.motion"]);
  });

  it("keeps the enabled flag that marks skipped steps", () => {
    expect(sanitizeTraceResult({ enabled: false })).toEqual({ enabled: false });
  });

  it("bounds stored runs and names their result", () => {
    const runs = sanitizeRuns([
      { runId: "a", startedAt: "2026-12-27T10:00:00Z", state: "stopped", scriptExecution: "failed_conditions", extra: "drop" },
      { startedAt: "no id" },
      "x",
      ...Array.from({ length: 100 }, (_, index) => ({ runId: `r${index}` })),
    ]);
    expect(runs[0]).toEqual({ runId: "a", startedAt: "2026-12-27T10:00:00Z", state: "stopped", scriptExecution: "failed_conditions" });
    expect(runs).toHaveLength(50);
    expect(sanitizeRuns(undefined)).toEqual([]);
    expect(runStatus(runs[0])).toBe("conditions not met");
    expect(runStatus({ runId: "b", state: "running", scriptExecution: null })).toBe("running");
    expect(runStatus({ runId: "c", state: "stopped", scriptExecution: "finished" })).toBe("finished");
    expect(runStatus({ runId: "d", state: "stopped", scriptExecution: "brand_new_state" })).toBe("brand_new_state");
    expect(runStatus({ runId: "e" })).toBe("recorded");
  });

  it("keeps the recorded configuration only when it is an object", () => {
    expect(sanitizeCompanionTrace({ runId: "a", recordedConfig: { alias: "A" } })?.recordedConfig).toEqual({ alias: "A" });
    expect(sanitizeCompanionTrace({ runId: "a", recordedConfig: "x" })?.recordedConfig).toBeNull();
  });
});
