import { describe, expect, it } from "vitest";
import { parseAutomationYaml } from "../packages/parser/src/index";
import { enumerateExecutionPaths } from "../packages/paths/src/index";

const paths = (yaml: string) => enumerateExecutionPaths(parseAutomationYaml(yaml).automation);

describe("execution path semantics", () => {
  it("continues after the enclosing block when a nested condition is false", () => {
    const result = paths(`
triggers: [{ trigger: event, event_type: go }]
actions:
  - if: [{ condition: state, entity_id: light.a, state: "on" }]
    then:
      - { condition: state, entity_id: light.b, state: "on" }
      - action: light.turn_on
  - action: light.turn_off
`);
    expect(result.map((path) => path.outcome)).toEqual(["completed", "completed", "completed"]);
    const failed = result.find((path) => path.steps.some((step) => step.label === "light.b = on → false"))!;
    expect(failed.steps.at(-1)!.label).toBe("light.turn_off");
    expect(failed.steps.some((step) => step.label === "light.turn_on")).toBe(false);
  });

  it("still stops the automation for a condition in the main action list and for nested stops", () => {
    const result = paths(`
triggers: [{ trigger: event, event_type: go }]
actions:
  - sequence:
      - sequence:
          - { condition: state, entity_id: light.b, state: "on" }
          - stop: done
      - action: light.toggle
  - { condition: state, entity_id: light.c, state: "on" }
  - action: light.turn_off
`);
    expect(result.map((path) => [path.outcome, path.steps.at(-1)!.label])).toEqual([
      ["stopped", "Stop: done"],
      ["completed", "light.turn_off"],
      ["stopped", "light.c = on → false"],
    ]);
  });

  it("keeps completed paths visible when failing conditions alone exceed the cap", () => {
    const result = paths(`
triggers:
${"  - { trigger: event, event_type: go }\n".repeat(25)}
conditions:
${["a", "b", "c"].map((id) => `  - { condition: state, entity_id: light.${id}, state: "on" }`).join("\n")}
actions:
  - action: light.turn_off
`);
    expect(result).toHaveLength(64);
    expect(result.filter((path) => path.outcome === "completed")).toHaveLength(25);
    const failing = new Set(result.filter((path) => path.outcome === "stopped").map((path) => path.steps.at(-1)!.nodeId));
    expect([...failing].sort()).toEqual(["conditions.0", "conditions.1", "conditions.2"]);
    expect(result.at(-1)!.outcome).toBe("truncated");
  });
});
