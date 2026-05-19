import { scoreTier } from "./ScoreBadge";

interface Props {
  score: number;
  size?: number;
  stroke?: number;
  showLabel?: boolean;
}

export default function ScoreRing({
  score,
  size = 64,
  stroke = 6,
  showLabel = true,
}: Props) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - score / 100);
  const tier = scoreTier(score);
  return (
    <div className={`score-ring ${tier}`} style={{ width: size, height: size }}>
      <svg width={size} height={size}>
        <circle
          className="score-track"
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={stroke}
        />
        <circle
          className="score-fill"
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={offset}
        />
      </svg>
      <div className="score-ring-inner">
        <div>
          <div className="num" style={{ fontSize: size * 0.32 }}>{score}</div>
          {showLabel && <div className="lbl">score</div>}
        </div>
      </div>
    </div>
  );
}
