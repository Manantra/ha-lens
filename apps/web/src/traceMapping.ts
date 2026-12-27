import type {
  AutomationGraph,
  AutomationModel,
  ConditionNode,
  SequenceItem,
} from "@ha-lens/model";

export interface TraceStepLike {
  path: string;
  occurrence?: number;
  repeatIndex?: number | null;
  result?: unknown;
  error?: string | null;
}

function rootNormalizedSegments(path: string): string[] {
  const parts = path.split("/").filter(Boolean);
  if (!parts.length) return [];

  if (parts[0] === "trigger") parts[0] = "triggers";
  else if (parts[0] === "condition") parts[0] = "conditions";
  else if (parts[0] === "action") parts[0] = "actions";

  return parts;
}

export function canonicalTraceSegments(path: string): string[] {
  const parts = rootNormalizedSegments(path);
  const output: string[] = [];

  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];

    // Home Assistant traces if-conditions under if/condition/<index>,
    // while HA Lens semantic condition IDs use if.<index>.
    if (part === "if" && parts[index + 1] === "condition") {
      output.push(part);
      index += 1;
      continue;
    }

    // Home Assistant traces each parallel branch as
    // parallel/<branch>/sequence/<step>. HA Lens stores branch steps as
    // parallel.<branch>.<step>.
    if (
      part === "parallel"
      && /^\d+$/.test(parts[index + 1] ?? "")
      && parts[index + 2] === "sequence"
    ) {
      output.push(part, parts[index + 1]);
      index += 2;
      continue;
    }

    output.push(part);
  }

  return output;
}

function candidateIds(parts: string[]): string[] {
  const output: string[] = [];
  for (let end = parts.length; end > 0; end -= 1) {
    output.push(parts.slice(0, end).join("."));
  }
  return output;
}

function inlineConditionVariants(parts: string[]): string[][] {
  const variants: string[][] = [];
  for (let index = 0; index < parts.length; index += 1) {
    if (parts[index] !== "conditions") continue;

    const variant = [...parts];
    variant.splice(index, 0, "condition");
    variants.push(variant);
  }
  return variants;
}

function traceCandidates(path: string): string[] {
  const canonical = canonicalTraceSegments(path);
  const rootOnly = rootNormalizedSegments(path);
  const variants = [
    canonical,
    ...inlineConditionVariants(canonical),
    rootOnly,
    ...inlineConditionVariants(rootOnly),
  ];
  return [...new Set(variants.flatMap(candidateIds))]
    .sort((left, right) => right.split(".").length - left.split(".").length);
}

function resolveTracePath(path: string, ids: Iterable<string>): string | null {
  const available = new Set(ids);
  for (const candidate of traceCandidates(path)) {
    if (available.has(candidate)) return candidate;
  }
  return null;
}

export function tracePathToNodeId(path: string, nodeIds: Iterable<string>): string | null {
  return resolveTracePath(path, nodeIds);
}

export function tracePathToSemanticId(path: string, semanticIds: Iterable<string>): string | null {
  return resolveTracePath(path, semanticIds);
}

export function traceNodeIds(paths: string[], nodeIds: Iterable<string>): Set<string> {
  const available = [...nodeIds];
  const output = new Set<string>();
  for (const path of paths) {
    const nodeId = tracePathToNodeId(path, available);
    if (nodeId) output.add(nodeId);
  }
  return output;
}

function addConditionLabels(condition: ConditionNode, labels: Map<string, string>) {
  labels.set(condition.id, condition.alias || condition.summary);
  condition.children?.forEach((child) => addConditionLabels(child, labels));
}

function addSequenceLabels(items: SequenceItem[], labels: Map<string, string>) {
  for (const item of items) {
    labels.set(item.id, item.alias || item.summary);

    if (item.kind === "if") {
      item.conditions.forEach((condition) => addConditionLabels(condition, labels));
      addSequenceLabels(item.then, labels);
      addSequenceLabels(item.else, labels);
    } else if (item.kind === "choose") {
      for (const choice of item.choices) {
        choice.conditions.forEach((condition) => addConditionLabels(condition, labels));
        addSequenceLabels(choice.sequence, labels);
      }
      addSequenceLabels(item.default, labels);
    } else if (item.kind === "repeat") {
      addSequenceLabels(item.sequence, labels);
    } else if (item.kind === "parallel") {
      item.branches.forEach((branch) => addSequenceLabels(branch, labels));
    } else if (item.kind === "sequence") {
      addSequenceLabels(item.sequence, labels);
    } else if (item.kind === "wait") {
      addSequenceLabels(item.onComplete, labels);
      addSequenceLabels(item.onTimeout, labels);
    } else if (item.kind === "inline-condition") {
      addConditionLabels(item.condition, labels);
    }
  }
}


function buildSequenceItemIndex(automation: AutomationModel): Map<string, SequenceItem> {
  const index = new Map<string, SequenceItem>();

  const visit = (items: SequenceItem[]) => {
    for (const item of items) {
      index.set(item.id, item);
      if (item.kind === "if") {
        visit(item.then);
        visit(item.else);
      } else if (item.kind === "choose") {
        item.choices.forEach((choice) => visit(choice.sequence));
        visit(item.default);
      } else if (item.kind === "repeat") {
        visit(item.sequence);
      } else if (item.kind === "parallel") {
        item.branches.forEach(visit);
      } else if (item.kind === "sequence") {
        visit(item.sequence);
      } else if (item.kind === "wait") {
        visit(item.onComplete);
        visit(item.onTimeout);
      }
    }
  };

  visit(automation.actions);
  return index;
}

function pushContext(output: string[], value: string | null | undefined) {
  if (!value || output[output.length - 1] === value) return;
  output.push(value);
}

function controlContext(item: SequenceItem | undefined, fallback: string): string {
  if (!item?.alias) return fallback;
  return `${fallback} · ${item.alias}`;
}

/**
 * Turn Home Assistant's runtime path into a human-readable structural breadcrumb.
 * Only structure explicitly present in the trace path is described; this never
 * infers untaken branches or runtime decisions that Home Assistant did not report.
 */
export function buildTraceBreadcrumb(
  automation: AutomationModel,
  path: string,
  repeatIndex?: number | null,
): string[] {
  const parts = path.split("/").filter(Boolean);
  if (parts[0] !== "action" || !/^\d+$/.test(parts[1] ?? "")) return [];

  const items = buildSequenceItemIndex(automation);
  const output: string[] = [];
  let currentId = `actions.${parts[1]}`;
  let cursor = 2;

  while (cursor < parts.length) {
    const token = parts[cursor];
    const current = items.get(currentId);

    if ((token === "then" || token === "else") && /^\d+$/.test(parts[cursor + 1] ?? "")) {
      if (current?.kind === "if") pushContext(output, controlContext(current, "If"));
      pushContext(output, token === "then" ? "Then" : "Else");
      currentId = `${currentId}.${token}.${parts[cursor + 1]}`;
      cursor += 2;
      continue;
    }

    if (token === "if") {
      if (current?.kind === "if") pushContext(output, controlContext(current, "If"));
      if (parts[cursor + 1] === "condition" && /^\d+$/.test(parts[cursor + 2] ?? "")) {
        currentId = `${currentId}.if.${parts[cursor + 2]}`;
        cursor += 3;
      } else {
        cursor += 1;
      }
      continue;
    }

    if (token === "choose" && /^\d+$/.test(parts[cursor + 1] ?? "")) {
      const choiceIndex = Number(parts[cursor + 1]);
      if (current?.kind === "choose") {
        const choice = current.choices[choiceIndex];
        const choiceLabel = choice?.alias || `Option ${choiceIndex + 1}`;
        const prefix = current.alias ? `Choose · ${current.alias}` : "Choose";
        pushContext(output, `${prefix} · ${choiceLabel}`);
      } else {
        pushContext(output, `Choose · Option ${choiceIndex + 1}`);
      }

      if (parts[cursor + 2] === "sequence" && /^\d+$/.test(parts[cursor + 3] ?? "")) {
        currentId = `${currentId}.choose.${choiceIndex}.sequence.${parts[cursor + 3]}`;
        cursor += 4;
      } else {
        cursor += 2;
      }
      continue;
    }

    if (token === "default" && /^\d+$/.test(parts[cursor + 1] ?? "")) {
      if (current?.kind === "choose") {
        pushContext(output, current.alias ? `Choose · ${current.alias} · Default` : "Choose · Default");
      } else {
        pushContext(output, "Choose · Default");
      }
      currentId = `${currentId}.default.${parts[cursor + 1]}`;
      cursor += 2;
      continue;
    }

    if ((token === "on_complete" || token === "on_timeout") && /^\d+$/.test(parts[cursor + 1] ?? "")) {
      pushContext(output, controlContext(current, "Wait"));
      pushContext(output, token === "on_complete" ? "On complete" : "On timeout");
      currentId = `${currentId}.${token}.${parts[cursor + 1]}`;
      cursor += 2;
      continue;
    }

    if (token === "repeat") {
      const base = controlContext(current, "Repeat");
      pushContext(output, repeatIndex && repeatIndex > 0 ? `${base} · iteration ${repeatIndex}` : base);
      if (parts[cursor + 1] === "sequence" && /^\d+$/.test(parts[cursor + 2] ?? "")) {
        currentId = `${currentId}.repeat.sequence.${parts[cursor + 2]}`;
        cursor += 3;
      } else {
        cursor += 1;
      }
      continue;
    }

    if (token === "parallel" && /^\d+$/.test(parts[cursor + 1] ?? "")) {
      const branchIndex = Number(parts[cursor + 1]);
      const base = controlContext(current, "Parallel");
      pushContext(output, `${base} · Branch ${branchIndex + 1}`);
      if (parts[cursor + 2] === "sequence" && /^\d+$/.test(parts[cursor + 3] ?? "")) {
        currentId = `${currentId}.parallel.${branchIndex}.${parts[cursor + 3]}`;
        cursor += 4;
      } else {
        cursor += 2;
      }
      continue;
    }

    if (token === "sequence" && /^\d+$/.test(parts[cursor + 1] ?? "")) {
      if (current?.kind === "sequence") pushContext(output, controlContext(current, "Sequence"));
      currentId = `${currentId}.sequence.${parts[cursor + 1]}`;
      cursor += 2;
      continue;
    }

    cursor += 1;
  }

  return output;
}

export function buildTraceSemanticLabels(automation: AutomationModel): Map<string, string> {
  const labels = new Map<string, string>();
  automation.triggers.forEach((trigger) => labels.set(trigger.id, trigger.alias || trigger.summary));
  automation.conditions.forEach((condition) => addConditionLabels(condition, labels));
  addSequenceLabels(automation.actions, labels);
  return labels;
}

function resultRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function edgeIdByBranch(graph: AutomationGraph, source: string, branch: string): string | null {
  return graph.edges.find((edge) => edge.source === source && edge.branch === branch)?.id ?? null;
}

/**
 * Only the node's own trace element (or the aggregated `<node>/if` element) states the
 * outcome. Deeper elements describe single conditions, whose results may well differ.
 */
function isOwnOutcome(path: string, nodeId: string): boolean {
  const own = canonicalTraceSegments(path).join(".");
  return own === nodeId || own === `${nodeId}.if`;
}

function wasSkipped(step: TraceStepLike): boolean {
  return resultRecord(step.result)?.enabled === false;
}

function runtimeBranch(step: TraceStepLike): string | null {
  const result = resultRecord(step.result);
  if (!result) return null;

  const choice = result.choice;
  if (choice === "then") return "true";
  if (choice === "else") return "false";
  if (choice === "default") return "default";
  if (choice != null) return /^\d+$/.test(String(choice)) ? `choose:${Number(choice)}` : null;

  if (result.timeout === true) return "timeout";
  const wait = resultRecord(result.wait);
  if (typeof wait?.completed === "boolean") return wait.completed ? "completed" : "timeout";
  return typeof result.result === "boolean" ? String(result.result) : null;
}

export function traceBranchEdgeIds(
  steps: TraceStepLike[],
  graph: AutomationGraph,
): Set<string> {
  const output = new Set<string>();
  const nodeIds = graph.nodes.map((node) => node.id);

  for (const step of steps) {
    const nodeId = tracePathToNodeId(step.path, nodeIds);
    if (!nodeId || !isOwnOutcome(step.path, nodeId) || wasSkipped(step)) continue;

    // Home Assistant records no choice when a choose block matched nothing. `undefined`
    // means that results were not supplied at all, so nothing may be concluded from it.
    const branch = runtimeBranch(step)
      ?? (step.result !== undefined && !step.error ? "no-match" : null);
    const edgeId = branch ? edgeIdByBranch(graph, nodeId, branch) : null;
    if (edgeId) output.add(edgeId);
  }

  return output;
}

export interface ParallelTraceCoverage {
  observedBranchIndexes: Set<number>;
  totalBranches: number;
}

export interface TraceCoverage {
  /** Nodes that ran, including generated merge/stop/end nodes the run passed through. */
  executedNodeIds: Set<string>;
  /** Nodes Home Assistant reached but skipped because they were disabled. */
  skippedNodeIds: Set<string>;
  executedEdgeIds: Set<string>;
  takenEdgeIds: Set<string>;
  notTakenEdgeIds: Set<string>;
  repeatIterationCounts: Map<string, number>;
  parallelBranchCoverage: Map<string, ParallelTraceCoverage>;
}

/**
 * Build a conservative last-run overlay.
 *
 * - executedNodeIds: graph nodes directly represented by Home Assistant trace paths
 * - takenEdgeIds: decision/wait edges explicitly selected by runtime results
 * - notTakenEdgeIds: sibling branch edges at a decision that produced a known outcome
 * - executedEdgeIds: explicit taken edges plus deterministic flow between executed nodes
 *
 * Nodes behind an untaken branch are intentionally not labelled "checked"; only the
 * branch edge itself receives that status. This avoids claiming runtime evaluation
 * that Home Assistant did not report.
 */
function parentControlPath(
  path: string,
  token: "repeat" | "parallel",
): { parentPath: string; tokenIndex: number; parts: string[] } | null {
  const parts = path.split("/").filter(Boolean);
  const tokenIndex = parts.lastIndexOf(token);
  if (tokenIndex <= 0) return null;
  return {
    parentPath: parts.slice(0, tokenIndex).join("/"),
    tokenIndex,
    parts,
  };
}

function repeatIterationCounts(
  steps: TraceStepLike[],
  graph: AutomationGraph,
  executedNodeIds: Set<string>,
): Map<string, number> {
  const nodeIds = graph.nodes.map((node) => node.id);
  const output = new Map<string, number>();

  for (const node of graph.nodes) {
    if (node.kind === "loop" && executedNodeIds.has(node.id)) {
      output.set(node.id, 0);
    }
  }

  for (const step of steps) {
    const control = parentControlPath(step.path, "repeat");
    if (!control || control.parts[control.tokenIndex + 1] !== "sequence") continue;

    const nodeId = tracePathToNodeId(control.parentPath, nodeIds);
    if (!nodeId || !output.has(nodeId)) continue;

    const observedIteration = typeof step.repeatIndex === "number" && step.repeatIndex > 0
      ? step.repeatIndex
      : (step.occurrence ?? 0) + 1;

    output.set(nodeId, Math.max(output.get(nodeId) ?? 0, observedIteration));
  }

  return output;
}

function parallelBranchCoverage(
  steps: TraceStepLike[],
  graph: AutomationGraph,
  executedNodeIds: Set<string>,
): Map<string, ParallelTraceCoverage> {
  const nodeIds = graph.nodes.map((node) => node.id);
  const output = new Map<string, ParallelTraceCoverage>();

  for (const node of graph.nodes) {
    if (node.kind !== "parallel" || !executedNodeIds.has(node.id)) continue;
    const totalBranches = graph.edges.filter(
      (edge) => edge.source === node.id && edge.branch?.startsWith("parallel:"),
    ).length;
    output.set(node.id, { observedBranchIndexes: new Set<number>(), totalBranches });
  }

  for (const step of steps) {
    const control = parentControlPath(step.path, "parallel");
    if (!control) continue;

    const branchIndexText = control.parts[control.tokenIndex + 1];
    const sequenceToken = control.parts[control.tokenIndex + 2];
    if (!/^\d+$/.test(branchIndexText ?? "") || sequenceToken !== "sequence") continue;

    const nodeId = tracePathToNodeId(control.parentPath, nodeIds);
    const coverage = nodeId ? output.get(nodeId) : undefined;
    if (!coverage) continue;

    coverage.observedBranchIndexes.add(Number(branchIndexText));
  }

  return output;
}

export function buildTraceCoverage(
  steps: TraceStepLike[],
  graph: AutomationGraph,
  scriptExecution?: string | null,
): TraceCoverage {
  const nodeIds = graph.nodes.map((node) => node.id);
  const executedNodeIds = traceNodeIds(
    steps.filter((step) => !wasSkipped(step)).map((step) => step.path),
    nodeIds,
  );
  const skippedNodeIds = new Set(
    [...traceNodeIds(steps.filter(wasSkipped).map((step) => step.path), nodeIds)]
      .filter((nodeId) => !executedNodeIds.has(nodeId)),
  );
  const takenEdgeIds = traceBranchEdgeIds(steps, graph);
  const notTakenEdgeIds = new Set<string>();
  const repeats = repeatIterationCounts(steps, graph, executedNodeIds);
  const parallels = parallelBranchCoverage(steps, graph, executedNodeIds);

  const takenSources = new Set<string>();
  for (const edge of graph.edges) {
    if (takenEdgeIds.has(edge.id)) takenSources.add(edge.source);
  }
  for (const edge of graph.edges) {
    if (takenSources.has(edge.source) && edge.branch && !takenEdgeIds.has(edge.id)) {
      notTakenEdgeIds.add(edge.id);
    }
  }

  // A step that raised an error only leads on when the run as a whole still finished.
  const failedNodeIds = new Set<string>();
  if (scriptExecution !== "finished") {
    for (const step of steps) {
      const nodeId = step.error ? tracePathToNodeId(step.path, nodeIds) : null;
      if (nodeId) failedNodeIds.add(nodeId);
    }
  }

  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const executedEdgeIds = new Set<string>();
  const isRuntimeNode = (nodeId: string) => !nodeId.startsWith("virtual-");

  // Generated merge/stop/end nodes have no trace element of their own. They count as
  // reached once an executed edge leads into them, so walk until nothing changes.
  for (let changed = true; changed;) {
    changed = false;
    for (const edge of graph.edges) {
      if (executedEdgeIds.has(edge.id) || notTakenEdgeIds.has(edge.id)) continue;
      const taken = takenEdgeIds.has(edge.id);
      const sourcePassed = executedNodeIds.has(edge.source) || skippedNodeIds.has(edge.source);
      if (!sourcePassed || (failedNodeIds.has(edge.source) && !taken)) continue;

      const target = nodeById.get(edge.target);
      let executed = taken || executedNodeIds.has(edge.target) || skippedNodeIds.has(edge.target);
      if (!executed && target && !isRuntimeNode(target.id)) {
        executed = target.kind === "merge" || (target.kind === "end" && scriptExecution === "finished");
      }
      if (edge.branch?.startsWith("parallel:")) {
        // Parallel is not a choice: branches without trace events stay "not reached".
        executed = parallels.get(edge.source)?.observedBranchIndexes.has(Number(edge.branch.slice(9))) ?? false;
      } else if (edge.branch === "loop") {
        executed = (repeats.get(edge.source) ?? 0) > 0;
      }
      if (!executed) continue;

      executedEdgeIds.add(edge.id);
      changed = true;
      if (target && !isRuntimeNode(target.id)) executedNodeIds.add(target.id);
    }
  }

  return {
    executedNodeIds,
    skippedNodeIds,
    executedEdgeIds,
    takenEdgeIds,
    notTakenEdgeIds,
    repeatIterationCounts: repeats,
    parallelBranchCoverage: parallels,
  };
}
