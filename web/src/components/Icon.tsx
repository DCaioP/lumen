// Wrapper para a Phosphor Icons font carregada via CSS global (styles-phosphor.css).
// Classes: `ph` (regular), `ph-bold`, `ph-fill`, etc + `ph-<name>`.

import type { CSSProperties } from "react";

type Weight = "regular" | "bold" | "fill" | "thin" | "light" | "duotone";

interface Props {
  name: string;
  weight?: Weight;
  className?: string;
  style?: CSSProperties;
  title?: string;
}

export default function Icon({
  name,
  weight = "regular",
  className = "",
  style,
  title,
}: Props) {
  const weightCls = weight === "regular" ? "ph" : `ph-${weight}`;
  return (
    <i
      className={`${weightCls} ph-${name} ${className}`.trim()}
      style={style}
      title={title}
      aria-hidden={title ? undefined : true}
    />
  );
}
