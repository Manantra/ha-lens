import { BaseEdge, getSmoothStepPath, type EdgeProps } from "@xyflow/react";
import { labelPoint, routedPath, type Point } from "./edgeRoute";

/** Draws the route ELK computed around other nodes instead of a direct line across them. */
export function RoutedEdge({
  id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition,
  data, label, style, markerEnd,
}: EdgeProps) {
  const bendPoints = data?.bendPoints as Point[] | null | undefined;
  if (!bendPoints) {
    const [path, labelX, labelY] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
    return <BaseEdge id={id} path={path} label={label} labelX={labelX} labelY={labelY} style={style} markerEnd={markerEnd} />;
  }

  const points = [{ x: sourceX, y: sourceY }, ...bendPoints, { x: targetX, y: targetY }];
  const position = labelPoint(points);
  return (
    <BaseEdge
      id={id}
      path={routedPath(points)}
      label={label}
      labelX={position.x}
      labelY={position.y}
      labelShowBg
      labelBgPadding={[5, 3]}
      labelBgBorderRadius={4}
      style={style}
      markerEnd={markerEnd}
    />
  );
}
