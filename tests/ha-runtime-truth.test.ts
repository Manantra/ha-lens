import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { buildTraceCoverage } from "../apps/web/src/traceMapping";
import { buildAutomationGraph } from "../packages/graph/src/index";
import { parseAutomationYaml } from "../packages/parser/src/index";

// Recorded from a real Home Assistant 2026.12.3 instance (synthetic input_boolean automations).
const recording = JSON.parse(readFileSync(new URL("../fixtures/traces/ha-2026.12-runs.json", import.meta.url), "utf8"));

function replay(name: string) {
  const run = recording.runs.find((item: { name: string }) => item.name === name);
  const automation = parseAutomationYaml(stringify(run.config)).automation;
  const graph = buildAutomationGraph(automation);
  const steps = run.steps.map((step: { result?: unknown }) => ({ ...step, result: step.result ?? null }));
  const coverage = buildTraceCoverage(steps, graph, run.scriptExecution);
  const describeEdges = (ids: Set<string>) => graph.edges
    .filter((edge) => ids.has(edge.id))
    .map((edge) => `${edge.source}:${edge.label ?? ""}`);
  return {
    graph,
    coverage,
    taken: describeEdges(coverage.takenEdgeIds),
    notTaken: describeEdges(coverage.notTakenEdgeIds),
    executedKinds: graph.nodes.filter((node) => coverage.executedNodeIds.has(node.id)).map((node) => node.kind),
  };
}

describe("coverage of real Home Assistant traces", () => {
  it("does not let one of several if-conditions decide the branch", () => {
    const { taken, notTaken } = replay("if_multi_false");
    expect(taken).toEqual(["actions.0:false"]);
    expect(notTaken).toEqual(["actions.0:true"]);
  });

  it("ignores children of nested logical conditions", () => {
    expect(replay("if_or").taken).toEqual(["conditions.0:true", "actions.0:true"]);
    expect(replay("inline_or").taken).toEqual(["actions.0:true"]);
  });

  it("maps a chosen option without steps to its own edge", () => {
    const { taken } = replay("choose_empty");
    expect(taken).toEqual(["actions.0:Option 1"]);
  });

  it("marks no match when Home Assistant ran no option", () => {
    const { taken, notTaken } = replay("choose_nomatch");
    expect(taken).toEqual(["actions.0:No match"]);
    expect(notTaken.sort()).toEqual(["actions.0:Option 1", "actions.0:Option 2"]);
  });

  it("reports disabled steps as skipped rather than executed", () => {
    const { coverage } = replay("disabled_step");
    expect(coverage.executedNodeIds.has("actions.0")).toBe(false);
    expect([...coverage.skippedNodeIds]).toEqual(["actions.0"]);
  });

  it("reaches Completed only when the run really got there", () => {
    expect(replay("if_or").executedKinds).toContain("end");
    expect(replay("vars_etc").executedKinds).toContain("end");
    for (const name of ["stop_nested", "wait_stop", "err", "topcond"]) {
      expect(replay(name).executedKinds, name).not.toContain("end");
    }
  });

  it.each(["nested_cond", "par_cond", "rep_cond", "seq_cond", "choose_cond"])(
    "continues after a failed condition inside a nested sequence (%s)",
    (name) => {
      const { graph, coverage, executedKinds } = replay(name);
      expect(graph.nodes.some((node) => node.label === "Condition failed")).toBe(false);
      expect(coverage.executedNodeIds.has("actions.1")).toBe(true);
      expect(executedKinds).toContain("end");
      expect(graph.edges.some((edge) => coverage.takenEdgeIds.has(edge.id) && edge.label === "false")).toBe(true);
    },
  );
});
