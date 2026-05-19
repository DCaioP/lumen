// Marca Lumen — prisma com refração quente.

interface Props {
  size?: number;
}

export default function LumenMark({ size = 22 }: Props) {
  const id = `lumen-prism-${size}`;
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#fff4eb" />
          <stop offset="100%" stopColor="#ffd9bf" />
        </linearGradient>
      </defs>
      <line x1="1.5" y1="16" x2="9" y2="16" stroke="#b43c0e" strokeWidth="1.6" strokeLinecap="round" />
      <path
        d="M14 5 L27 24 L8 24 Z"
        fill={`url(#${id})`}
        stroke="#fe5000"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <line x1="21.5" y1="13" x2="30.5" y2="9.5" stroke="#ffb800" strokeWidth="1.6" strokeLinecap="round" />
      <line x1="22" y1="16" x2="30.5" y2="16" stroke="#fe5000" strokeWidth="1.6" strokeLinecap="round" />
      <line x1="21.5" y1="19" x2="30.5" y2="22.5" stroke="#b43c0e" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}
