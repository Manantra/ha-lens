export type UnknownRecord = Record<string, unknown>;

export type EnablementState = "enabled" | "disabled" | "dynamic";

const ENABLED_TRUE_VALUES = new Set(["1", "true", "yes", "on", "enable"]);
const ENABLED_FALSE_VALUES = new Set(["0", "false", "no", "off", "disable"]);

/** Mirror Home Assistant's boolean-or-template `enabled` semantics conservatively. */
export function getEnablementState(raw: UnknownRecord): EnablementState {
  const value = raw.enabled;
  if (value == null) return "enabled";
  if (typeof value === "boolean") return value ? "enabled" : "disabled";
  if (typeof value === "number") return value === 0 ? "disabled" : "enabled";
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (ENABLED_TRUE_VALUES.has(normalized)) return "enabled";
    if (ENABLED_FALSE_VALUES.has(normalized)) return "disabled";
  }
  return "dynamic";
}



/** Read a Home Assistant boolean option, including YAML 1.1 words such as `yes` and `off`. */
export function booleanOption(value: unknown, fallback = false): boolean {
  if (value == null) return fallback;
  const state = getEnablementState({ enabled: value });
  return state === "dynamic" ? fallback : state === "enabled";
}

const DURATION_UNITS = [
  ["days", "d"], ["hours", "h"], ["minutes", "m"], ["seconds", "s"], ["milliseconds", "ms"],
] as const;

/** Compact text for scalars, lists and Home Assistant duration objects. */
export function compactValue(value: unknown): string {
  if (value == null) return "";
  if (Array.isArray(value)) return value.map(compactValue).filter(Boolean).join(", ");
  if (typeof value !== "object") return String(value);
  const record = value as UnknownRecord;
  const parts = DURATION_UNITS.flatMap(([key, unit]) => record[key] != null ? [`${unit}=${String(record[key])}`] : []);
  return parts.length ? parts.join(" ") : JSON.stringify(value);
}

/** True when a wait leads to different steps depending on whether it completed or timed out. */
export function waitHasBranches(item: WaitActionNode): boolean {
  return item.raw.on_complete != null || item.raw.on_timeout != null;
}

const TARGET_ID_KEYS = ["entity_id", "device_id", "area_id", "floor_id", "label_id"] as const;

function valueContainsTemplate(value: unknown): boolean {
  if (typeof value === "string") return value.includes("{{") || value.includes("{%");
  if (Array.isArray(value)) return value.some(valueContainsTemplate);
  return false;
}

/** Detect Home Assistant service/purpose targets that cannot be resolved statically. */
export function hasDynamicTarget(raw: UnknownRecord): boolean {
  if (typeof raw.target === "string") return valueContainsTemplate(raw.target);

  const target = raw.target && typeof raw.target === "object" && !Array.isArray(raw.target)
    ? raw.target as UnknownRecord
    : {};

  return TARGET_ID_KEYS.some((key) =>
    valueContainsTemplate(raw[key]) || valueContainsTemplate(target[key])
  );
}

export type TargetReferenceKind = "entity" | "device" | "area" | "floor" | "label";

export interface TargetReference {
  kind: TargetReferenceKind;
  ids: string[];
}

export interface BaseNode {
  id: string;
  alias?: string;
  summary: string;
  raw: UnknownRecord;
  targets?: TargetReference[];
  /** True when Home Assistant resolves at least one target from a template at runtime. */
  dynamicTarget?: boolean;
  enablement?: EnablementState;
}

export interface TriggerNode extends BaseNode {
  kind: "trigger";
  triggerType: string;
}

export interface ConditionNode extends BaseNode {
  kind: "condition";
  conditionType: string;
  children?: ConditionNode[];
}

export interface ServiceActionNode extends BaseNode {
  kind: "service";
  action: string;
}

export interface DeviceActionNode extends BaseNode {
  kind: "device-action";
  domain: string;
  actionType: string;
  deviceId?: string;
  entityId?: string;
}

export interface IfActionNode extends BaseNode {
  kind: "if";
  conditions: ConditionNode[];
  then: SequenceItem[];
  else: SequenceItem[];
}

export interface ChooseBranch {
  id: string;
  alias?: string;
  conditions: ConditionNode[];
  sequence: SequenceItem[];
}

export interface ChooseActionNode extends BaseNode {
  kind: "choose";
  choices: ChooseBranch[];
  default: SequenceItem[];
}

export interface DelayActionNode extends BaseNode {
  kind: "delay";
}

export interface WaitActionNode extends BaseNode {
  kind: "wait";
  waitType: "template" | "trigger";
  timeout?: unknown;
  continueOnTimeout: boolean;
  /** Steps that run only for one outcome (Home Assistant 2027.1 and newer). */
  onComplete: SequenceItem[];
  onTimeout: SequenceItem[];
}

export interface RepeatActionNode extends BaseNode {
  kind: "repeat";
  repeatType: "count" | "while" | "until" | "for_each" | "unknown";
  sequence: SequenceItem[];
}

export interface ParallelActionNode extends BaseNode {
  kind: "parallel";
  branches: SequenceItem[][];
}

export interface VariablesActionNode extends BaseNode {
  kind: "variables";
}

export interface StopActionNode extends BaseNode {
  kind: "stop";
}

export interface SequenceActionNode extends BaseNode {
  kind: "sequence";
  sequence: SequenceItem[];
}

export interface EventActionNode extends BaseNode {
  kind: "event";
  eventType: string;
}

export interface ConversationResponseActionNode extends BaseNode {
  kind: "conversation-response";
}

export interface InlineConditionActionNode extends BaseNode {
  kind: "inline-condition";
  condition: ConditionNode;
}

export interface UnknownActionNode extends BaseNode {
  kind: "unknown";
}

export type SequenceItem =
  | ServiceActionNode
  | DeviceActionNode
  | IfActionNode
  | ChooseActionNode
  | DelayActionNode
  | WaitActionNode
  | RepeatActionNode
  | ParallelActionNode
  | VariablesActionNode
  | StopActionNode
  | SequenceActionNode
  | EventActionNode
  | ConversationResponseActionNode
  | InlineConditionActionNode
  | UnknownActionNode;

export interface AutomationModel {
  alias: string;
  id?: string;
  description?: string;
  mode?: string;
  triggers: TriggerNode[];
  conditions: ConditionNode[];
  actions: SequenceItem[];
  raw: UnknownRecord;
}

export interface ParseResult {
  automation: AutomationModel;
  warnings: string[];
}

export interface AutomationStats {
  triggers: number;
  conditions: number;
  actions: number;
  decisionPoints: number;
  maximumNesting: number;
  templates: number;
}

export interface Insight {
  level: "info" | "warning";
  nodeId?: string;
  message: string;
}

export interface EntityUsageDetail {
  nodeId: string;
  context: string;
}

export interface AnalysisResult {
  stats: AutomationStats;
  entities: string[];
  entityUsages: Record<string, string[]>;
  entityUsageDetails: Record<string, EntityUsageDetail[]>;
  actions: string[];
  targets: TargetReference[];
  insights: Insight[];
}

export interface PathStep {
  nodeId: string;
  label: string;
  detail?: string;
}

export interface ExecutionPath {
  id: string;
  title: string;
  outcome: "completed" | "stopped" | "truncated";
  steps: PathStep[];
}

export interface GraphNode {
  id: string;
  kind: "trigger" | "condition" | "action" | "control" | "wait" | "loop" | "parallel" | "stop" | "merge" | "unknown" | "end";
  label: string;
  /** True only for HA Lens-generated presentation text, never user aliases. */
  generatedLabel?: boolean;
  subtitle?: string;
  disabled?: boolean;
  dynamicEnabled?: boolean;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  /** True when this edge label is generated, not a user-supplied branch alias. */
  generatedLabel?: boolean;
  /**
   * Stable runtime outcome this edge stands for, independent of its visible label:
   * true, false, choose:<index>, default, no-match, parallel:<index>, loop, repeat,
   * completed, timeout or skipped.
   */
  branch?: string;
}

export interface AutomationGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}
