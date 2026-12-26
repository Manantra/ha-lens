import { describe, expect, it } from "vitest";
import { analyzeAutomation, explainAutomation } from "../packages/analyzer/src/index";
import { buildAutomationGraph } from "../packages/graph/src/index";
import { parseAutomationYaml, serializeAutomationYaml } from "../packages/parser/src/index";
import { enumerateExecutionPaths } from "../packages/paths/src/index";
import { lintAutomation } from "../apps/web/src/lint";

const model = (yaml: string) => parseAutomationYaml(yaml).automation;

describe("YAML shown for a Home Assistant config", () => {
  it("quotes strings that Home Assistant's YAML 1.1 loader would turn into other types", () => {
    const yaml = serializeAutomationYaml({
      to: "on", from: "off", at: "10:30:00", flag: "yes", number: "1_000", day: "2020-01-01", equals: "=",
      on: 1, alias: "Licht an", enabled: true, count: 3, template: "{{ x }}",
    });
    expect(yaml).toBe([
      'to: "on"', 'from: "off"', 'at: "10:30:00"', 'flag: "yes"', 'number: "1_000"', 'day: "2020-01-01"', 'equals: "="',
      '"on": 1', "alias: Licht an", "enabled: true", "count: 3", 'template: "{{ x }}"', "",
    ].join("\n"));
  });
});

describe("Home Assistant value forms", () => {
  it("accepts YAML 1.1 style booleans for action options", () => {
    const automation = model(`
actions:
  - wait_template: "{{ x }}"
    timeout: 5
    continue_on_timeout: no
    continue_on_error: yes
  - stop: failed
    error: on
`);
    const outcomes = enumerateExecutionPaths(automation).map((path) => path.steps.at(-1)!.label);
    expect(outcomes.some((label) => label.endsWith("→ timeout"))).toBe(true);
    const graph = buildAutomationGraph(automation);
    expect(graph.nodes[1].subtitle).toContain("Continue on error");
    expect(graph.nodes.some((node) => node.label === "Timeout")).toBe(true);
    expect(graph.nodes.some((node) => node.subtitle === "Stops with error")).toBe(true);
    expect(analyzeAutomation(automation).insights.map((item) => item.message)).toContain("This stop action terminates the sequence as an error.");
  });

  it("renders duration objects completely and never as [object Object]", () => {
    const automation = model(`
triggers:
  - { trigger: state, entity_id: light.a, to: "on", for: { days: 1, hours: 2 } }
actions:
  - delay: { minutes: 5, milliseconds: 200 }
  - wait_template: "{{ x }}"
    timeout: { days: 1, minutes: 5 }
`);
    expect(automation.triggers[0].summary).toBe("light.a: → on for d=1 h=2");
    expect(automation.actions[0].summary).toBe("Delay m=5 ms=200");
    const text = JSON.stringify([buildAutomationGraph(automation), explainAutomation(automation)]);
    expect(text).not.toContain("[object Object]");
    expect(text).toContain("timeout: d=1 m=5");
  });

  it("models stop and conversation response without a value, and template shorthand conditions", () => {
    const automation = model(`
actions:
  - condition: "{{ is_state('light.a', 'on') }}"
  - set_conversation_response:
  - stop:
`);
    expect(automation.actions.map((item) => item.kind)).toEqual(["inline-condition", "conversation-response", "stop"]);
    expect(automation.actions.map((item) => item.summary)).toEqual(["Template condition", "Set conversation response", "Stop"]);
    expect(lintAutomation(automation).some((issue) => issue.ruleId === "HAL007")).toBe(false);
  });
});
