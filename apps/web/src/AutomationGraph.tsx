import { useEffect, useMemo, useRef, useState } from "react";
import { Background, Controls, MiniMap, ReactFlow, type Edge, type Node, type ReactFlowInstance } from "@xyflow/react";
import type { AutomationGraph as AutomationGraphModel } from "@ha-lens/model";
import type { DiffStatus } from "./automationDiff";
import { LensNode } from "./LensNode";
import { localizeGeneratedEdgeLabel, type Language } from "./i18n";
import { layoutGraph } from "./layout";
import { RoutedEdge } from "./RoutedEdge";

const nodeTypes = { lens: LensNode };
const edgeTypes = { routed: RoutedEdge };
/** Space for the legend that floats over the top of the canvas. */
const LEGEND_HEIGHT = 52;
/** Low enough that "Fit all" really shows all of a large automation on a phone. */
const MIN_ZOOM = 0.05;

export interface TraceNodeBadge {
  label: string;
  tone?: "good" | "partial" | "neutral";
}

export interface GraphEntityIcon {
  entityId: string;
  label: string;
  icon?: string | null;
  path: string;
  secondaryPath?: string | null;
  viewBox?: string | null;
}

export function AutomationGraph({
  graph,
  language = "en",
  highlightedNodeIds,
  traceNodeIds,
  traceEdgeIds,
  traceNotTakenEdgeIds,
  traceNodeBadges,
  nodeEntityIcons,
  diffNodeStates,
  diffEdgeStates,
  diffActive = false,
  traceCoverageActive = false,
  focusNodeIds,
  refitKey,
  fitMode = "all",
}: {
  graph: AutomationGraphModel;
  language?: Language;
  highlightedNodeIds: Set<string>;
  traceNodeIds: Set<string>;
  traceEdgeIds?: Set<string>;
  traceNotTakenEdgeIds?: Set<string>;
  traceNodeBadges?: Map<string, TraceNodeBadge>;
  nodeEntityIcons?: Map<string, GraphEntityIcon[]>;
  diffNodeStates?: Map<string, DiffStatus>;
  diffEdgeStates?: Map<string, DiffStatus>;
  diffActive?: boolean;
  traceCoverageActive?: boolean;
  focusNodeIds?: Set<string>;
  refitKey?: string;
  fitMode?: "all" | "width";
}) {
  const [nodes, setNodes] = useState<Node[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [flow, setFlow] = useState<ReactFlowInstance<Node, Edge> | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const legendVisible = traceCoverageActive || diffActive;
  const generatedEdgeIds = useMemo(() => new Set(graph.edges.filter((edge) => edge.generatedLabel).map((edge) => edge.id)), [graph]);
  const structuralNodeIds = useMemo(
    () => new Set(
      graph.nodes
        .filter((node) => node.kind === "merge" || node.kind === "end")
        .map((node) => node.id),
    ),
    [graph],
  );

  useEffect(() => {
    let cancelled = false;
    layoutGraph(graph).then((layout) => {
      if (cancelled) return;
      setNodes(layout.nodes);
      setEdges(layout.edges);
    }).catch((error) => console.error("HA Lens graph layout failed", error));
    return () => {
      cancelled = true;
    };
  }, [graph]);

  useEffect(() => {
    if (!flow || !nodes.length) return;

    // React Flow updates its viewport dimensions through ResizeObserver.
    // Wait briefly so viewport calculations see the settled canvas size.
    const timer = window.setTimeout(() => {
      if (fitMode === "width") {
        const container = containerRef.current;
        if (!container) return;

        const bounds = flow.getNodesBounds(nodes.map((node) => node.id));
        if (bounds.width <= 0) return;

        const rect = container.getBoundingClientRect();
        const horizontalPadding = 32;
        const topPadding = legendVisible ? LEGEND_HEIGHT : 28;
        const usableWidth = Math.max(1, rect.width - horizontalPadding * 2);
        const zoom = Math.min(1.35, Math.max(0.2, usableWidth / bounds.width));
        const x = (rect.width - bounds.width * zoom) / 2 - bounds.x * zoom;
        const y = topPadding - bounds.y * zoom;

        void flow.setViewport({ x, y, zoom }, { duration: 260 });
        return;
      }

      void flow.fitView({
        nodes,
        padding: { top: legendVisible ? `${LEGEND_HEIGHT}px` : "28px", right: "28px", bottom: "28px", left: "56px" },
        duration: 260,
        minZoom: MIN_ZOOM,
        maxZoom: 1.35,
      });
    }, 120);

    return () => window.clearTimeout(timer);
  }, [fitMode, flow, focusNodeIds, legendVisible, nodes, refitKey]);

  const displayNodes = useMemo(
    () => nodes.map((node) => {
      const executed = traceCoverageActive && traceNodeIds.has(node.id);
      const notReached = traceCoverageActive
        && !executed
        && !structuralNodeIds.has(node.id);

      const runtimeBadge = traceCoverageActive ? traceNodeBadges?.get(node.id) : undefined;
      const diffStatus = diffActive ? diffNodeStates?.get(node.id) : undefined;

      return {
        ...node,
        data: {
          ...node.data,
          runtimeBadge: runtimeBadge?.label,
          runtimeBadgeTone: runtimeBadge?.tone,
          entityIcons: nodeEntityIcons?.get(node.id) ?? [],
          diffStatus,
          language,
        },
        className: [
          highlightedNodeIds.size && !highlightedNodeIds.has(node.id) ? "is-dimmed" : "",
          executed ? "is-traced is-run-executed" : "",
          notReached ? "is-run-not-reached" : "",
          diffStatus ? `is-diff-${diffStatus}` : "",
        ].filter(Boolean).join(" "),
      };
    }),
    [nodes, diffActive, diffNodeStates, language, highlightedNodeIds, nodeEntityIcons, structuralNodeIds, traceCoverageActive, traceNodeBadges, traceNodeIds],
  );
  const displayEdges = useMemo(
    () => edges.map((edge) => {
      const executed = traceCoverageActive && Boolean(traceEdgeIds?.has(edge.id));
      const notTaken = traceCoverageActive && Boolean(traceNotTakenEdgeIds?.has(edge.id));
      const notReached = traceCoverageActive && !executed && !notTaken;
      const diffStatus = diffActive ? diffEdgeStates?.get(edge.id) : undefined;

      return {
        ...edge,
        // Branches share segments; the path that ran must stay visible on top.
        zIndex: executed ? 1 : 0,
        label: generatedEdgeIds.has(edge.id) && typeof edge.label === "string" ? localizeGeneratedEdgeLabel(edge.label, language) : edge.label,
        className: [
          highlightedNodeIds.size && !(highlightedNodeIds.has(edge.source) && highlightedNodeIds.has(edge.target)) ? "is-dimmed" : "",
          executed ? "is-traced is-run-executed" : "",
          notTaken ? "is-run-not-taken" : "",
          notReached ? "is-run-not-reached" : "",
          diffStatus ? `is-diff-${diffStatus}` : "",
        ].filter(Boolean).join(" "),
      };
    }),
    [diffActive, diffEdgeStates, edges, generatedEdgeIds, highlightedNodeIds, language, traceCoverageActive, traceEdgeIds, traceNotTakenEdgeIds],
  );

  return (
    <div ref={containerRef} className="automation-graph" data-export-graph>
      <ReactFlow
        nodes={displayNodes}
        edges={displayEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onInit={setFlow}
        minZoom={MIN_ZOOM}
        maxZoom={1.8}
      >
        <Background gap={24} size={1} />
        <MiniMap pannable zoomable />
        <Controls />
      </ReactFlow>
    </div>
  );
}
