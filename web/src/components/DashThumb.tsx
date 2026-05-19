// Thumbnail SVG estilizada — variante por schema com paleta dedicada.
// Usada no card do Histórico.

import type { SchemaId } from "../utils/schema";

interface Props {
  variant: SchemaId;
}

const PALETTE: Record<string, { c1: string; c2: string; bg: string }> = {
  vendas:     { c1: "#10b981", c2: "#34d399", bg: "#ecfdf5" },
  estoque:    { c1: "#0ea5e9", c2: "#38bdf8", bg: "#eff6ff" },
  financeiro: { c1: "#eab308", c2: "#fbbf24", bg: "#fefce8" },
  compras:    { c1: "#6366f1", c2: "#818cf8", bg: "#eef2ff" },
  rh:         { c1: "#ec4899", c2: "#f472b6", bg: "#fdf2f8" },
  geral:      { c1: "#fe5000", c2: "#ffb800", bg: "#fff7ed" },
};

export default function DashThumb({ variant }: Props) {
  const p = PALETTE[variant] || PALETTE.geral;
  return (
    <svg viewBox="0 0 320 140" preserveAspectRatio="none">
      <rect width="320" height="140" fill={p.bg} opacity="0.45" />
      {/* KPI cards row */}
      {[10, 90, 170, 250].map((x, i) => (
        <g key={i}>
          <rect x={x} y={12} width={60} height={32} rx={4} fill="white" stroke="#e2e8f0" />
          <rect x={x + 6} y={18} width={20} height={3} rx={1} fill="#cbd5e1" />
          <rect x={x + 6} y={26} width={32} height={6} rx={1} fill={p.c1} opacity="0.85" />
          <rect x={x + 6} y={36} width={14} height={2} rx={1} fill="#94a3b8" />
        </g>
      ))}
      {/* Big chart */}
      <rect x={10} y={54} width={196} height={74} rx={4} fill="white" stroke="#e2e8f0" />
      <polyline
        points="22,118 50,98 78,108 106,82 134,90 162,68 190,76"
        fill="none"
        stroke={p.c1}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <polyline
        points="22,124 50,116 78,120 106,108 134,112 162,98 190,104"
        fill="none"
        stroke={p.c2}
        strokeWidth="1.8"
        strokeDasharray="3 2"
        opacity="0.7"
      />
      <circle cx={24} cy={64} r="2.5" fill={p.c1} />
      <circle cx={56} cy={64} r="2.5" fill={p.c2} />
      <rect x={32} y={62} width={18} height={3} fill="#cbd5e1" rx={1} />
      <rect x={64} y={62} width={22} height={3} fill="#cbd5e1" rx={1} />
      {/* Right bars */}
      <rect x={216} y={54} width={94} height={74} rx={4} fill="white" stroke="#e2e8f0" />
      {[0, 1, 2, 3, 4].map((i) => (
        <rect
          key={i}
          x={226 + i * 16}
          y={104 - ((i % 3) + 1) * 12}
          width={9}
          height={((i % 3) + 1) * 12 + 14}
          rx={1.5}
          fill={p.c1}
          opacity={0.8 - i * 0.08}
        />
      ))}
    </svg>
  );
}
