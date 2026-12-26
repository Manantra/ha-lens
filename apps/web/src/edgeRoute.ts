export interface Point {
  x: number;
  y: number;
}

const CORNER = 8;

/** Handles and ELK ports may differ by a pixel; keep neighbouring segments strictly orthogonal. */
function aligned(points: Point[]): Point[] {
  if (points.length < 3) return points;
  const output = points.map((point) => ({ ...point }));
  output[1].x = output[0].x;
  output[output.length - 2].x = output[output.length - 1].x;
  return output;
}

/** SVG path through the points with rounded corners. */
export function routedPath(input: Point[]): string {
  const points = aligned(input);
  const parts = [`M ${points[0].x} ${points[0].y}`];
  for (let index = 1; index < points.length - 1; index += 1) {
    const [before, corner, after] = [points[index - 1], points[index], points[index + 1]];
    const toward = (other: Point): Point => {
      const distance = Math.hypot(other.x - corner.x, other.y - corner.y);
      const radius = Math.min(CORNER, distance / 2);
      return distance === 0 ? corner : {
        x: corner.x + ((other.x - corner.x) / distance) * radius,
        y: corner.y + ((other.y - corner.y) / distance) * radius,
      };
    };
    const start = toward(before);
    const end = toward(after);
    parts.push(`L ${start.x} ${start.y}`, `Q ${corner.x} ${corner.y} ${end.x} ${end.y}`);
  }
  const last = points[points.length - 1];
  parts.push(`L ${last.x} ${last.y}`);
  return parts.join(" ");
}

/**
 * Edges of one decision share their first segment. Put the label just behind the first
 * sideways turn, where each branch is on its own.
 */
export function labelPoint(input: Point[]): Point {
  const points = aligned(input);
  if (points.length < 4) {
    const [first, last] = [points[0], points[points.length - 1]];
    return { x: (first.x + last.x) / 2, y: first.y + (last.y - first.y) / 2 };
  }
  const [turn, next] = [points[2], points[3]];
  const length = Math.abs(next.y - turn.y);
  return { x: turn.x, y: turn.y + Math.sign(next.y - turn.y) * Math.min(16, length / 2) };
}
