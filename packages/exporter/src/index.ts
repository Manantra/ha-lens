import type { AutomationGraph } from "@ha-lens/model";

/** Mermaid has no backslash escapes; special characters need its `#...;` entity codes. */
const ENTITY_CODES: Record<string, string> = { "#": "#35;", '"': "#quot;", "<": "#lt;", ">": "#gt;" };

const escapeLabel = (value: string): string =>
  value
    .replace(/[#"<>]/g, (char) => ENTITY_CODES[char])
    .replace(/\s*\n\s*/g, " ");

const mermaidId = (value: string): string =>
  `n_${value.replace(/[^a-zA-Z0-9_]/g, "_")}`;

const shapeFor = (kind: string, label: string, subtitle?: string): string => {
  const text = `"${escapeLabel(label)}${subtitle ? `<br/>${escapeLabel(subtitle)}` : ""}"`;
  if (kind === "condition" || kind === "control") return `{${text}}`;
  if (kind === "trigger") return `([${text}])`;
  if (kind === "stop" || kind === "end") return `((${text}))`;
  if (kind === "loop") return `{{${text}}}`;
  return `[${text}]`;
};

export function automationGraphToMermaid(graph: AutomationGraph, title?: string): string {
  const lines = ["flowchart TD"];
  if (title) lines.push(`  %% ${title.replace(/\n/g, " ")}`);

  for (const node of graph.nodes) {
    lines.push(`  ${mermaidId(node.id)}${shapeFor(node.kind, node.label, node.subtitle)}`);
  }

  for (const edge of graph.edges) {
    const edgeLabel = edge.label ? `|"${escapeLabel(edge.label)}"|` : "";
    lines.push(`  ${mermaidId(edge.source)} -->${edgeLabel} ${mermaidId(edge.target)}`);
  }

  return lines.join("\n");
}
