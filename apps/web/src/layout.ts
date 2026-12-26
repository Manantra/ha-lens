import ELK from "elkjs/lib/elk.bundled.js";
import type { ElkExtendedEdge } from "elkjs/lib/elk-api.js";
import type { Edge, Node } from "@xyflow/react";
import type { AutomationGraph, GraphNode } from "@ha-lens/model";

const elk = new ELK();
const WIDTH = 250;
const DEFAULT_HEIGHT = 104;
const LINE_HEIGHT = 17;
const CHARS_PER_LINE = 28;
/** Keep in step with the label clamp of .lens-node__label in styles.css. */
const MAX_LABEL_LINES = 4;

/** Sizes match .lens-node / .lens-node--merge so that edges meet the visible boxes. */
export function nodeSize(node: GraphNode): { width: number; height: number } {
  if (node.kind === "merge") return { width: 150, height: 58 };
  const lines = Math.min(MAX_LABEL_LINES, Math.ceil(node.label.length / CHARS_PER_LINE));
  return { width: WIDTH, height: DEFAULT_HEIGHT + Math.max(0, lines - 2) * LINE_HEIGHT };
}

export async function layoutGraph(graph: AutomationGraph): Promise<{ nodes: Node[]; edges: Edge[] }> {
  const result = await elk.layout({
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "DOWN",
      "elk.spacing.nodeNode": "48",
      "elk.layered.spacing.nodeNodeBetweenLayers": "70",
      "elk.edgeRouting": "ORTHOGONAL",
      // Every node has one handle per side, so route all its edges through that point.
      "elk.layered.mergeEdges": "true",
      // Keep branches in configuration order from left to right.
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
      // A loop body belongs below its repeat node; only the way back points upwards.
      "elk.layered.cycleBreaking.strategy": "MODEL_ORDER",
    },
    children: graph.nodes.map((node) => ({ id: node.id, ...nodeSize(node) })),
    edges: graph.edges.map((edge) => ({ id: edge.id, sources: [edge.source], targets: [edge.target] })),
  });

  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const nodes: Node[] = (result.children ?? []).map((item) => {
    const source = nodeById.get(item.id)!;
    return {
      id: item.id,
      position: { x: item.x ?? 0, y: item.y ?? 0 },
      data: { ...source },
      type: "lens",
    };
  });

  const routeById = new Map(((result.edges ?? []) as ElkExtendedEdge[]).map((edge) => {
    const section = edge.sections?.[0];
    return [edge.id, section ? section.bendPoints ?? [] : null];
  }));

  const edges: Edge[] = graph.edges.map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    label: edge.label,
    type: "routed",
    data: { bendPoints: routeById.get(edge.id) ?? null },
    animated: false,
  }));

  return { nodes, edges };
}
