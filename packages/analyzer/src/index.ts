import { booleanOption, compactValue, getEnablementState, hasDynamicTarget, waitHasBranches } from "@ha-lens/model";
import type { AnalysisResult, AutomationModel, ConditionNode, Insight, SequenceItem, TargetReference, TargetReferenceKind, TriggerNode, UnknownRecord } from "@ha-lens/model";

const entityHelper = "states|is_state|is_state_attr|state_attr|state_translated|state_attr_translated|has_value|expand|device_id|device_name|area_id|area_name|floor_id|floor_name|labels|config_entry_id|is_hidden_entity";
const quotedEntity = `["']([a-z_][a-z0-9_]*\\.[a-z0-9_]+)["']`;
const templateEntityPatterns = [
  new RegExp(`\\b(?:${entityHelper})\\(\\s*${quotedEntity}`, "gi"),
  new RegExp(`\\bstates\\[\\s*${quotedEntity}\\s*\\]`, "gi"),
  new RegExp(`${quotedEntity}\\s*\\|\\s*(?:${entityHelper})\\b`, "gi"),
];
const expandPatterns = [/\bexpand\(([^)]*)\)/gi, /\[([^\]]*)\]\s*\|\s*expand\b/gi];
const quotedEntityPattern = new RegExp(quotedEntity, "gi");
const dottedStatePattern = /\bstates\.([a-z0-9_]+)\.([a-z0-9_]+)\b/gi;
const entityIdPattern = /^[a-z_][a-z0-9_]*\.[a-z0-9_]+$/i;
const registryIdPattern = /^[a-f0-9]{20,}$/i;
/** Options that hold an entity ID or, just as validly, a plain time or number. */
const entityValueKeys = new Set(["at", "above", "below", "zone", "scene", "entity"]);
const scriptControlActions = new Set(["script.turn_on", "script.turn_off", "script.toggle", "script.reload"]);

function collectTemplateEntities(value: unknown, output: Set<string>) {
  if (typeof value === "string") {
    for (const pattern of templateEntityPatterns) {
      for (const match of value.matchAll(pattern)) output.add(match[1]);
    }
    for (const pattern of expandPatterns) {
      for (const match of value.matchAll(pattern)) {
        for (const entity of match[1].matchAll(quotedEntityPattern)) output.add(entity[1]);
      }
    }
    for (const match of value.matchAll(dottedStatePattern)) output.add(`${match[1]}.${match[2]}`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectTemplateEntities(item, output));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as UnknownRecord)) {
      collectKeyedEntities(key, child, output);
      collectTemplateEntities(child, output);
    }
  }
}

function collectKeyedEntities(key: string, value: unknown, output: Set<string>) {
  if (key === "entity_id" || entityValueKeys.has(key)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item !== "string") continue;
      for (const id of item.split(",").map((part) => part.trim())) {
        if (entityIdPattern.test(id) || (key === "entity_id" && registryIdPattern.test(id))) output.add(id);
      }
    }
  }
  if (
    (key === "action" || key === "service")
    && typeof value === "string"
    && value.startsWith("script.")
    && !scriptControlActions.has(value)
  ) {
    output.add(value);
  }
}

function countCondition(condition: ConditionNode): { count: number; decisions: number; depth: number } {
  const children = condition.children ?? [];
  const nested = children.map(countCondition);
  return {
    count: 1 + nested.reduce((sum, value) => sum + value.count, 0),
    decisions: (getEnablementState(condition.raw) === "disabled" ? 0 : 1) + nested.reduce((sum, value) => sum + value.decisions, 0),
    depth: 1 + Math.max(0, ...nested.map((value) => value.depth)),
  };
}

function inspectSequence(items: SequenceItem[], depth = 1): {
  actions: number;
  decisions: number;
  maxDepth: number;
  calls: string[];
  insights: Insight[];
} {
  let actions = 0;
  let decisions = 0;
  let maxDepth = depth;
  const calls: string[] = [];
  const insights: Insight[] = [];

  for (const item of items) {
    actions += 1;
    maxDepth = Math.max(maxDepth, depth);
    if (typeof item.raw.note === "string" && item.raw.note.trim()) {
      insights.push({ level: "info", nodeId: item.id, message: `Editor note: ${item.raw.note.trim()}` });
    }
    if (hasDynamicTarget(item.raw)) {
      insights.push({ level: "info", nodeId: item.id, message: "This action uses a templated target that Home Assistant resolves at runtime." });
    }
    if (booleanOption(item.raw.continue_on_error)) {
      insights.push({ level: "info", nodeId: item.id, message: "Home Assistant will continue to the next step if this action raises an error." });
    }
    if (typeof item.raw.response_variable === "string" && item.raw.response_variable.trim()) {
      insights.push({ level: "info", nodeId: item.id, message: `Response data is stored in variable ${item.raw.response_variable.trim()}.` });
    }
    if (item.kind === "stop" && booleanOption(item.raw.error)) {
      insights.push({ level: "warning", nodeId: item.id, message: "This stop action terminates the sequence as an error." });
    }
    const enablement = getEnablementState(item.raw);
    if (enablement === "disabled") {
      insights.push({ level: "info", nodeId: item.id, message: "This step is disabled in Home Assistant and is excluded from execution-path semantics." });
      continue;
    }
    if (enablement === "dynamic") {
      insights.push({
        level: "info",
        nodeId: item.id,
        message: "This step uses a templated enabled value. Home Assistant decides at runtime whether it runs; HA Lens models both run and skip possibilities.",
      });
    }
    if (item.kind === "service") calls.push(item.action);
    if (item.kind === "device-action") calls.push(`${item.domain}.${item.actionType} [device]`);
    if (item.kind === "unknown") insights.push({ level: "warning", nodeId: item.id, message: "Unsupported syntax is kept visible as an unknown node." });
    if (item.kind === "wait" && item.timeout == null) insights.push({ level: "info", nodeId: item.id, message: "This wait has no timeout and may pause indefinitely." });
    if (item.kind === "choose" && item.default.length === 0) insights.push({ level: "info", nodeId: item.id, message: "This choose block has no default. If no option matches, execution continues after it." });

    if (item.kind === "if") {
      decisions += 1;
      const thenInfo = inspectSequence(item.then, depth + 1);
      const elseInfo = inspectSequence(item.else, depth + 1);
      actions += thenInfo.actions + elseInfo.actions;
      decisions += thenInfo.decisions + elseInfo.decisions;
      maxDepth = Math.max(maxDepth, thenInfo.maxDepth, elseInfo.maxDepth);
      calls.push(...thenInfo.calls, ...elseInfo.calls);
      insights.push(...thenInfo.insights, ...elseInfo.insights);
    } else if (item.kind === "choose") {
      decisions += item.choices.length;
      for (const choice of item.choices) {
        const info = inspectSequence(choice.sequence, depth + 1);
        actions += info.actions;
        decisions += info.decisions;
        maxDepth = Math.max(maxDepth, info.maxDepth);
        calls.push(...info.calls);
        insights.push(...info.insights);
      }
      const fallback = inspectSequence(item.default, depth + 1);
      actions += fallback.actions;
      decisions += fallback.decisions;
      maxDepth = Math.max(maxDepth, fallback.maxDepth);
      calls.push(...fallback.calls);
      insights.push(...fallback.insights);
    } else if (item.kind === "repeat") {
      const info = inspectSequence(item.sequence, depth + 1);
      actions += info.actions;
      decisions += info.decisions;
      maxDepth = Math.max(maxDepth, info.maxDepth);
      calls.push(...info.calls);
      insights.push(...info.insights);
      insights.push({ level: "info", nodeId: item.id, message: "Repeat execution is shown symbolically; iteration count may depend on runtime state." });
    } else if (item.kind === "parallel") {
      insights.push({ level: "info", nodeId: item.id, message: "Parallel branches execute concurrently; path analysis keeps this block symbolic in v0.1." });
      for (const branch of item.branches) {
        const info = inspectSequence(branch, depth + 1);
        actions += info.actions;
        decisions += info.decisions;
        maxDepth = Math.max(maxDepth, info.maxDepth);
        calls.push(...info.calls);
        insights.push(...info.insights);
      }
    } else if (item.kind === "sequence") {
      const info = inspectSequence(item.sequence, depth + 1);
      actions += info.actions;
      decisions += info.decisions;
      maxDepth = Math.max(maxDepth, info.maxDepth);
      calls.push(...info.calls);
      insights.push(...info.insights);
    } else if (item.kind === "wait" && waitHasBranches(item)) {
      decisions += 1;
      for (const branch of [item.onComplete, item.onTimeout]) {
        const info = inspectSequence(branch, branch.length ? depth + 1 : depth);
        actions += info.actions;
        decisions += info.decisions;
        maxDepth = Math.max(maxDepth, info.maxDepth);
        calls.push(...info.calls);
        insights.push(...info.insights);
      }
    } else if (item.kind === "event") {
      calls.push(`event:${item.eventType}`);
    } else if (item.kind === "conversation-response") {
      calls.push("conversation.response");
    } else if (item.kind === "inline-condition") {
      decisions += 1;
    }
  }

  return { actions, decisions, maxDepth, calls, insights };
}

type EntityUsageDetail = { nodeId: string; context: string };
type EntityUsageMap = Map<string, EntityUsageDetail[]>;

function collectRecordEntities(raw: UnknownRecord, output: Set<string>, ignoredKeys: Set<string> = new Set()) {
  for (const [key, child] of Object.entries(raw)) {
    if (ignoredKeys.has(key)) continue;
    collectKeyedEntities(key, child, output);
    collectTemplateEntities(child, output);
  }
}

function recordEntityUsage(
  raw: UnknownRecord,
  nodeId: string,
  context: string,
  usage: EntityUsageMap,
  ignoredKeys: string[] = [],
) {
  const entities = new Set<string>();
  collectRecordEntities(raw, entities, new Set(ignoredKeys));
  for (const entity of entities) {
    const details = usage.get(entity) ?? [];
    if (!details.some((detail) => detail.nodeId === nodeId && detail.context === context)) {
      details.push({ nodeId, context });
    }
    usage.set(entity, details);
  }
}

function readableValue(value: unknown): string | null {
  if (value == null) return null;
  if (Array.isArray(value)) return value.map((item) => String(item)).join(" / ");
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

function triggerUsageContext(trigger: TriggerNode, index: number): string {
  const prefix = `Trigger ${index + 1}`;
  if (trigger.alias) return `${prefix} · ${trigger.alias}`;

  if (trigger.triggerType === "state") {
    const from = readableValue(trigger.raw.from);
    const to = readableValue(trigger.raw.to);
    const transition = from && to ? `${from} → ${to}` : to ? `→ ${to}` : from ? `${from} →` : "state change";
    return `${prefix} · State ${transition}`;
  }

  const type = trigger.triggerType
    .replaceAll("_", " ")
    .replace(/\s*\.\s*/g, " · ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
  return `${prefix} · ${type || "Trigger"}`;
}

function conditionLabel(condition: ConditionNode): string {
  if (condition.alias) return condition.alias;
  const labels: Record<string, string> = {
    state: "State condition",
    numeric_state: "Numeric state condition",
    template: "Template condition",
    time: "Time condition",
    sun: "Sun condition",
    trigger: "Trigger condition",
    zone: "Zone condition",
    device: "Device condition",
    and: "AND condition",
    or: "OR condition",
    not: "NOT condition",
  };
  return labels[condition.conditionType] ?? condition.summary;
}

function recordConditionUsage(
  condition: ConditionNode,
  graphNodeId: string,
  prefix: string[],
  usage: EntityUsageMap,
) {
  const label = conditionLabel(condition);
  const contextParts = [...prefix, label];
  recordEntityUsage(
    condition.raw,
    graphNodeId,
    contextParts.join(" → "),
    usage,
    condition.children?.length ? ["conditions"] : [],
  );
  for (const child of condition.children ?? []) {
    recordConditionUsage(child, graphNodeId, contextParts, usage);
  }
}

function recordSequenceUsage(items: SequenceItem[], usage: EntityUsageMap, prefix: string[] = []) {
  for (const item of items) {
    const itemLabel = item.kind === "service"
      ? (item.alias || `Action · ${item.action}`)
      : item.kind === "device-action"
        ? (item.alias || `Device action · ${item.summary}`)
        : (item.alias || item.summary);

    if (item.kind === "if") {
      recordEntityUsage(item.raw, item.id, [...prefix, itemLabel].join(" → "), usage, ["if", "then", "else"]);
      item.conditions.forEach((condition) => recordConditionUsage(condition, item.id, [...prefix, itemLabel], usage));
      recordSequenceUsage(item.then, usage, [...prefix, itemLabel, "Then"]);
      recordSequenceUsage(item.else, usage, [...prefix, itemLabel, "Else"]);
    } else if (item.kind === "choose") {
      recordEntityUsage(item.raw, item.id, [...prefix, itemLabel].join(" → "), usage, ["choose", "default"]);
      item.choices.forEach((choice, index) => {
        const choiceLabel = choice.alias || `Option ${index + 1}`;
        choice.conditions.forEach((condition) =>
          recordConditionUsage(condition, item.id, [...prefix, itemLabel, choiceLabel], usage)
        );
        recordSequenceUsage(choice.sequence, usage, [...prefix, itemLabel, choiceLabel]);
      });
      recordSequenceUsage(item.default, usage, [...prefix, itemLabel, "Default"]);
    } else if (item.kind === "repeat") {
      const repeatRaw = item.raw.repeat;
      if (repeatRaw && typeof repeatRaw === "object" && !Array.isArray(repeatRaw)) {
        recordEntityUsage(
          repeatRaw as UnknownRecord,
          item.id,
          [...prefix, itemLabel, "Loop control"].join(" → "),
          usage,
          ["sequence"],
        );
      }
      recordEntityUsage(item.raw, item.id, [...prefix, itemLabel].join(" → "), usage, ["repeat"]);
      recordSequenceUsage(item.sequence, usage, [...prefix, itemLabel, "Loop body"]);
    } else if (item.kind === "parallel") {
      recordEntityUsage(item.raw, item.id, [...prefix, itemLabel].join(" → "), usage, ["parallel"]);
      item.branches.forEach((branch, index) =>
        recordSequenceUsage(branch, usage, [...prefix, itemLabel, `Branch ${index + 1}`])
      );
    } else if (item.kind === "sequence") {
      recordEntityUsage(item.raw, item.id, [...prefix, itemLabel].join(" → "), usage, ["sequence"]);
      recordSequenceUsage(item.sequence, usage, [...prefix, itemLabel]);
    } else if (item.kind === "wait") {
      recordEntityUsage(item.raw, item.id, [...prefix, itemLabel].join(" → "), usage, ["on_complete", "on_timeout"]);
      recordSequenceUsage(item.onComplete, usage, [...prefix, itemLabel, "On complete"]);
      recordSequenceUsage(item.onTimeout, usage, [...prefix, itemLabel, "On timeout"]);
    } else if (item.kind === "inline-condition") {
      recordConditionUsage(item.condition, item.id, prefix, usage);
    } else {
      recordEntityUsage(item.raw, item.id, [...prefix, itemLabel].join(" → "), usage);
    }
  }
}

function summarizeSequence(items: SequenceItem[]): string {
  if (!items.length) return "nothing";
  const labels = items.slice(0, 3).map((item) => item.summary);
  const suffix = items.length > 3 ? ` and ${items.length - 3} more step${items.length - 3 === 1 ? "" : "s"}` : "";
  return labels.join(", ") + suffix;
}

export function explainAutomation(automation: AutomationModel): string[] {
  const lines: string[] = [];

  const enabledTriggers = automation.triggers.filter((trigger) => getEnablementState(trigger.raw) !== "disabled");
  if (enabledTriggers.length) {
    lines.push(`Starts when ${enabledTriggers.map((trigger) => trigger.summary).join(" or ")}.`);
    const disabledTriggerCount = automation.triggers.filter((trigger) => getEnablementState(trigger.raw) === "disabled").length;
    if (disabledTriggerCount) lines.push(`${disabledTriggerCount} configured trigger${disabledTriggerCount === 1 ? " is" : "s are"} disabled in Home Assistant.`);
    const dynamicTriggerCount = automation.triggers.filter((trigger) => getEnablementState(trigger.raw) === "dynamic").length;
    if (dynamicTriggerCount) lines.push(`${dynamicTriggerCount} configured trigger${dynamicTriggerCount === 1 ? " uses" : "s use"} templated enabled state and can start the automation only when Home Assistant evaluates the template as true.`);
  } else if (automation.triggers.length) {
    lines.push("All configured triggers are disabled in Home Assistant, so this automation cannot start from them.");
  } else {
    lines.push("Has no explicit trigger in the pasted YAML, so the flow begins manually or from an unspecified source.");
  }

  const enabledConditions = automation.conditions.filter((condition) => getEnablementState(condition.raw) !== "disabled");
  if (enabledConditions.length) {
    lines.push(`Before actions run, every enabled top-level condition must pass: ${enabledConditions.map((condition) => condition.summary).join("; ")}.`);
  }
  if (automation.conditions.some((condition) => getEnablementState(condition.raw) === "disabled")) {
    lines.push("Disabled top-level conditions are skipped by Home Assistant and excluded from HA Lens execution paths.");
  }
  if (automation.conditions.some((condition) => getEnablementState(condition.raw) === "dynamic")) {
    lines.push("One or more top-level conditions use templated enabled state; Home Assistant may skip them at runtime, and HA Lens includes both possibilities in static paths.");
  }

  for (const item of automation.actions) {
    const enablement = getEnablementState(item.raw);
    if (enablement === "disabled") {
      lines.push(`${item.summary} is disabled in Home Assistant and is skipped during execution.`);
      continue;
    }
    if (enablement === "dynamic") {
      lines.push(`${item.summary} uses templated enabled state; Home Assistant may skip this step at runtime.`);
    }
    if (item.kind === "service") {
      lines.push(`Then it calls ${item.summary}.`);
    } else if (item.kind === "device-action") {
      lines.push(`Then it runs the ${item.summary} device action in the ${item.domain} domain.`);
    } else if (item.kind === "if") {
      const conditionText = item.conditions.map((condition) => condition.summary).join("; ") || "its condition";
      lines.push(`Decision: ${conditionText}. If true: ${summarizeSequence(item.then)}. If false: ${summarizeSequence(item.else)}.`);
    } else if (item.kind === "choose") {
      lines.push(`Choose checks ${item.choices.length} option${item.choices.length === 1 ? "" : "s"} in order and runs the first match${item.default.length ? ", otherwise it uses the default branch" : ""}.`);
    } else if (item.kind === "repeat") {
      lines.push(`${item.summary} repeats a nested sequence; HA Lens keeps the loop symbolic because the actual iteration count can depend on runtime state.`);
    } else if (item.kind === "parallel") {
      lines.push(`${item.summary} starts ${item.branches.length} branches concurrently.`);
    } else if (item.kind === "sequence") {
      lines.push(`${item.summary} runs its nested steps in order: ${summarizeSequence(item.sequence)}.`);
    } else if (item.kind === "event") {
      lines.push(`${item.summary} fires a Home Assistant event.`);
    } else if (item.kind === "conversation-response") {
      lines.push(`${item.summary} updates the conversation response.`);
    } else if (item.kind === "wait") {
      lines.push(waitHasBranches(item)
        ? `${item.summary}. On completion: ${summarizeSequence(item.onComplete)}. On timeout: ${summarizeSequence(item.onTimeout)}.`
        : `${item.summary}${item.timeout != null ? ` with timeout ${compactValue(item.timeout)}` : " without a timeout"}.`);
    } else if (item.kind === "stop") {
      lines.push(`${item.summary} ends execution at that point.`);
    } else if (item.kind === "inline-condition") {
      lines.push(`${item.summary} must pass or execution stops immediately.`);
    } else {
      lines.push(`${item.summary} is part of the action sequence.`);
    }
  }

  return lines;
}

function countTemplates(value: unknown): number {
  if (typeof value === "string") return value.includes("{{") || value.includes("{%") ? 1 : 0;
  if (Array.isArray(value)) return value.reduce((sum, child) => sum + countTemplates(child), 0);
  if (value && typeof value === "object") return Object.values(value as UnknownRecord).reduce<number>((sum, child) => sum + countTemplates(child), 0);
  return 0;
}

function collectSemanticTargets(automation: AutomationModel): TargetReference[] {
  const buckets = new Map<TargetReferenceKind, Set<string>>();
  const add = (targets?: TargetReference[]) => {
    for (const target of targets ?? []) {
      const set = buckets.get(target.kind) ?? new Set<string>();
      target.ids.forEach((id) => set.add(id));
      buckets.set(target.kind, set);
    }
  };
  const walkCondition = (condition: ConditionNode) => {
    add(condition.targets);
    condition.children?.forEach(walkCondition);
  };
  const walkSequence = (items: SequenceItem[]) => {
    for (const item of items) {
      add(item.targets);
      if (item.kind === "if") {
        item.conditions.forEach(walkCondition);
        walkSequence(item.then);
        walkSequence(item.else);
      } else if (item.kind === "choose") {
        item.choices.forEach((choice) => {
          choice.conditions.forEach(walkCondition);
          walkSequence(choice.sequence);
        });
        walkSequence(item.default);
      } else if (item.kind === "repeat") {
        walkSequence(item.sequence);
      } else if (item.kind === "parallel") {
        item.branches.forEach(walkSequence);
      } else if (item.kind === "sequence") {
        walkSequence(item.sequence);
      } else if (item.kind === "wait") {
        walkSequence(item.onComplete);
        walkSequence(item.onTimeout);
      } else if (item.kind === "inline-condition") {
        walkCondition(item.condition);
      }
    }
  };

  automation.triggers.forEach((trigger) => add(trigger.targets));
  automation.conditions.forEach(walkCondition);
  walkSequence(automation.actions);

  const order: TargetReferenceKind[] = ["entity", "device", "area", "floor", "label"];
  return order.flatMap((kind) => {
    const ids = [...(buckets.get(kind) ?? [])].sort();
    return ids.length ? [{ kind, ids }] : [];
  });
}

export function analyzeAutomation(automation: AutomationModel): AnalysisResult {
  const entities = new Set<string>();
  collectTemplateEntities(automation.raw, entities);

  const conditionStats = automation.conditions.map(countCondition);
  const sequenceInfo = inspectSequence(automation.actions);
  const entityUsage = new Map<string, EntityUsageDetail[]>();
  automation.triggers.forEach((trigger, index) =>
    recordEntityUsage(trigger.raw, trigger.id, triggerUsageContext(trigger, index), entityUsage)
  );
  automation.conditions.forEach((condition) =>
    recordConditionUsage(condition, condition.id, ["Top-level condition"], entityUsage)
  );
  recordSequenceUsage(automation.actions, entityUsage);
  const conditionCount = conditionStats.reduce((sum, value) => sum + value.count, 0);
  const conditionDepth = Math.max(0, ...conditionStats.map((value) => value.depth));
  const compatibilityInsights: Insight[] = [];
  automation.triggers.forEach((trigger) => {
    if (hasDynamicTarget(trigger.raw)) {
      compatibilityInsights.push({
        level: "info",
        nodeId: trigger.id,
        message: "This trigger uses a templated target that Home Assistant resolves at runtime.",
      });
    }
    if (getEnablementState(trigger.raw) === "dynamic") {
      compatibilityInsights.push({
        level: "info",
        nodeId: trigger.id,
        message: "This trigger uses a templated enabled value and is active only when Home Assistant evaluates it as true at runtime.",
      });
    }
  });
  automation.conditions.forEach((condition) => {
    if (hasDynamicTarget(condition.raw)) {
      compatibilityInsights.push({
        level: "info",
        nodeId: condition.id,
        message: "This condition uses a templated target that Home Assistant resolves at runtime.",
      });
    }
    if (getEnablementState(condition.raw) === "dynamic") {
      compatibilityInsights.push({
        level: "info",
        nodeId: condition.id,
        message: "This top-level condition uses a templated enabled value and may be skipped by Home Assistant at runtime.",
      });
    }
  });

  return {
    stats: {
      triggers: automation.triggers.length,
      conditions: conditionCount,
      actions: sequenceInfo.actions,
      decisionPoints: conditionStats.reduce((sum, value) => sum + value.decisions, 0) + sequenceInfo.decisions,
      maximumNesting: Math.max(conditionDepth, sequenceInfo.maxDepth),
      templates: countTemplates(automation.raw),
    },
    entities: [...entities].sort(),
    entityUsages: Object.fromEntries(
      [...entityUsage.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([entity, details]) => [entity, [...new Set(details.map((detail) => detail.nodeId))]]),
    ),
    entityUsageDetails: Object.fromEntries(
      [...entityUsage.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([entity, details]) => [entity, details]),
    ),
    actions: [...new Set(sequenceInfo.calls)].sort(),
    targets: collectSemanticTargets(automation),
    insights: [...compatibilityInsights, ...sequenceInfo.insights],
  };
}
