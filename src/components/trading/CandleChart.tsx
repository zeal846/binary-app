import { useEffect, useRef, useState } from "react";
import type { Candle } from "@/lib/market";
import { formatPrice } from "@/lib/trading-utils";

interface CandleChartProps {
  candles: Candle[];
  height?: number;
}

const UP_COLOR = "var(--up, #10b981)";
const DOWN_COLOR = "var(--down, #f43f5e)";

/**
 * Lightweight hand-rolled SVG candlestick chart (no chart library).
 * Renders the last 48 candles with a price axis and last-close line.
 */
export function CandleChart({ candles, height = 300 }: CandleChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const view = candles.slice(-48);
  const n = view.length;
  if (n === 0 || width < 120) {
    return (
      <div
        ref={wrapRef}
        style={{ height }}
        className="flex w-full items-center justify-center"
      >
        <span className="text-xs text-muted-foreground">Waiting for market feed…</span>
      </div>
    );
  }

  const padR = 68;
  const padL = 8;
  const padT = 14;
  const padB = 10;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  let min = Infinity;
  let max = -Infinity;
  for (const c of view) {
    if (c.low < min) min = c.low;
    if (c.high > max) max = c.high;
  }
  const span = max - min || 1;
  min -= span * 0.08;
  max += span * 0.08;

  const x = (i: number) => padL + (i / (n - 1)) * plotW;
  const y = (v: number) => padT + (1 - (v - min) / (max - min)) * plotH;

  const slot = plotW / n;
  const bodyW = Math.max(2, Math.min(slot * 0.62, 14));
  const lastClose = view[n - 1].close;
  const lastY = y(lastClose);
  const lastUp = lastClose >= (view[n - 2]?.close ?? lastClose);

  const gridLines = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div ref={wrapRef} className="w-full" style={{ height }}>
      <svg width={width} height={height} className="block select-none text-foreground">
        <defs>
          <linearGradient id="chartAreaFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.14" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* grid + price axis */}
        {gridLines.map((f) => {
          const gy = padT + f * plotH;
          return (
            <g key={f}>
              <line
                x1={padL}
                x2={width - padR}
                y1={gy}
                y2={gy}
                stroke="currentColor"
                strokeOpacity={0.06}
              />
              <text
                x={width - padR + 8}
                y={gy + 3}
                fontSize={10}
                fill="currentColor"
                fillOpacity={0.5}
              >
                {formatPrice(min + (max - min) * (1 - f))}
              </text>
            </g>
          );
        })}

        {/* last-close line */}
        <line
          x1={padL}
          x2={width - padR}
          y1={lastY}
          y2={lastY}
          stroke="currentColor"
          strokeOpacity={0.22}
          strokeDasharray="4 4"
        />
        <text
          x={width - padR + 8}
          y={lastY - 5}
          fontSize={10}
          fontWeight={600}
          fill="currentColor"
          fillOpacity={0.85}
        >
          {formatPrice(lastClose)}
        </text>

        {/* subtle area under the close line */}
        <path
          d={`M ${padL} ${lastY} L ${width - padR} ${lastY} L ${width - padR} ${padT + plotH} L ${padL} ${padT + plotH} Z`}
          fill="url(#chartAreaFill)"
        />

        {/* candles */}
        {view.map((c, i) => {
          const up = c.close >= c.open;
          const color = up ? UP_COLOR : DOWN_COLOR;
          const cx = x(i);
          const yTop = y(Math.max(c.open, c.close));
          const h = Math.max(1, Math.abs(y(c.open) - y(c.close)));
          return (
            <g key={i}>
              <line
                x1={cx}
                x2={cx}
                y1={y(c.high)}
                y2={y(c.low)}
                stroke={color}
                strokeWidth={1}
                opacity={0.85}
              />
              <rect
                x={cx - bodyW / 2}
                y={yTop}
                width={bodyW}
                height={h}
                rx={1}
                fill={color}
              />
            </g>
          );
        })}

        {/* last price pulse */}
        <circle cx={x(n - 1)} cy={lastY} r={3} fill={lastUp ? UP_COLOR : DOWN_COLOR}>
          <animate attributeName="r" values="2.5;4;2.5" dur="1.6s" repeatCount="indefinite" />
        </circle>
      </svg>
    </div>
  );
}
