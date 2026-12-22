// A stat card is a label and a figure. Tone only carries meaning (positive,
// warning, danger) as a hairline and figure colour; it never tints the card.
const TONES = new Set(["default", "positive", "success", "warning", "danger", "info"]);

export function StatCard({ label, value, tone = "default" }) {
  const safeTone = TONES.has(tone) ? tone : "default";
  return (
    <div className={`stat-card ${safeTone}`}>
      <span className="stat-card-label">{label}</span>
      <strong className="stat-card-value tabular-nums">{value}</strong>
    </div>
  );
}
