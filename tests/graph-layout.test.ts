import { describe, expect, it } from "vitest";
import { labelPoint, routedPath, type Point } from "../apps/web/src/edgeRoute";
import { formatQuantity } from "../apps/web/src/i18n";
import { layoutGraph, nodeSize } from "../apps/web/src/layout";
import { buildAutomationGraph } from "../packages/graph/src/index";
import { parseAutomationYaml } from "../packages/parser/src/index";

describe("graph layout", () => {
  it("routes edges around nodes they do not belong to", async () => {
    const graph = buildAutomationGraph(parseAutomationYaml(`
triggers: [{ trigger: event, event_type: go }]
actions:
  - if: [{ condition: state, entity_id: light.a, state: "on" }]
    then:
      - { condition: state, entity_id: light.b, state: "on" }
      - action: light.turn_on
      - action: light.toggle
  - action: light.turn_off
`).automation);
    const layout = await layoutGraph(graph);
    const boxes = new Map(layout.nodes.map((node) => {
      const size = nodeSize(graph.nodes.find((item) => item.id === node.id)!);
      return [node.id, { x: node.position.x, y: node.position.y, ...size }];
    }));
    for (const edge of layout.edges) {
      const from = boxes.get(edge.source)!;
      const to = boxes.get(edge.target)!;
      const points: Point[] = [
        { x: from.x + from.width / 2, y: from.y + from.height },
        ...(edge.data!.bendPoints as Point[]),
        { x: to.x + to.width / 2, y: to.y },
      ];
      for (let index = 1; index < points.length; index += 1) {
        const [a, b] = [points[index - 1], points[index]];
        for (const [id, box] of boxes) {
          if (id === edge.source || id === edge.target) continue;
          const crosses = Math.max(a.x, b.x) > box.x + 1 && Math.min(a.x, b.x) < box.x + box.width - 1
            && Math.max(a.y, b.y) > box.y + 1 && Math.min(a.y, b.y) < box.y + box.height - 1;
          expect(crosses, `${edge.source} -> ${edge.target} crosses ${id}`).toBe(false);
        }
      }
    }
  });

  it("places a loop body below its repeat node", async () => {
    const graph = buildAutomationGraph(parseAutomationYaml(`
actions:
  - action: a.b
  - repeat: { count: 2, sequence: [{ condition: state, entity_id: light.a, state: "on" }, { action: c.d }] }
  - action: e.f
`).automation);
    const { nodes } = await layoutGraph(graph);
    const y = (id: string) => nodes.find((node) => node.id === id)!.position.y;
    expect(y("actions.0")).toBeLessThan(y("actions.1"));
    expect(y("actions.1")).toBeLessThan(y("actions.1.repeat.sequence.0"));
    expect(y("actions.1.repeat.sequence.0")).toBeLessThan(y("actions.1.repeat.sequence.1"));
    expect(y("actions.1")).toBeLessThan(y("actions.2"));
  });

  it("reserves more height for long labels", () => {
    const node = { id: "a", kind: "action" as const, label: "x" };
    expect(nodeSize({ ...node, label: "x".repeat(110) }).height).toBeGreaterThan(nodeSize(node).height);
  });

  it("builds connected paths and separates branch labels", () => {
    const left = [{ x: 0, y: 0 }, { x: 0, y: 20 }, { x: -80, y: 20 }, { x: -80, y: 70 }];
    const right = left.map((point) => ({ x: -point.x, y: point.y }));
    expect(routedPath(left)).toMatch(/^M 0 0 .* L -80 70$/);
    expect(labelPoint(left).x).toBe(-80);
    expect(labelPoint(right).x).toBe(80);
  });

  it("uses the singular for one path", () => {
    expect(formatQuantity(1, "paths", "de")).toBe("1 Pfad");
    expect(formatQuantity(5, "paths", "pl")).toBe("5 ścieżek");
  });
});
