import { getEnablementState, waitHasBranches } from "@ha-lens/model";
import type { AutomationModel, ExecutionPath, PathStep, SequenceItem } from "@ha-lens/model";

interface PathState {
  steps: PathStep[];
  terminal: boolean;
  /** A false condition ended the current nested sequence, but not the automation. */
  leftSequence?: boolean;
  outcome?: "stopped" | "truncated";
}

const cloneWith = (state: PathState, step: PathStep): PathState => ({ ...state, steps: [...state.steps, step] });

function capped(states: PathState[], maxPaths: number): PathState[] {
  return states.slice(0, maxPaths - 1).concat({
    steps: [{ nodeId: "path-limit", label: `Path expansion capped at ${maxPaths}` }],
    terminal: true,
    outcome: "truncated",
  });
}

function bounded(states: PathState[], maxPaths: number): PathState[] {
  return states.length <= maxPaths ? states : capped(states, maxPaths);
}

/** Home Assistant ends only the nested sequence on a false condition, then resumes after its block. */
function expandNested(items: SequenceItem[], input: PathState[], maxPaths: number): PathState[] {
  return expandSequence(items, input, maxPaths, true).map((state) =>
    state.leftSequence ? { ...state, leftSequence: false } : state);
}

function expandSequence(items: SequenceItem[], input: PathState[], maxPaths: number, nested = false): PathState[] {
  let states = input;

  for (const item of items) {
    const enablement = getEnablementState(item.raw);
    if (enablement === "disabled") continue;
    const dynamicEnabled = enablement === "dynamic";
    const next: PathState[] = [];
    for (const state of states) {
      if (state.terminal || state.leftSequence) {
        next.push(state);
        continue;
      }

      if (dynamicEnabled) {
        next.push(cloneWith(state, {
          nodeId: item.id,
          label: `${item.summary} → skipped`,
          detail: "enabled template evaluated false at runtime",
        }));
      }

      if (item.kind === "service") {
        next.push(cloneWith(state, { nodeId: item.id, label: item.summary, detail: item.action }));
      } else if (item.kind === "device-action") {
        next.push(cloneWith(state, {
          nodeId: item.id,
          label: item.summary,
          detail: `${item.domain}.${item.actionType}`,
        }));
      } else if (item.kind === "stop") {
        const stopped = cloneWith(state, { nodeId: item.id, label: item.summary });
        next.push({ ...stopped, terminal: true, outcome: "stopped" });
      } else if (item.kind === "inline-condition") {
        next.push(cloneWith(state, { nodeId: item.id, label: `${item.summary} → true` }));
        const failed = cloneWith(state, {
          nodeId: item.id,
          label: `${item.summary} → false`,
          detail: nested ? "Only this nested sequence ends here" : "Execution stops here",
        });
        next.push(nested ? { ...failed, leftSequence: true } : { ...failed, terminal: true, outcome: "stopped" });
      } else if (item.kind === "if") {
        const yes = cloneWith(state, { nodeId: item.id, label: `${item.summary} → true` });
        const no = cloneWith(state, { nodeId: item.id, label: `${item.summary} → false` });
        next.push(...expandNested(item.then, [yes], maxPaths));
        next.push(...expandNested(item.else, [no], maxPaths));
      } else if (item.kind === "choose") {
        item.choices.forEach((choice, index) => {
          const chosen = cloneWith(state, {
            nodeId: item.id,
            label: `${item.summary} → ${choice.alias || choice.conditions.map((condition) => condition.summary).join(" · ") || `option ${index + 1}`}`,
            detail: index > 0 ? "Earlier options did not match" : undefined,
          });
          next.push(...expandNested(choice.sequence, [chosen], maxPaths));
        });
        if (item.default.length) {
          const fallback = cloneWith(state, { nodeId: item.id, label: `${item.summary} → default`, detail: "No option matched" });
          next.push(...expandNested(item.default, [fallback], maxPaths));
        } else {
          next.push(cloneWith(state, { nodeId: item.id, label: `${item.summary} → no match`, detail: "Continue after choose" }));
        }
      } else if (item.kind === "wait" && item.timeout != null && !item.continueOnTimeout) {
        next.push(cloneWith(state, { nodeId: item.id, label: `${item.summary} → completed` }));
        const timeout = cloneWith(state, { nodeId: item.id, label: `${item.summary} → timeout`, detail: "continue_on_timeout: false" });
        next.push({ ...timeout, terminal: true, outcome: "stopped" });
      } else if (item.kind === "wait" && waitHasBranches(item)) {
        const completed = cloneWith(state, { nodeId: item.id, label: `${item.summary} → completed` });
        const timedOut = cloneWith(state, { nodeId: item.id, label: `${item.summary} → timeout` });
        next.push(...expandNested(item.onComplete, [completed], maxPaths));
        next.push(...expandNested(item.onTimeout, [timedOut], maxPaths));
      } else if (item.kind === "repeat") {
        next.push(cloneWith(state, { nodeId: item.id, label: item.summary, detail: "Loop shown symbolically" }));
      } else if (item.kind === "parallel") {
        next.push(cloneWith(state, { nodeId: item.id, label: item.summary, detail: "Parallel branches shown symbolically" }));
      } else if (item.kind === "sequence") {
        const nested = cloneWith(state, { nodeId: item.id, label: item.summary });
        next.push(...expandNested(item.sequence, [nested], maxPaths));
      } else if (item.kind === "event") {
        next.push(cloneWith(state, { nodeId: item.id, label: item.summary, detail: `event:${item.eventType}` }));
      } else if (item.kind === "conversation-response") {
        next.push(cloneWith(state, { nodeId: item.id, label: item.summary, detail: "conversation.response" }));
      } else {
        next.push(cloneWith(state, { nodeId: item.id, label: item.summary }));
      }
    }
    states = bounded(next, maxPaths);
  }

  return states;
}

/**
 * Many triggers times many conditions can produce more failing paths than the cap allows.
 * Keep a share for them, spread evenly over the conditions, so real runs stay visible.
 */
function selectFailures(failures: PathState[], otherCount: number, maxPaths: number): PathState[] {
  if (failures.length + otherCount <= maxPaths) return failures;
  const room = Math.max(Math.floor(maxPaths / 4), maxPaths - 1 - otherCount);
  if (failures.length <= room) return failures;

  const groups = new Map<string, PathState[]>();
  for (const state of failures) {
    const nodeId = state.steps.at(-1)!.nodeId;
    groups.set(nodeId, [...(groups.get(nodeId) ?? []), state]);
  }
  const selected = new Set<PathState>();
  for (let index = 0; selected.size < room; index += 1) {
    for (const group of groups.values()) {
      if (group[index] && selected.size < room) selected.add(group[index]);
    }
  }
  return failures.filter((state) => selected.has(state));
}

function pathTitle(state: PathState, index: number): string {
  if (state.outcome === "truncated") return "Additional paths";

  const last = state.steps.at(-1);
  if (!last) return `Path ${index + 1}`;

  if (state.outcome === "stopped") {
    const stopAt = last.label
      .replace(/\s*→\s*false$/, "")
      .replace(/\s*→\s*timeout$/, "");
    return `Stops at ${stopAt}`;
  }

  const terminalAction = [...state.steps]
    .reverse()
    .find((step) => step.detail && /^[a-z0-9_]+\.[a-z0-9_]+$/i.test(step.detail));

  if (terminalAction) return terminalAction.label;

  return `Completes: ${last.label
    .replace(/\s*→\s*true$/, "")
    .replace(/\s*→\s*(?:completed|timeout)$/, "")}`;
}

export function enumerateExecutionPaths(automation: AutomationModel, maxPaths = 64): ExecutionPath[] {
  const enabledTriggers = automation.triggers.filter((trigger) => getEnablementState(trigger.raw) !== "disabled");
  const triggerStates: PathState[] = automation.triggers.length
    ? enabledTriggers.map((trigger) => ({
        steps: [{
          nodeId: trigger.id,
          label: trigger.alias || trigger.summary,
          detail: getEnablementState(trigger.raw) === "dynamic"
            ? "enabled template must evaluate true at runtime"
            : undefined,
        }],
        terminal: false,
      }))
    : [{ steps: [{ nodeId: "manual", label: "Manual / unspecified trigger" }], terminal: false }];

  let active = triggerStates;
  const terminal: PathState[] = [];
  for (const condition of automation.conditions) {
    const summary = condition.alias || condition.summary;
    const enablement = getEnablementState(condition.raw);
    if (enablement === "disabled") continue;
    const nextActive: PathState[] = [];
    for (const state of active) {
      if (enablement === "dynamic") {
        nextActive.push(cloneWith(state, {
          nodeId: condition.id,
          label: `${summary} → skipped`,
          detail: "enabled template evaluated false at runtime",
        }));
      }
      nextActive.push(cloneWith(state, { nodeId: condition.id, label: `${summary} → true` }));
      const failed = cloneWith(state, { nodeId: condition.id, label: `${summary} → false`, detail: "Top-level condition stops the automation" });
      terminal.push({ ...failed, terminal: true, outcome: "stopped" });
    }
    active = bounded(nextActive, maxPaths);
  }

  const expanded = expandSequence(automation.actions, active, maxPaths);
  const failures = selectFailures(terminal, expanded.length, maxPaths);
  const known = [...failures, ...expanded.filter((state) => state.outcome !== "truncated")];
  const incomplete = failures.length < terminal.length || known.length > maxPaths
    || expanded.some((state) => state.outcome === "truncated");
  const all = incomplete ? capped(known, maxPaths) : known;

  return all.map((state, index) => ({
    id: `path-${index + 1}`,
    title: pathTitle(state, index),
    outcome: state.outcome ?? "completed",
    steps: state.steps,
  }));
}
