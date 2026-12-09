// Rendu SVG partagé des formes et des lignes/flèches — utilisé à l'identique
// par l'éditeur (ElementContent de MoodboardEditor) et la visionneuse
// (MoodboardViewer). La géométrie vient de lib/moodboard/shapeGeometry.ts,
// également utilisée par l'export PNG : les trois rendus ne peuvent plus
// diverger (ex. pointe de départ inversée, losange invisible dans l'éditeur).

import type { LinearElement, ShapeElement } from "@/lib/moodboard/types";
import { fontFamilyCss } from "@/lib/moodboard/fonts";
import {
  arrowheadShape,
  commandsToD,
  dashArray,
  endAngles,
  linearCommands,
  pointsAttr,
  shapePolygon,
  trimForArrowheads,
  type ArrowheadKind,
} from "@/lib/moodboard/shapeGeometry";

export function ShapeSvg({ el, hideLabel = false }: { el: ShapeElement; hideLabel?: boolean }) {
  const sw = el.strokeWidth;
  const half = sw / 2;
  const fill = !el.fillColor || el.fillColor === "transparent" ? "none" : el.fillColor;
  const dash = dashArray(el.strokeStyle, sw).join(",") || undefined;
  const stroke = sw > 0 ? el.strokeColor : "none";
  const poly = shapePolygon(el.shape, el.w, el.h, sw);

  return (
    <div className="w-full h-full pointer-events-none" style={{ overflow: "visible" }}>
      <svg width="100%" height="100%" style={{ overflow: "visible", display: "block" }}>
        {el.shape === "rectangle" && (
          <rect
            x={half} y={half}
            width={`calc(100% - ${sw}px)`} height={`calc(100% - ${sw}px)`}
            fill={fill} stroke={stroke} strokeWidth={sw}
            strokeDasharray={dash} rx={el.cornerRadius ?? 0}
          />
        )}
        {el.shape === "ellipse" && (
          <ellipse
            cx="50%" cy="50%"
            rx={`calc(50% - ${half}px)`} ry={`calc(50% - ${half}px)`}
            fill={fill} stroke={stroke} strokeWidth={sw}
            strokeDasharray={dash}
          />
        )}
        {poly && (
          <polygon
            points={pointsAttr(poly)}
            fill={fill} stroke={stroke} strokeWidth={sw}
            strokeDasharray={dash}
            // Coins arrondis réglables aussi sur les polygones (rayon → jointure ronde).
            strokeLinejoin={(el.cornerRadius ?? 0) > 0 ? "round" : "miter"}
          />
        )}
      </svg>
      {el.label && !hideLabel && (
        <div
          className="absolute inset-x-0 bottom-0 flex items-center justify-center pointer-events-none"
          style={{
            // Triangle : le centre visuel est plus bas que le centre de la boîte.
            top: el.shape === "triangle" ? "35%" : 0,
            fontSize: el.fontSize ?? 14,
            color: el.labelColor ?? "#ffffff",
            fontFamily: el.fontFamily ? fontFamilyCss(el.fontFamily) : undefined,
            padding: "4px 8px",
            textAlign: "center",
            wordBreak: "break-word",
            whiteSpace: "pre-wrap",
            userSelect: "none",
          }}
        >
          {el.label}
        </div>
      )}
    </div>
  );
}

function Arrowhead({
  kind, tip, angle, sw, color,
}: { kind: ArrowheadKind; tip: { x: number; y: number }; angle: number | null; sw: number; color: string }) {
  if (angle === null) return null;
  const g = arrowheadShape(kind, tip, angle, sw);
  if (!g) return null;
  if (g.kind === "circle") return <circle cx={g.cx} cy={g.cy} r={g.r} fill={color} />;
  if (g.kind === "polygon") {
    return <polygon points={pointsAttr(g.points)} fill={color} stroke={color} strokeWidth={sw * 0.5} strokeLinejoin="round" />;
  }
  return (
    <polyline
      points={pointsAttr(g.points)}
      fill="none" stroke={color} strokeWidth={sw}
      strokeLinecap="round" strokeLinejoin="round"
    />
  );
}

/** Ligne / flèche — `points` relatifs à (el.x, el.y). */
export function LinearSvg({ el }: { el: LinearElement }) {
  const sw = el.strokeWidth;
  if (el.points.length < 2) return <div className="w-full h-full" />;
  const trimmed = trimForArrowheads(el.points, el.startArrowhead, el.endArrowhead, sw);
  // Les angles sont pris sur le tracé COMPLET (avant raccourcissement).
  const full = linearCommands(el.points, el.route);
  const { start, end } = endAngles(full);
  const d = commandsToD(linearCommands(trimmed, el.route));
  const first = el.points[0];
  const last = el.points[el.points.length - 1];
  const dash = dashArray(el.strokeStyle, sw).join(",") || undefined;

  return (
    <div className="w-full h-full pointer-events-none" style={{ overflow: "visible" }}>
      <svg
        width={el.w || 1}
        height={el.h || 1}
        style={{ overflow: "visible", position: "absolute", left: 0, top: 0 }}
      >
        <path
          d={d}
          fill="none"
          stroke={el.strokeColor}
          strokeWidth={sw}
          strokeDasharray={dash}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <Arrowhead kind={el.startArrowhead} tip={first} angle={start} sw={sw} color={el.strokeColor} />
        <Arrowhead kind={el.endArrowhead} tip={last} angle={end} sw={sw} color={el.strokeColor} />
      </svg>
    </div>
  );
}
