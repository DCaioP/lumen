import { useEffect, useRef, useState } from "react";

export type LumenMood =
  | "idle"
  | "scanning"
  | "thinking"
  | "writing"
  | "happy"
  | "sad";

interface Props {
  mood: LumenMood;
  pulseKey?: number;
  size?: number;
}

export default function LumenPet({ mood, pulseKey = 0, size = 72 }: Props) {
  const [pulsing, setPulsing] = useState(false);
  const firstRun = useRef(true);

  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    setPulsing(true);
    const t = window.setTimeout(() => setPulsing(false), 600);
    return () => window.clearTimeout(t);
  }, [pulseKey]);

  const id = `lumen-pet-${size}`;
  const classes = ["lumen-pet", mood, pulsing ? "pulse" : ""]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={classes} style={{ width: size, height: size }}>
      <svg viewBox="0 0 32 32" fill="none" className="lumen-pet-svg">
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#fff4eb" />
            <stop offset="100%" stopColor="#ffd9bf" />
          </linearGradient>
        </defs>

        <g className="rays">
          <line className="ray ray-l"  x1="1.5"  y1="16"   x2="9"    y2="16"   stroke="#b43c0e" strokeWidth="1.6" strokeLinecap="round" />
          <line className="ray ray-tr" x1="21.5" y1="13"   x2="30.5" y2="9.5"  stroke="#ffb800" strokeWidth="1.6" strokeLinecap="round" />
          <line className="ray ray-r"  x1="22"   y1="16"   x2="30.5" y2="16"   stroke="#fe5000" strokeWidth="1.6" strokeLinecap="round" />
          <line className="ray ray-br" x1="21.5" y1="19"   x2="30.5" y2="22.5" stroke="#b43c0e" strokeWidth="1.6" strokeLinecap="round" />
        </g>

        <g className="prism">
          <path
            d="M14 5 L27 24 L8 24 Z"
            fill={`url(#${id})`}
            stroke="#fe5000"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <g className="eyes">
            <ellipse className="eye eye-l" cx="14" cy="19" rx="1.1" ry="1.4" fill="#3a1505" />
            <ellipse className="eye eye-r" cx="19" cy="19" rx="1.1" ry="1.4" fill="#3a1505" />
          </g>
          <path
            className="mouth"
            d="M14.5 22 Q16 23 17.5 22"
            stroke="#3a1505"
            strokeWidth="0.9"
            strokeLinecap="round"
            fill="none"
          />
        </g>

        <g className="sparkles" aria-hidden="true">
          <path className="spk spk-1" d="M5 8 l1 0 M5.5 7.5 l0 1" stroke="#ffb800" strokeWidth="1.2" strokeLinecap="round" />
          <path className="spk spk-2" d="M27 6 l1 0 M27.5 5.5 l0 1" stroke="#fe5000" strokeWidth="1.2" strokeLinecap="round" />
          <path className="spk spk-3" d="M4 26 l1 0 M4.5 25.5 l0 1" stroke="#ffb800" strokeWidth="1.2" strokeLinecap="round" />
          <path className="spk spk-4" d="M28 27 l1 0 M28.5 26.5 l0 1" stroke="#fe5000" strokeWidth="1.2" strokeLinecap="round" />
        </g>
      </svg>
    </div>
  );
}
