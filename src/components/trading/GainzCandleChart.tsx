import { useEffect, useRef, useState } from "react";
import { formatGainzPrice, type GainzBar } from "@/lib/gainzalgo";
import type { GainzSignal } from "@/lib/gainzalgo-indicators";

interface GainzCandleChartProps {
  bars: GainzBar[];
  signals: GainzSignal[];
  decimals: number;
  intervalSeconds: number;
  symbolLabel: string;
  className?: string;
}

interface Size {
  w: number;
  h: number;
}

const UP = "#10b981";
const DOWN = "#f43f5e";
const GRID = "rgba(148, 163, 184, 0.12)";
const AXIS = "rgba(148, 163, 184, 0.9)";
const CROSS = "rgba(148, 163, 184, 0.55)";
const MONO = "11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const MONO_BOLD =
  "600 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

const PAD_L = 8;
const PAD_R = 84;
const PAD_T = 30;
const PAD_B = 22;
const VOL_H = 40;
const VOL_GAP = 8;
const MIN_VISIBLE = 20;
const MAX_VISIBLE = 320;
const DEFAULT_VISIBLE = 110;

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function formatAxisTime(seconds: number, intervalSeconds: number): string {
  const d = new Date(seconds * 1000);
  if (intervalSeconds >= 1800) {
    return d.toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }
  return d.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/**
 * Interactive canvas candlestick chart for the GainzAlgo feed.
 * Crosshair + OHLC legend, wheel zoom, drag pan, volume, BUY/SELL signal
 * markers and TP/SL levels for the latest signal. Draws only the real bars
 * passed in — it never fabricates candles.
 */
export function GainzCandleChart({
  bars,
  signals,
  decimals,
  intervalSeconds,
  symbolLabel,
  className,
}: GainzCandleChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{ x: number; offset: number } | null>(null);
  const [size, setSize] = useState<Size>({ w: 0, h: 0 });
  const [visibleBars, setVisibleBars] = useState(DEFAULT_VISIBLE);
  const [panOffset, setPanOffset] = useState(0);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);

  const total = bars.length;

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.clientWidth);
      const h = Math.round(el.clientHeight);
      if (w > 0 && h > 0) {
        setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      }
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (total < 5) return;
      e.preventDefault();
      const factor = e.deltaY > 0 ? 1.15 : 1 / 1.15;
      const max = Math.max(MIN_VISIBLE, Math.min(total, MAX_VISIBLE));
      setVisibleBars((v) =>
        Math.round(Math.min(max, Math.max(MIN_VISIBLE, v * factor))),
      );
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [total]);

  const plotW = Math.max(10, size.w - PAD_L - PAD_R);
  const count =
    total === 0
      ? 0
      : Math.min(total, Math.max(MIN_VISIBLE, Math.min(MAX_VISIBLE, visibleBars)));
  const maxOffset = Math.max(0, total - count);
  const offset = Math.min(maxOffset, Math.max(0, panOffset));
  const start = total - count - offset;
  const end = total - offset;
  const slot = count > 0 ? plotW / count : 0;

  let hoverIndex: number | null = null;
  if (hover && slot > 0 && count > 0) {
    const rel = Math.floor((hover.x - PAD_L) / slot);
    if (rel >= 0 && rel < count) hoverIndex = start + rel;
  }
  const legendBar =
    legendIndexBar(bars, hoverIndex) ?? (end > 0 ? bars[end - 1] : null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || size.w === 0 || size.h === 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(size.w * dpr);
    canvas.height = Math.round(size.h * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);

    const plotL = PAD_L;
    const plotR = size.w - PAD_R;
    const width = Math.max(10, plotR - plotL);
    const plotT = PAD_T;
    const axisBottom = size.h - PAD_B;
    const volTop = axisBottom - VOL_H;
    const priceBottom = volTop - VOL_GAP;
    if (priceBottom - plotT < 20) return;

    if (total === 0 || count === 0) return;

    const barCount = count;
    const from = start;
    const to = end;
    const step = width / barCount;
    const view = bars.slice(from, to);
    const lastSignal = signals.length > 0 ? signals[signals.length - 1] : null;

    let min = Infinity;
    let max = -Infinity;
    for (const b of view) {
      if (b.low < min) min = b.low;
      if (b.high > max) max = b.high;
    }
    if (lastSignal && lastSignal.index >= from && lastSignal.index < to) {
      for (const level of [lastSignal.takeProfit, lastSignal.stopLoss]) {
        if (level !== null && Number.isFinite(level)) {
          if (level < min) min = level;
          if (level > max) max = level;
        }
      }
    }
    const rawSpan = max - min || Math.max(Math.abs(max) * 0.001, 0.0001);
    min -= rawSpan * 0.06;
    max += rawSpan * 0.06;
    const span = max - min;
    const priceToY = (v: number) =>
      plotT + (1 - (v - min) / span) * (priceBottom - plotT);
    const idxToX = (i: number) => plotL + (i - from + 0.5) * step;

    // ── Grid + price axis ────────────────────────────────────────────────
    const priceTicks = 5;
    ctx.lineWidth = 1;
    ctx.font = MONO;
    ctx.textBaseline = "middle";
    for (let i = 0; i <= priceTicks; i++) {
      const y = plotT + (i / priceTicks) * (priceBottom - plotT);
      const price = max - (i / priceTicks) * span;
      ctx.strokeStyle = GRID;
      ctx.beginPath();
      ctx.moveTo(plotL, Math.round(y) + 0.5);
      ctx.lineTo(plotR, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.fillStyle = AXIS;
      ctx.textAlign = "left";
      ctx.fillText(formatGainzPrice(price, decimals), plotR + 8, y);
    }

    // ── Time axis ────────────────────────────────────────────────────────
    const timeTicks = Math.min(6, Math.max(2, Math.floor(width / 110)));
    ctx.textAlign = "center";
    for (let k = 0; k <= timeTicks; k++) {
      const idx = from + Math.round((k / timeTicks) * (barCount - 1));
      const x = idxToX(idx);
      ctx.strokeStyle = GRID;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, plotT);
      ctx.lineTo(Math.round(x) + 0.5, axisBottom);
      ctx.stroke();
      const label = formatAxisTime(bars[idx].time, intervalSeconds);
      const lx = Math.min(plotR - 36, Math.max(plotL + 36, x));
      ctx.fillStyle = AXIS;
      ctx.fillText(label, lx, size.h - PAD_B / 2 + 2);
    }

    // ── Volume ───────────────────────────────────────────────────────────
    let maxVol = 0;
    for (const b of view) if (b.volume > maxVol) maxVol = b.volume;
    if (maxVol > 0) {
      const volW = Math.max(1, Math.min(step * 0.64, 16));
      for (let j = 0; j < barCount; j++) {
        const b = view[j];
        if (!(b.volume > 0)) continue;
        const h = Math.max(1, (b.volume / maxVol) * VOL_H);
        const x = idxToX(from + j);
        ctx.fillStyle =
          b.close >= b.open
            ? "rgba(16, 185, 129, 0.35)"
            : "rgba(244, 63, 94, 0.35)";
        ctx.fillRect(x - volW / 2, axisBottom - h, volW, h);
      }
    }

    // ── Candles ──────────────────────────────────────────────────────────
    const bodyW = Math.max(1.5, Math.min(step * 0.64, 16));
    for (let j = 0; j < barCount; j++) {
      const b = view[j];
      const x = idxToX(from + j);
      const up = b.close >= b.open;
      const color = up ? UP : DOWN;
      const yHigh = priceToY(b.high);
      const yLow = priceToY(b.low);
      const yOpen = priceToY(b.open);
      const yClose = priceToY(b.close);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, yHigh);
      ctx.lineTo(x, yLow);
      ctx.stroke();
      const top = Math.min(yOpen, yClose);
      const bodyH = Math.max(1, Math.abs(yClose - yOpen));
      ctx.fillStyle = color;
      ctx.fillRect(x - bodyW / 2, top, bodyW, bodyH);
    }

    // ── TP/SL levels for the latest signal ───────────────────────────────
    if (
      lastSignal &&
      lastSignal.index >= from &&
      lastSignal.index < to &&
      (lastSignal.takeProfit !== null || lastSignal.stopLoss !== null)
    ) {
      const sx = Math.max(plotL, idxToX(lastSignal.index));
      const levels: Array<[number, string, string]> = [];
      if (lastSignal.takeProfit !== null) {
        levels.push([lastSignal.takeProfit, UP, "TP"]);
      }
      if (lastSignal.stopLoss !== null) {
        levels.push([lastSignal.stopLoss, DOWN, "SL"]);
      }
      ctx.font = MONO_BOLD;
      for (const [value, color, label] of levels) {
        const y = priceToY(value);
        if (y < plotT || y > priceBottom) continue;
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.85;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(sx, Math.round(y) + 0.5);
        ctx.lineTo(plotR, Math.round(y) + 0.5);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        const text = `${label} ${formatGainzPrice(value, decimals)}`;
        const tw = ctx.measureText(text).width;
        const tx = Math.min(
          plotR - tw - 4,
          Math.max(plotL + 4, sx + 6),
        );
        ctx.fillStyle = color;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(text, tx, y - 8);
      }
    }

    // ── BUY/SELL signal markers ──────────────────────────────────────────
    ctx.font = MONO_BOLD;
    for (const sig of signals) {
      if (sig.index < from || sig.index >= to) continue;
      const x = idxToX(sig.index);
      const isBuy = sig.direction === "buy";
      const color = isBuy ? UP : DOWN;
      const anchorY = priceToY(sig.labelPrice);
      const tipY = isBuy ? anchorY + 6 : anchorY - 6;
      const baseY = isBuy ? tipY + 8 : tipY - 8;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(x, tipY);
      ctx.lineTo(x - 5, baseY);
      ctx.lineTo(x + 5, baseY);
      ctx.closePath();
      ctx.fill();

      const text = isBuy ? "BUY" : "SELL";
      const tw = ctx.measureText(text).width + 10;
      const boxH = 14;
      let boxY = isBuy ? baseY + 2 : baseY - 2 - boxH;
      boxY = Math.max(plotT + 2, Math.min(priceBottom - boxH - 2, boxY));
      const boxX = Math.min(
        plotR - tw - 2,
        Math.max(plotL + 2, x - tw / 2),
      );
      ctx.fillStyle = color;
      roundRect(ctx, boxX, boxY, tw, boxH, 3);
      ctx.fill();
      ctx.fillStyle = "#071018";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, boxX + tw / 2, boxY + boxH / 2 + 0.5);
    }

    // ── Last price line + tag ────────────────────────────────────────────
    const lastBar = bars[total - 1];
    const lastUp = lastBar.close >= lastBar.open;
    const lastY = priceToY(lastBar.close);
    ctx.strokeStyle = lastUp ? UP : DOWN;
    ctx.globalAlpha = 0.7;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(plotL, Math.round(lastY) + 0.5);
    ctx.lineTo(plotR, Math.round(lastY) + 0.5);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    {
      const tag = formatGainzPrice(lastBar.close, decimals);
      ctx.font = MONO_BOLD;
      const tw = ctx.measureText(tag).width;
      const tagW = Math.max(tw + 10, PAD_R - 6);
      ctx.fillStyle = lastUp ? UP : DOWN;
      roundRect(ctx, plotR + 4, lastY - 9, tagW, 18, 3);
      ctx.fill();
      ctx.fillStyle = "#071018";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(tag, plotR + 9, lastY + 0.5);
    }

    // ── Crosshair ────────────────────────────────────────────────────────
    if (
      hover &&
      hover.x >= plotL &&
      hover.x <= plotR &&
      hover.y >= plotT &&
      hover.y <= axisBottom
    ) {
      const snapIdx =
        slot > 0 ? Math.floor((hover.x - PAD_L) / slot) : -1;
      const hasSnap = snapIdx >= 0 && snapIdx < barCount;
      const cx = hasSnap ? idxToX(from + snapIdx) : hover.x;
      ctx.strokeStyle = CROSS;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(Math.round(cx) + 0.5, plotT);
      ctx.lineTo(Math.round(cx) + 0.5, axisBottom);
      ctx.moveTo(plotL, Math.round(hover.y) + 0.5);
      ctx.lineTo(plotR, Math.round(hover.y) + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);

      if (hover.y <= priceBottom) {
        const priceAtY =
          max - ((hover.y - plotT) / (priceBottom - plotT)) * span;
        const tag = formatGainzPrice(priceAtY, decimals);
        ctx.font = MONO_BOLD;
        const tw = ctx.measureText(tag).width;
        const tagW = Math.max(tw + 10, PAD_R - 6);
        ctx.fillStyle = "#1e293b";
        roundRect(ctx, plotR + 4, hover.y - 9, tagW, 18, 3);
        ctx.fill();
        ctx.fillStyle = "#e2e8f0";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(tag, plotR + 9, hover.y + 0.5);
      }

      if (hasSnap) {
        const label = formatAxisTime(
          bars[from + snapIdx].time,
          intervalSeconds,
        );
        ctx.font = MONO;
        const tw = ctx.measureText(label).width + 12;
        const lx = Math.min(
          plotR - tw,
          Math.max(plotL, Math.round(cx) - tw / 2),
        );
        ctx.fillStyle = "#1e293b";
        roundRect(ctx, lx, size.h - PAD_B + 1, tw, 18, 3);
        ctx.fill();
        ctx.fillStyle = "#e2e8f0";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, lx + tw / 2, size.h - PAD_B + 10.5);
      }
    }
  }, [
    bars,
    signals,
    decimals,
    intervalSeconds,
    size,
    visibleBars,
    panOffset,
    hover,
    total,
    count,
    start,
    end,
    slot,
    plotW,
  ]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || total === 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { x: e.clientX, offset };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setHover({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    const drag = dragRef.current;
    if (!drag || slot <= 0) return;
    const dx = e.clientX - drag.x;
    // Dragging the candles to the right reveals older bars (higher offset).
    const next = drag.offset - Math.round(dx / slot);
    setPanOffset(Math.min(maxOffset, Math.max(0, next)));
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      dragRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  };

  return (
    <div
      ref={wrapRef}
      data-testid="gainz-chart-canvas"
      className={`relative touch-none select-none ${className ?? ""}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onPointerLeave={(e) => {
        endDrag(e);
        setHover(null);
      }}
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
      {legendBar && (
        <div className="pointer-events-none absolute left-2 top-1.5 flex max-w-[calc(100%-1rem)] items-center gap-x-2 overflow-hidden whitespace-nowrap text-[10px] tabular-nums sm:left-3 sm:text-[11px]">
          <span className="hidden font-bold text-foreground sm:inline">
            {symbolLabel}
          </span>
          {(
            [
              ["O", legendBar.open],
              ["H", legendBar.high],
              ["L", legendBar.low],
              ["C", legendBar.close],
            ] as const
          ).map(([label, value]) => (
            <span key={label}>
              <span className="text-muted-foreground">{label} </span>
              <span
                style={{
                  color: legendBar.close >= legendBar.open ? UP : DOWN,
                }}
              >
                {formatGainzPrice(value, decimals)}
              </span>
            </span>
          ))}
          <span
            className={
              hoverIndex === null ? "text-muted-foreground" : "text-foreground"
            }
          >
            ×{count}
          </span>
        </div>
      )}
    </div>
  );
}

function legendIndexBar(bars: GainzBar[], index: number | null): GainzBar | null {
  if (index === null || index < 0 || index >= bars.length) return null;
  return bars[index];
}
