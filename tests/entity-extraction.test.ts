import { describe, expect, it } from "vitest";
import { analyzeAutomation } from "../packages/analyzer/src/index";
import { buildAutomationGraph } from "../packages/graph/src/index";
import { parseAutomationYaml } from "../packages/parser/src/index";

const analyze = (yaml: string) => {
  const automation = parseAutomationYaml(yaml).automation;
  return { automation, ...analyzeAutomation(automation) };
};

describe("static entity extraction", () => {
  it("finds every entity Home Assistant itself reports as referenced", () => {
    // Expected list taken from search/related of a real Home Assistant 2026.12.3 instance.
    const { entities, targets, automation } = analyze(`
triggers:
  - { trigger: time, at: input_datetime.wake }
  - { trigger: numeric_state, entity_id: input_number.n, above: input_number.limit }
  - { trigger: state, entity_id: "input_boolean.a, input_boolean.c" }
conditions:
  - { condition: state, entity_id: input_select.mode, state: home }
actions:
  - { action: input_boolean.turn_on, data: { entity_id: "input_boolean.b, input_boolean.c" } }
`);
    const expected = ["input_boolean.a", "input_boolean.b", "input_boolean.c", "input_datetime.wake", "input_number.limit", "input_number.n", "input_select.mode"];
    expect(entities).toEqual(expected);
    expect(targets.find((target) => target.kind === "entity")!.ids).toContain("input_boolean.b");
    expect(targets.flatMap((target) => target.ids).some((id) => id.includes(","))).toBe(false);
    expect(automation.actions[0].summary).toBe("input_boolean.turn_on → input_boolean.b, input_boolean.c");
  });

  it("supports offsets, zones and lists without mistaking numbers or times for entities", () => {
    const { entities, entityUsages } = analyze(`
triggers:
  - trigger: time
    at: ["07:30:00", { entity_id: sensor.alarm, offset: "-00:05:00" }]
  - { trigger: zone, entity_id: person.a, zone: zone.home, event: enter }
  - { trigger: numeric_state, entity_id: sensor.t, above: "20.5", below: 30 }
`);
    expect(entities).toEqual(["person.a", "sensor.alarm", "sensor.t", "zone.home"]);
    expect(entityUsages["zone.home"]).toEqual(["triggers.1"]);
  });

  it("reads index, filter and list forms in templates", () => {
    const { entities } = analyze(`
conditions:
  - "{{ states['light.a'].state == 'on' }}"
  - "{{ 'light.b' | states == 'on' or 'light.c'|has_value }}"
  - "{{ expand(['light.d', 'light.e']) | list | count > 0 }}"
  - "{{ ['light.f', 'light.g'] | expand | list | count > 0 }}"
  - "{{ area_name('light.h') }}"
actions:
  - action: "{{ 'light.turn_on' if x else 'light.turn_off' }}"
`);
    expect(entities).toEqual(["light.a", "light.b", "light.c", "light.d", "light.e", "light.f", "light.g", "light.h"]);
  });

  it("shows excluded targets separately from the actual targets", () => {
    const { automation, targets } = analyze(`
actions:
  - action: light.turn_off
    target: { area_id: kitchen, exclude: { entity_id: light.night } }
`);
    expect(targets).toEqual([{ kind: "area", ids: ["kitchen"] }]);
    expect(buildAutomationGraph(automation).nodes[1].subtitle).toBe("light.turn_off · Except → light.night");
  });
});
