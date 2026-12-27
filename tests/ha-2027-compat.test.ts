import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { analyzeAutomation, explainAutomation } from "../packages/analyzer/src/index";
import { buildAutomationGraph } from "../packages/graph/src/index";
import type { AutomationGraph } from "../packages/model/src/index";
import { parseAutomationYaml } from "../packages/parser/src/index";
import { enumerateExecutionPaths } from "../packages/paths/src/index";
import { buildAutomationDiff } from "../apps/web/src/automationDiff";
import { lintAutomation } from "../apps/web/src/lint";
import { buildTraceBreadcrumb, buildTraceCoverage, tracePathToNodeId, type TraceStepLike } from "../apps/web/src/traceMapping";

const parse = (source: string) => parseAutomationYaml(source).automation;

/** Recorded with synthetic automations on the 2027.1 development version of Home Assistant. */
const runs: Array<{ name: string; scriptExecution: string; config: unknown; steps: TraceStepLike[] }> =
  JSON.parse(readFileSync("fixtures/traces/ha-2027.1-dev-runs.json", "utf8")).runs;

function run(name: string) {
  const recorded = runs.find((item) => item.name === name)!;
  const automation = parse(stringify(recorded.config));
  const graph = buildAutomationGraph(automation);
  return { ...recorded, automation, graph, coverage: buildTraceCoverage(recorded.steps, graph, recorded.scriptExecution) };
}

const branches = (graph: AutomationGraph, ids: Set<string>, source = "actions.0") =>
  graph.edges.filter((edge) => edge.source === source && ids.has(edge.id)).map((edge) => edge.branch);

describe("wait branches (Home Assistant 2027.1)", () => {
  it.each([
    ["wait_tpl_timeout", "timeout", "completed"],
    ["wait_tpl_complete", "completed", "timeout"],
    ["wait_only_timeout_completed", "completed", "timeout"],
    ["wait_only_complete_timed_out", "timeout", "completed"],
    ["wait_trigger_complete", "completed", "timeout"],
    ["wait_branch_condition", "timeout", "completed"],
    ["wait_branch_stop", "timeout", "completed"],
  ])("%s takes the %s branch", (name, taken, notTaken) => {
    const { graph, coverage } = run(name);
    expect(branches(graph, coverage.executedEdgeIds)).toEqual([taken]);
    expect(branches(graph, coverage.notTakenEdgeIds)).toEqual([notTaken]);
  });

  it("maps every recorded step to its own node", () => {
    for (const { name, config, steps } of runs) {
      const ids = buildAutomationGraph(parse(stringify(config))).nodes.map((node) => node.id);
      for (const step of steps.filter((item) => /\/on_(complete|timeout)\/\d+$/.test(item.path))) {
        expect(tracePathToNodeId(step.path, ids), `${name} ${step.path}`).toMatch(/on_(complete|timeout)\.\d+$/);
      }
    }
  });

  it("continues after the block when a condition in a branch is false, but not after a stop", () => {
    const failed = run("wait_branch_condition");
    expect(failed.coverage.executedNodeIds.has("actions.0.on_timeout.1")).toBe(false);
    expect(failed.coverage.executedNodeIds.has("actions.1")).toBe(true);
    const stopped = run("wait_branch_stop");
    expect(stopped.coverage.executedNodeIds.has("actions.1")).toBe(false);
  });

  it("lists both outcomes as paths, breadcrumbs and explanation", () => {
    const { automation } = run("wait_branch_stop");
    const paths = enumerateExecutionPaths(automation);
    expect(paths.map((path) => [path.outcome, path.steps.at(-1)!.nodeId])).toEqual([
      ["completed", "actions.1"],
      ["stopped", "actions.0.on_timeout.0"],
    ]);
    expect(buildTraceBreadcrumb(automation, "action/0/on_timeout/0")).toEqual(["Wait", "On timeout"]);
    expect(explainAutomation(automation).join(" ")).toContain("On timeout: Stop: zu spaet.");
    expect(analyzeAutomation(automation).stats).toMatchObject({ actions: 4, decisionPoints: 1, maximumNesting: 2 });
  });

  const wait = (timeoutTarget: string) => parse(`
triggers: []
actions:
  - wait_template: "{{ is_state('light.w', 'on') }}"
    timeout: 5
    on_complete: [{ action: light.turn_on, target: { entity_id: light.c } }]
    on_timeout: [{ action: light.turn_off, target: { entity_id: ${timeoutTarget} } }]
`);

  it("assigns entities and targets to the step that uses them", () => {
    const { entityUsages, targets } = analyzeAutomation(wait("light.t"));
    expect(entityUsages).toEqual({
      "light.w": ["actions.0"],
      "light.c": ["actions.0.on_complete.0"],
      "light.t": ["actions.0.on_timeout.0"],
    });
    expect(targets).toEqual([{ kind: "entity", ids: ["light.c", "light.t"] }]);
  });

  it("reports a change inside a branch at that step only", () => {
    const [before, after] = [wait("light.t"), wait("light.x")];
    const diff = buildAutomationDiff(before, after, buildAutomationGraph(before), buildAutomationGraph(after));
    expect(diff.nodeStates.has("actions.0")).toBe(false);
    expect(diff.nodeStates.get("actions.0.on_timeout.0")).toBe("added");
    expect(diff.nodeStates.has("actions.0.on_complete.0")).toBe(false);
  });

  it("finds unreachable steps and unknown trigger IDs inside a branch", () => {
    const issues = lintAutomation(parse(`
triggers: [{ trigger: event, event_type: go }]
actions:
  - wait_template: "{{ x }}"
    timeout: 5
    on_timeout: [{ condition: trigger, id: missing }, { stop: x }, { action: light.toggle }]
`));
    expect(issues.map((issue) => issue.ruleId)).toEqual(expect.arrayContaining(["HAL006", "HAL010"]));
  });

  it("does not call a wait completed when Home Assistant also continues after a timeout", () => {
    const graph = buildAutomationGraph(parse(`
triggers: []
actions: [{ wait_template: "{{ x }}", timeout: 5 }, { action: light.toggle }]
`));
    expect(graph.edges.find((edge) => edge.source === "actions.0")).toMatchObject({ label: "completed or timeout" });
  });
});

describe("options block of triggers and conditions", () => {
  const automation = parse(`
triggers:
  - { trigger: state, options: { entity_id: light.a, to: "on", for: "00:01:00" } }
  - { trigger: numeric_state, options: { entity_id: sensor.t, above: 5 } }
  - { trigger: event, event_type: go, id: known }
conditions:
  - { condition: state, options: { entity_id: light.a, state: "on" } }
  - { condition: trigger, options: { id: known } }
  - { condition: or, conditions: [{ condition: numeric_state, options: { entity_id: sensor.t, below: 5 } }] }
`);

  it("reads the fields as if they were written directly", () => {
    expect(automation.triggers.map((trigger) => trigger.summary)).toEqual([
      "light.a: → on for 00:01:00", "sensor.t > 5", "Event: go",
    ]);
    expect(automation.conditions[0].summary).toBe("light.a = on");
    expect(automation.conditions[1].summary).toBe("Triggered by: Event: go");
    expect(automation.conditions[2].children![0].summary).toBe("sensor.t < 5");
    expect(automation.triggers[0].targets).toEqual([{ kind: "entity", ids: ["light.a"] }]);
    expect(lintAutomation(automation)).not.toContainEqual(expect.objectContaining({ ruleId: "HAL010" }));
  });

  it("describes the options of purpose-specific triggers in words", () => {
    const summary = (trigger: string) => parse(`triggers: [${trigger}]`).triggers[0].summary;
    expect(summary("{ trigger: button.held, target: { entity_id: event.b }, options: { interval: { seconds: 2 } } }"))
      .toBe("Button · Held · → entity: event.b · interval: s=2");
    expect(summary("{ trigger: temperature.crossed_threshold, target: { area_id: kitchen }, options: { behavior: first, threshold: { type: above, value: { active_choice: number, number: 21, entity: sensor.old, unit_of_measurement: °C } } } }"))
      .toBe("Temperature · Crossed Threshold · → area: kitchen · behavior: first · threshold: > 21 °C");
    expect(summary("{ trigger: temperature.crossed_threshold, options: { threshold: { type: outside, value_min: { entity: sensor.lo }, value_max: { number: 5 } } } }"))
      .toBe("Temperature · Crossed Threshold · threshold: outside sensor.lo – 5");
    expect(summary("{ trigger: homeassistant.restart_required }")).toBe("Home Assistant · Restart Required trigger");
  });

  it("lists entities used as a threshold", () => {
    const { entities } = analyzeAutomation(parse(
      "triggers: [{ trigger: temperature.crossed_threshold, options: { threshold: { type: above, value: { entity: input_number.limit } } } }]",
    ));
    expect(entities).toEqual(["input_number.limit"]);
  });
});

it("shows the excluded states of a state trigger", () => {
  const { triggers } = parse(`
triggers:
  - { trigger: state, entity_id: light.a, not_from: "off", not_to: [unavailable, unknown] }
`);
  expect(triggers[0].summary).toBe("light.a: ≠ off → ≠ unavailable, unknown");
});

describe("state condition with a duration and several states", () => {
  const issues = (state: string, version?: string) => lintAutomation(parse(`
triggers: []
conditions: [{ condition: state, entity_id: light.a, state: ${state}, for: "00:01:00" }]
`), version).filter((issue) => issue.ruleId === "HAL011");

  it("is only invalid in Home Assistant 2026.10", () => {
    expect(issues('["on", "off"]', "2026.10.1")).toHaveLength(1);
    for (const version of ["2026.9.4", "2026.11.0", "2026.12.3", "2027.1.0b0", undefined]) {
      expect(issues('["on", "off"]', version), String(version)).toEqual([]);
    }
  });

  it("still flags a state taken from another entity anywhere in the list", () => {
    expect(issues('["on", input_select.mode]', "2026.12.3")).toHaveLength(1);
  });
});
