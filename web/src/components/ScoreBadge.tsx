import Icon from "./Icon";

export type ScoreTier = "ok" | "warn" | "err";

export function scoreTier(score: number): ScoreTier {
  if (score >= 90) return "ok";
  if (score >= 70) return "warn";
  return "err";
}

interface Props {
  score: number;
}

export default function ScoreBadge({ score }: Props) {
  const tier = scoreTier(score);
  const iconName = tier === "ok" ? "check-circle" : tier === "warn" ? "warning" : "x-circle";
  return (
    <span className={`score-badge ${tier}`}>
      <Icon name={iconName} weight="fill" />
      {score}/100
    </span>
  );
}
