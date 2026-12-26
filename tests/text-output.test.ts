import { describe, expect, it } from "vitest";
import { buildAutomationDiff } from "../apps/web/src/automationDiff";
import { safeFilename } from "../apps/web/src/exportGraph";
import { localizeGeneratedGraphLabel, localizeGeneratedGraphSubtitle, localizeNarrative } from "../apps/web/src/i18n";
import { snapshotFilename } from "../apps/web/src/snapshot";
import { automationGraphToMermaid } from "../packages/exporter/src/index";
import { buildAutomationGraph } from "../packages/graph/src/index";
import { collectUserTexts, parseAutomationYaml } from "../packages/parser/src/index";
import { enumerateExecutionPaths } from "../packages/paths/src/index";

const model = (yaml: string) => parseAutomationYaml(yaml).automation;

describe("diff of control blocks", () => {
  it.each(["if: []\n    then: []", "choose: []", "repeat: { count: 2, sequence: [] }", "parallel: []"])(
    "reports option changes on %s",
    (block) => {
      for (const option of ["enabled: false", "continue_on_error: true", "note: hello"]) {
        const before = model(`actions:\n  - ${block}\n`);
        const after = model(`actions:\n  - ${block}\n    ${option}\n`);
        const diff = buildAutomationDiff(before, after, buildAutomationGraph(before), buildAutomationGraph(after));
        expect(diff.changes.map((change) => [change.status, change.detail]), option)
          .toEqual([["changed", `Changed: ${option.split(":")[0]}`]]);
      }
    },
  );
});

describe("Mermaid export", () => {
  it("escapes quotes and breaks lines the way Mermaid understands", () => {
    const text = automationGraphToMermaid(buildAutomationGraph(model(`
actions:
  - alias: 'Say "hi" <b> #1; C:\\n'
    action: notify.x
`)));
    expect(text).toContain('n_actions_0["Say #quot;hi#quot; #lt;b#gt; #35;1; C:\\n<br/>notify.x"]');
  });
});

describe("file names", () => {
  it("keeps names readable for the supported languages", () => {
    expect(safeFilename("Flurlicht für Gäste – Straße")).toBe("flurlicht-fur-gaste-strasse");
    expect(snapshotFilename("Flurlicht für Gäste")).toBe("flurlicht-fur-gaste.ha-lens.json");
    expect(safeFilename("Свет в коридоре")).toBe("свет-в-коридоре");
    expect(safeFilename("../..")).toBe("home-assistant-automation");
  });
});

describe("user texts stay untranslated", () => {
  const automation = model(`
triggers: [{ alias: Completed, trigger: event, event_type: go }]
actions:
  - { alias: Stop, action: light.turn_on }
  - if: [{ alias: Trigger, condition: state, entity_id: light.a, state: "on" }]
    then: []
`);

  it("uses aliases in paths and never translates them", () => {
    const userTexts = collectUserTexts(automation);
    const steps = enumerateExecutionPaths(automation)[0].steps.map((step) => localizeNarrative(step.label, "de", userTexts));
    expect(steps).toEqual(["Completed", "Stop", "Wenn / dann / sonst → wahr"]);
    expect(localizeNarrative("Completed", "de")).toBe("Abgeschlossen");
  });

  it("localizes new generated graph texts", () => {
    expect(localizeGeneratedGraphLabel("Stop", "de")).toBe("Stopp");
    expect(localizeGeneratedGraphSubtitle("light.turn_off · Except → light.night", "de")).toBe("light.turn_off · Außer → light.night");
  });
});
