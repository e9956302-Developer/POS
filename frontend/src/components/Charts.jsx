import { useState } from "react";

// Charts carry the colour while chrome stays quiet: one emerald accent for
// the series that matters, neutral steps for the rest, and semantic colours
// only where a series means positive / warning / danger. Callers may pass a
// semantic `color`/`tone` per datum; arbitrary hues are not honoured.
const ACCENT = "var(--primary)";
const NEUTRALS = [
  "var(--chart-neutral-1)",
  "var(--chart-neutral-2)",
  "var(--chart-neutral-3)",
  "var(--chart-neutral-4)",
  "var(--chart-neutral-5)",
  "var(--chart-neutral-6)"
];
const SEMANTIC = {
  positive: "var(--positive)",
  success: "var(--positive)",
  warning: "var(--warning)",
  danger: "var(--danger)",
  negative: "var(--danger)",
  info: "var(--info)"
};

function seriesColor(datum, index) {
  const tone = datum?.tone || datum?.semantic;
  if (tone && SEMANTIC[tone]) return SEMANTIC[tone];
  return index === 0 ? ACCENT : NEUTRALS[(index - 1) % NEUTRALS.length];
}

/**
 * Pure SVG bar chart (zero external dependencies). Bars are flat accent
 * with neutral grid hairlines and tabular labels.
 */
export function BarChart({ data = [], title, height = 220 }) {
  const [hoveredIdx, setHoveredIdx] = useState(null);

  if (!data || data.length === 0) {
    return (
      <div style={{ padding: "1.5rem", textAlign: "center", color: "var(--text-muted)" }}>
        No chart data available
      </div>
    );
  }

  const maxValue = Math.max(...data.map((d) => Number(d.value) || 0), 1);
  const minValue = Math.min(...data.map((d) => Number(d.value) || 0), 0);
  const range = maxValue - minValue || 1;
  const zeroY = 15 + (maxValue / range) * (height - 50);
  const chartHeight = height - 50;
  const barWidth = Math.max(16, Math.min(48, Math.floor(600 / (data.length * 1.5))));
  const highlightIdx = data.reduce(
    (best, d, idx) => ((Number(d.value) || 0) > (Number(data[best]?.value) || 0) ? idx : best),
    0
  );

  return (
    <div style={{ width: "100%", overflowX: "auto" }}>
      {title && (
        <h4 style={{ margin: "0 0 0.75rem", fontSize: "0.9375rem", fontWeight: 500, color: "var(--text-main)" }}>
          {title}
        </h4>
      )}
      <svg
        viewBox={`0 0 ${Math.max(500, data.length * 60)} ${height}`}
        style={{ width: "100%", height: `${height}px`, overflow: "visible" }}
        role="img"
        aria-label={title || "Bar chart"}
      >
        {[0, 0.25, 0.5, 0.75, 1].map((pct, idx) => {
          const y = chartHeight * (1 - pct) + 15;
          const gridValue = minValue + range * pct;
          return (
            <g key={idx}>
              <line
                x1="45"
                y1={y}
                x2={Math.max(480, data.length * 60)}
                y2={y}
                stroke="var(--border-subtle)"
                strokeWidth="1"
              />
              <text
                x="40"
                y={y + 3}
                textAnchor="end"
                fontSize="11"
                fill="var(--text-muted)"
                style={{ fontVariantNumeric: "tabular-nums" }}
              >
                {Math.round(gridValue).toLocaleString()}
              </text>
            </g>
          );
        })}

        {data.map((d, idx) => {
          const val = Number(d.value) || 0;
          const barH = Math.max(2, (Math.abs(val) / range) * chartHeight);
          const x = 55 + idx * 55;
          const y = val >= 0 ? zeroY - barH : zeroY;
          const isHovered = hoveredIdx === idx;
          const tone = d.tone || d.semantic;
          const fill = tone && SEMANTIC[tone]
            ? SEMANTIC[tone]
            : idx === highlightIdx || isHovered
              ? ACCENT
              : NEUTRALS[1];
          return (
            <g
              key={idx}
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
            >
              <rect x={x} y={y} width={barWidth} height={barH} rx="2" fill={val < 0 ? SEMANTIC.danger : fill} />
              {(isHovered || val < 0) && (
                <text
                  x={x + barWidth / 2}
                  y={val >= 0 ? y - 6 : y + barH + 14}
                  textAnchor="middle"
                  fontSize="11"
                  fontWeight="500"
                  fill="var(--text-main)"
                  style={{ fontVariantNumeric: "tabular-nums" }}
                >
                  {val.toLocaleString()}
                </text>
              )}
              <text
                x={x + barWidth / 2}
                y={chartHeight + 32}
                textAnchor="middle"
                fontSize="11"
                fill="var(--text-muted)"
              >
                {String(d.label).length > 8 ? String(d.label).slice(0, 7) + "…" : d.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/**
 * Pure SVG donut chart with legend. First segment is the accent, the rest
 * neutral steps, unless a segment carries a semantic tone.
 */
export function DonutChart({ data = [], title, size = 180 }) {
  if (!data || data.length === 0) {
    return (
      <div style={{ padding: "1.25rem", textAlign: "center", color: "var(--text-muted)" }}>
        No distribution data
      </div>
    );
  }

  const total = data.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
  const radius = size * 0.4;
  const strokeWidth = size * 0.16;
  const center = size / 2;
  const circumference = 2 * Math.PI * radius;
  let accumulatedPercent = 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
      {title && (
        <h4 style={{ margin: "0 0 0.5rem", fontSize: "0.9375rem", fontWeight: 500, color: "var(--text-main)" }}>
          {title}
        </h4>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: "1.25rem", flexWrap: "wrap", justifyContent: "center" }}>
        <div style={{ position: "relative", width: size, height: size }}>
          <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={title || "Donut chart"}>
            {data.map((d, idx) => {
              const val = Number(d.value) || 0;
              const percent = total > 0 ? val / total : 0;
              const strokeDasharray = `${percent * circumference} ${circumference}`;
              const strokeDashoffset = -(accumulatedPercent * circumference);
              accumulatedPercent += percent;
              return (
                <circle
                  key={idx}
                  cx={center}
                  cy={center}
                  r={radius}
                  fill="transparent"
                  stroke={seriesColor(d, idx)}
                  strokeWidth={strokeWidth}
                  strokeDasharray={strokeDasharray}
                  strokeDashoffset={strokeDashoffset}
                  transform={`rotate(-90 ${center} ${center})`}
                />
              );
            })}
          </svg>
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              pointerEvents: "none"
            }}
          >
            <span className="tabular-nums" style={{ fontSize: "1.25rem", fontWeight: 500, color: "var(--text-main)" }}>
              {total.toLocaleString()}
            </span>
            <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>Total</span>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", maxWidth: "11.25rem" }}>
          {data.slice(0, 6).map((d, idx) => {
            const pct = total > 0 ? Math.round((Number(d.value) / total) * 100) : 0;
            return (
              <div key={idx} style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "0.8125rem" }}>
                <span style={{ width: "0.5rem", height: "0.5rem", borderRadius: "2px", background: seriesColor(d, idx), flexShrink: 0 }} />
                <span style={{ color: "var(--text-muted)", flex: 1, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {d.label}
                </span>
                <span className="tabular-nums" style={{ fontWeight: 500, color: "var(--text-main)" }}>{pct}%</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
