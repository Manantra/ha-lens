import { toPng, toSvg } from "html-to-image";
import { fileSlug } from "./snapshot";

export type GraphExportFormat = "png" | "svg";

interface Box { x: number; y: number; width: number; height: number }

const MARGIN = 40;
/** Common browser limits (iOS is the strictest); larger canvases come out empty. */
const MAX_PIXELS = 16_000_000;
const MAX_SIDE = 8192;

export function safeFilename(value: string): string {
  return fileSlug(value) || "home-assistant-automation";
}

/** Image size and offset that show the whole graph, independent of zoom and scroll position. */
export function exportFrame(boxes: Box[]) {
  if (!boxes.length) return null;
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const width = Math.ceil(Math.max(...boxes.map((box) => box.x + box.width)) - left + MARGIN * 2);
  const height = Math.ceil(Math.max(...boxes.map((box) => box.y + box.height)) - top + MARGIN * 2);
  return {
    width,
    height,
    offsetX: MARGIN - left,
    offsetY: MARGIN - top,
    pixelRatio: Math.min(2, Math.sqrt(MAX_PIXELS / (width * height)), MAX_SIDE / Math.max(width, height)),
  };
}

function graphBoxes(viewport: HTMLElement): Box[] {
  const nodes = [...viewport.querySelectorAll<HTMLElement>(".react-flow__node")].map((node) => {
    const { m41, m42 } = new DOMMatrixReadOnly(getComputedStyle(node).transform);
    return { x: m41, y: m42, width: node.offsetWidth, height: node.offsetHeight };
  });
  const edges = [...viewport.querySelectorAll<SVGPathElement>(".react-flow__edge-path")].map((path) => path.getBBox());
  return [...nodes, ...edges];
}

const SVG_STYLES = ["stroke", "stroke-width", "stroke-dasharray", "fill", "opacity", "font-family", "font-size", "font-weight", "text-anchor", "visibility"];

/** html-to-image copies SVG elements without their stylesheet rules, so lines and labels need them inline. */
function inlineSvgStyles(root: HTMLElement): () => void {
  const elements = [...root.querySelectorAll<SVGElement>(".react-flow__edges svg, .react-flow__edges svg *")];
  // Read everything first: a changed parent would alter what its children compute.
  const styles = elements.map((element) => {
    const computed = getComputedStyle(element);
    return SVG_STYLES.map((name) => [name, computed.getPropertyValue(name)] as const);
  });
  const originals = elements.map((element) => element.getAttribute("style"));
  elements.forEach((element, index) => {
    for (const [name, value] of styles[index]) element.style.setProperty(name, value);
  });
  return () => elements.forEach((element, index) => {
    const original = originals[index];
    if (original === null) element.removeAttribute("style");
    else element.setAttribute("style", original);
  });
}

export async function exportAutomationGraph(title: string, format: GraphExportFormat): Promise<void> {
  const viewport = document.querySelector<HTMLElement>("[data-export-graph] .react-flow__viewport");
  const frame = viewport && exportFrame(graphBoxes(viewport));
  if (!viewport || !frame) throw new Error("Automation graph is not available for export.");

  const options = {
    backgroundColor: "#0d1016",
    cacheBust: true,
    width: frame.width,
    height: frame.height,
    style: {
      width: `${frame.width}px`,
      height: `${frame.height}px`,
      transform: `translate(${frame.offsetX}px, ${frame.offsetY}px) scale(1)`,
    },
  };

  const restore = inlineSvgStyles(viewport);
  let dataUrl: string;
  try {
    dataUrl = format === "png"
      ? await toPng(viewport, { ...options, pixelRatio: frame.pixelRatio })
      : await toSvg(viewport, options);
  } finally {
    restore();
  }

  const link = document.createElement("a");
  link.download = `${safeFilename(title)}.${format}`;
  link.href = dataUrl;
  link.click();
}
