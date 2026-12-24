export type SceneZone = { id: number; name: string; level?: string | null; score?: number | null };

/** Static accessible fallback used when WebGL is unavailable, blocked, or still loading. */
export default function FarmFallback({ zones = [], illustrative = false, showCaption = true }: { zones?: SceneZone[]; illustrative?: boolean; showCaption?: boolean }) {
  const towers = (zones.length
    ? zones
    : illustrative
      ? [
          { id: 0, name: "North", level: "green" },
          { id: 1, name: "East", level: "amber" },
          { id: 2, name: "West", level: "green" },
          { id: 3, name: "South", level: "green" },
        ]
      : []
  ).slice(0, 6);
  const colors: Record<string, string> = { green: "#62e6a5", amber: "#fbbf4a", red: "#fb7185", neutral: "#94a8a0" };
  const tone = (level: string | null | undefined): string => {
    const l = (level || "").toLowerCase();
    return l === "green" || l === "amber" || l === "red" ? l : "neutral";
  };
  return (
    <div className="farm-fallback" role="img" aria-label={illustrative ? "Illustration of a connected farm with sensor towers" : "Field twin illustration with sensor towers coloured by live zone trust"}>
      <svg viewBox="0 0 560 340" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id="ff-sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#0b2418" /><stop offset="100%" stopColor="#15432c" />
          </linearGradient>
          <linearGradient id="ff-fieldA" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#2f8a58" /><stop offset="100%" stopColor="#1c5a3b" />
          </linearGradient>
          <linearGradient id="ff-fieldB" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#49a86b" /><stop offset="100%" stopColor="#25704a" />
          </linearGradient>
        </defs>
        <rect width="560" height="340" fill="url(#ff-sky)" />
        <circle cx="430" cy="72" r="44" fill="#f7d48a" opacity="0.18" />
        <circle cx="430" cy="72" r="24" fill="#f7d48a" opacity="0.32" />
        <ellipse cx="280" cy="250" rx="236" ry="92" fill="#1b3324" stroke="#2d5340" strokeWidth="2" />
        <ellipse cx="280" cy="242" rx="212" ry="78" fill="#224a32" />
        <g opacity="0.95">
          <polygon points="120,214 238,196 292,228 172,252" fill="url(#ff-fieldA)" />
          <polygon points="312,190 412,178 456,212 354,230" fill="url(#ff-fieldB)" />
          <polygon points="154,268 276,248 338,272 216,300" fill="url(#ff-fieldB)" />
          <polygon points="356,246 442,230 472,256 388,278" fill="url(#ff-fieldA)" />
          {[0, 1, 2, 3, 4].map((i) => (
            <g key={i} opacity="0.55">
              <line x1={140 + i * 22} y1={214 + i * 6} x2={184 + i * 22} y2={244 + i * 6} stroke="#0e2f1e" strokeWidth="2" />
              <line x1={332 + i * 20} y1={194 + i * 5} x2={376 + i * 19} y2={218 + i * 5} stroke="#0e2f1e" strokeWidth="2" />
            </g>
          ))}
          <ellipse cx="282" cy="206" rx="36" ry="17" fill="#3b9ec9" opacity="0.75" />
          <ellipse cx="278" cy="202" rx="22" ry="9" fill="#7ad4f2" opacity="0.5" />
        </g>
        {towers.map((z, i) => {
          const x = 186 + i * 42;
          const y = 178 - (i % 2) * 18;
          const color = colors[tone(z.level)] || colors.neutral;
          return (
            <g key={z.id ?? i}>
              <line x1={x} y1={y} x2={x} y2={y - 46} stroke="#cfe0d6" strokeWidth="2.5" strokeLinecap="round" />
              <circle cx={x} cy={y - 50} r="12" fill={color} opacity="0.18" />
              <circle cx={x} cy={y - 50} r="5" fill={color} />
              <path d={`M${x - 8} ${y - 50} a8 8 0 0 1 16 0`} fill="none" stroke={color} strokeWidth="1.4" opacity="0.7" />
            </g>
          );
        })}
      </svg>
      {showCaption && (
        <span className="farm-fallback-caption">
          {illustrative ? "Illustrative field visual" : "2D field twin · tower colour reflects live trust"}
        </span>
      )}
    </div>
  );
}
