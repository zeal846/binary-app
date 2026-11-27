import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { formatUsd } from "@/lib/trading-utils";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Activity, Bot, BrainCircuit, CircleDollarSign, Coins, Gauge, MousePointerClick, ShieldCheck, TrendingDown, TrendingUp, Users, Zap } from "lucide-react";

const tooltipStyle = {
  background: "var(--card)",
  border: "1px solid var(--border)",
  borderRadius: 10,
  fontSize: 12,
};

/** Cumulative equity curve over settled trades. */
export function EquityCurveCard({ curve }: { curve: { i: number; equity: number }[] }) {
  return (
    <Card className="border-border/70 shadow-none xl:col-span-2">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <TrendingUp className="size-4 text-amber-400" /> Equity curve
        </CardTitle>
      </CardHeader>
      <CardContent>
        {curve.length >= 2 ? (
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={curve} margin={{ top: 6, right: 12, bottom: 0, left: -8 }}>
                <defs>
                  <linearGradient id="eqGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--gold, #f5c451)" stopOpacity={0.35} />
                    <stop offset="100%" stopColor="var(--gold, #f5c451)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="currentColor" strokeOpacity={0.06} />
                <XAxis
                  dataKey="i"
                  stroke="currentColor"
                  strokeOpacity={0.3}
                  fontSize={10}
                  tickLine={false}
                />
                <YAxis
                  stroke="currentColor"
                  strokeOpacity={0.3}
                  fontSize={10}
                  tickLine={false}
                  tickFormatter={(v: number) => formatUsd(v)}
                />
                <Tooltip
                  contentStyle={tooltipStyle}
                  labelFormatter={(l) => `Trade #${l}`}
                  formatter={(v) => [formatUsd(Number(v), { sign: true }), "Equity"]}
                />
                <Area
                  type="monotone"
                  dataKey="equity"
                  stroke="var(--gold, #f5c451)"
                  strokeWidth={2}
                  fill="url(#eqGrad)"
                  dot={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="flex h-64 items-center justify-center text-sm text-muted-foreground">
            No settled trades in this scope yet.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/** Win rate + net P&L per expiry timeframe. */
export function WinRateByTimeframeCard({
  byTimeframe,
}: {
  byTimeframe: { name: string; winRate: number; trades: number; net: number }[];
}) {
  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Gauge className="size-4 text-amber-400" /> Win rate by timeframe
        </CardTitle>
      </CardHeader>
      <CardContent>
        {byTimeframe.length ? (
          <>
            <div className="h-64" data-testid="timeframe-chart">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={byTimeframe} margin={{ top: 6, right: 8, bottom: 0, left: -20 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="currentColor" strokeOpacity={0.06} />
                  <XAxis dataKey="name" stroke="currentColor" strokeOpacity={0.3} fontSize={10} tickLine={false} />
                  <YAxis
                    yAxisId="rate"
                    domain={[0, 100]}
                    stroke="currentColor"
                    strokeOpacity={0.3}
                    fontSize={10}
                    tickLine={false}
                  />
                  <YAxis yAxisId="net" orientation="right" hide />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    formatter={(v: number, name, props) => {
                      const p = props?.payload as
                        | { trades?: number }
                        | undefined;
                      if (name === "net") {
                        return [
                          formatUsd(Number(v), { sign: true }),
                          "Net P/L",
                        ];
                      }
                      return [
                        `${Number(v).toFixed(0)}% (${p?.trades ?? 0} trades)`,
                        "Win rate",
                      ];
                    }}
                  />
                  <Bar yAxisId="rate" dataKey="winRate" radius={[6, 6, 0, 0]}>
                    {byTimeframe.map((d, i) => (
                      <Cell
                        key={i}
                        fill={
                          d.winRate >= 60
                            ? "var(--up, #10b981)"
                            : "var(--gold, #f5c451)"
                        }
                      />
                    ))}
                  </Bar>
                  <Line
                    yAxisId="net"
                    type="monotone"
                    dataKey="net"
                    stroke="var(--gold, #f5c451)"
                    strokeWidth={2}
                    dot={{ r: 3, fill: "var(--gold, #f5c451)", strokeWidth: 0 }}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            {/* Legend — win rate % (bars) vs net P&L $ (line) */}
            <div className="mt-2 flex items-center justify-center gap-5 text-[10px] text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <span className="size-2 rounded-sm bg-emerald-400" /> Win rate %
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-0.5 w-3 rounded bg-amber-400" /> Net P/L $
              </span>
            </div>
          </>
        ) : (
          <p className="flex h-64 items-center justify-center text-sm text-muted-foreground">
            No data yet.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/** Win rate + net P&L split by execution mode (auto vs manual). */
export function WinRateByModeCard({
  byMode,
}: {
  byMode: {
    mode: string;
    label: string;
    trades: number;
    wins: number;
    winRate: number;
    net: number;
  }[];
}) {
  const chartData = byMode.map((m) => ({
    name: m.label,
    winRate: Math.round(m.winRate * 10) / 10,
    net: Math.round(m.net * 100) / 100,
  }));
  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Gauge className="size-4 text-amber-400" /> Win rate by mode
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {/* Chart — win rate bars per mode with a net-P&L trend line */}
        {chartData.length >= 2 ? (
          <div className="h-44" data-testid="mode-chart">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chartData} margin={{ top: 6, right: 8, bottom: 0, left: -22 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="currentColor" strokeOpacity={0.06} />
                <XAxis dataKey="name" stroke="currentColor" strokeOpacity={0.3} fontSize={10} tickLine={false} />
                <YAxis
                  yAxisId="rate"
                  domain={[0, 100]}
                  stroke="currentColor"
                  strokeOpacity={0.3}
                  fontSize={10}
                  tickLine={false}
                />
                <YAxis yAxisId="net" orientation="right" hide />
                <Tooltip
                  contentStyle={tooltipStyle}
                  formatter={(v: number, name) => {
                    if (name === "net") {
                      return [formatUsd(Number(v), { sign: true }), "Net P/L"];
                    }
                    return [`${Number(v).toFixed(1)}%`, "Win rate"];
                  }}
                />
                <Bar yAxisId="rate" dataKey="winRate" radius={[6, 6, 0, 0]}>
                  {chartData.map((d, i) => (
                    <Cell
                      key={i}
                      fill={
                        d.winRate >= 50
                          ? "var(--up, #10b981)"
                          : "var(--down, #f43f5e)"
                      }
                    />
                  ))}
                </Bar>
                <Line
                  yAxisId="net"
                  type="monotone"
                  dataKey="net"
                  stroke="var(--gold, #f5c451)"
                  strokeWidth={2}
                  dot={{ r: 3, fill: "var(--gold, #f5c451)", strokeWidth: 0 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        ) : chartData.length === 1 ? (
          <div className="h-44" data-testid="mode-chart">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chartData} margin={{ top: 6, right: 8, bottom: 0, left: -22 }}>
                <XAxis dataKey="name" stroke="currentColor" strokeOpacity={0.3} fontSize={10} tickLine={false} />
                <YAxis
                  yAxisId="rate"
                  domain={[0, 100]}
                  stroke="currentColor"
                  strokeOpacity={0.3}
                  fontSize={10}
                  tickLine={false}
                />
                <YAxis yAxisId="net" orientation="right" hide />
                <Bar yAxisId="rate" dataKey="winRate" radius={[6, 6, 0, 0]}>
                  {chartData.map((d, i) => (
                    <Cell
                      key={i}
                      fill={
                        d.winRate >= 50
                          ? "var(--up, #10b981)"
                          : "var(--down, #f43f5e)"
                      }
                    />
                  ))}
                </Bar>
                <Line
                  yAxisId="net"
                  type="monotone"
                  dataKey="net"
                  stroke="var(--gold, #f5c451)"
                  strokeWidth={2}
                  dot={{ r: 3, fill: "var(--gold, #f5c451)", strokeWidth: 0 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        ) : null}

        {/* Legend — win rate % (bars) vs net P&L $ (line) */}
        {chartData.length > 0 ? (
          <div className="flex items-center justify-center gap-5 text-[10px] text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span className="size-2 rounded-sm bg-emerald-400" /> Win rate %
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-3 rounded bg-amber-400" /> Net P/L $
            </span>
          </div>
        ) : null}

        <div className="flex flex-col gap-2">
        {byMode.length ? (
          byMode.map((m) => (
            <div
              key={m.mode}
              className="flex items-center gap-3 rounded-lg border border-border/60 bg-card/60 p-3"
            >
              <div
                className={`flex size-9 shrink-0 items-center justify-center rounded-lg ${
                  m.mode === "manual"
                    ? "bg-emerald-500/10 text-emerald-400"
                    : "bg-sky-500/10 text-sky-400"
                }`}
              >
                {m.mode === "manual" ? (
                  <MousePointerClick className="size-4" />
                ) : (
                  <Zap className="size-4" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between text-xs">
                  <p className="font-bold">
                    {m.label}{" "}
                    <span className="text-[10px] font-normal text-muted-foreground">
                      ({m.mode === "manual" ? "physical clicks" : "non-physical"})
                    </span>
                  </p>
                  <p
                    className={`font-mono font-bold tabular-nums ${
                      m.winRate >= 50 ? "text-emerald-400" : "text-rose-400"
                    }`}
                  >
                    {m.winRate.toFixed(0)}%
                  </p>
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-border/40">
                  <div
                    className={`h-full rounded-full transition-all ${
                      m.winRate >= 50 ? "bg-emerald-500" : "bg-rose-500"
                    }`}
                    style={{ width: `${Math.min(100, m.winRate)}%` }}
                  />
                </div>
                <p className="mt-1 text-[10px] text-muted-foreground">
                  {m.trades} trades · {m.wins}W ·{" "}
                  <span
                    className={`font-mono font-bold tabular-nums ${
                      m.net >= 0 ? "text-emerald-400" : "text-rose-400"
                    }`}
                  >
                    {formatUsd(m.net, { sign: true })}
                  </span>
                </p>
              </div>
            </div>
          ))
        ) : (
          <p className="py-6 text-center text-sm text-muted-foreground">
            No settled trades yet.
          </p>
        )}
        </div>
      </CardContent>
    </Card>
  );
}

/** Win rate + net P&L per confidence-guide tier — proves the ≥% gate promise. */
export function WinRateByTierCard({
  byTier,
}: {
  byTier: { name: string; winRate: number; trades: number; net: number }[];
}) {
  const chartData = byTier.map((t) => ({
    name: t.name,
    winRate: Math.round(t.winRate * 10) / 10,
    net: Math.round(t.net * 100) / 100,
  }));
  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <ShieldCheck className="size-4 text-amber-400" /> Win rate by confidence tier
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {chartData.length >= 2 ? (
          <div className="h-44" data-testid="tier-chart">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chartData} margin={{ top: 6, right: 8, bottom: 0, left: -22 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="currentColor" strokeOpacity={0.06} />
                <XAxis dataKey="name" stroke="currentColor" strokeOpacity={0.3} fontSize={10} tickLine={false} />
                <YAxis
                  yAxisId="rate"
                  domain={[0, 100]}
                  stroke="currentColor"
                  strokeOpacity={0.3}
                  fontSize={10}
                  tickLine={false}
                />
                <YAxis yAxisId="net" orientation="right" hide />
                <Tooltip
                  contentStyle={tooltipStyle}
                  formatter={(v: number, name) => {
                    if (name === "net") {
                      return [formatUsd(Number(v), { sign: true }), "Net P/L"];
                    }
                    return [`${Number(v).toFixed(1)}%`, "Win rate"];
                  }}
                />
                <Bar yAxisId="rate" dataKey="winRate" radius={[6, 6, 0, 0]}>
                  {chartData.map((d, i) => (
                    <Cell
                      key={i}
                      fill={
                        d.winRate >= 50
                          ? "var(--up, #10b981)"
                          : "var(--down, #f43f5e)"
                      }
                    />
                  ))}
                </Bar>
                <Line
                  yAxisId="net"
                  type="monotone"
                  dataKey="net"
                  stroke="var(--gold, #f5c451)"
                  strokeWidth={2}
                  dot={{ r: 3, fill: "var(--gold, #f5c451)", strokeWidth: 0 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        ) : chartData.length === 1 ? (
          <div className="h-44" data-testid="tier-chart">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chartData} margin={{ top: 6, right: 8, bottom: 0, left: -22 }}>
                <XAxis dataKey="name" stroke="currentColor" strokeOpacity={0.3} fontSize={10} tickLine={false} />
                <YAxis
                  yAxisId="rate"
                  domain={[0, 100]}
                  stroke="currentColor"
                  strokeOpacity={0.3}
                  fontSize={10}
                  tickLine={false}
                />
                <YAxis yAxisId="net" orientation="right" hide />
                <Bar yAxisId="rate" dataKey="winRate" radius={[6, 6, 0, 0]}>
                  {chartData.map((d, i) => (
                    <Cell
                      key={i}
                      fill={
                        d.winRate >= 50
                          ? "var(--up, #10b981)"
                          : "var(--down, #f43f5e)"
                      }
                    />
                  ))}
                </Bar>
                <Line
                  yAxisId="net"
                  type="monotone"
                  dataKey="net"
                  stroke="var(--gold, #f5c451)"
                  strokeWidth={2}
                  dot={{ r: 3, fill: "var(--gold, #f5c451)", strokeWidth: 0 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        ) : null}

        {chartData.length > 0 ? (
          <div className="flex items-center justify-center gap-5 text-[10px] text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span className="size-2 rounded-sm bg-emerald-400" /> Win rate %
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-3 rounded bg-amber-400" /> Net P/L $
            </span>
          </div>
        ) : null}

        <div className="flex flex-col gap-1.5">
          {byTier.length ? (
            byTier.map((t) => (
              <div
                key={t.name}
                className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/60 px-3 py-1.5"
              >
                <p className="font-mono text-[11px] font-bold tabular-nums text-muted-foreground">
                  {t.name}
                </p>
                <p className="text-[10px] text-muted-foreground">{t.trades} trades</p>
                <p
                  className={`font-mono text-[11px] font-bold tabular-nums ${
                    t.winRate >= 50 ? "text-emerald-400" : "text-rose-400"
                  }`}
                >
                  {t.winRate.toFixed(0)}%
                </p>
              </div>
            ))
          ) : (
            <p className="py-6 text-center text-sm text-muted-foreground">
              No settled trades yet.
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/** Win rate + net P&L per dissent band — proves split boards lose more. */
export function WinRateByDissentCard({
  byDissent,
}: {
  byDissent: { name: string; winRate: number; trades: number; net: number }[];
}) {
  const chartData = byDissent.map((d) => ({
    name: d.name,
    winRate: Math.round(d.winRate * 10) / 10,
    net: Math.round(d.net * 100) / 100,
  }));
  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Users className="size-4 text-amber-400" /> Win rate by dissent
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {chartData.length >= 2 ? (
          <div className="h-44" data-testid="dissent-chart">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chartData} margin={{ top: 6, right: 8, bottom: 0, left: -22 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="currentColor" strokeOpacity={0.06} />
                <XAxis dataKey="name" stroke="currentColor" strokeOpacity={0.3} fontSize={10} tickLine={false} />
                <YAxis
                  yAxisId="rate"
                  domain={[0, 100]}
                  stroke="currentColor"
                  strokeOpacity={0.3}
                  fontSize={10}
                  tickLine={false}
                />
                <YAxis yAxisId="net" orientation="right" hide />
                <Tooltip
                  contentStyle={tooltipStyle}
                  formatter={(v: number, name) => {
                    if (name === "net") {
                      return [formatUsd(Number(v), { sign: true }), "Net P/L"];
                    }
                    return [`${Number(v).toFixed(1)}%`, "Win rate"];
                  }}
                />
                <Bar yAxisId="rate" dataKey="winRate" radius={[6, 6, 0, 0]}>
                  {chartData.map((d, i) => (
                    <Cell
                      key={i}
                      fill={
                        d.winRate >= 50
                          ? "var(--up, #10b981)"
                          : "var(--down, #f43f5e)"
                      }
                    />
                  ))}
                </Bar>
                <Line
                  yAxisId="net"
                  type="monotone"
                  dataKey="net"
                  stroke="var(--gold, #f5c451)"
                  strokeWidth={2}
                  dot={{ r: 3, fill: "var(--gold, #f5c451)", strokeWidth: 0 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        ) : chartData.length === 1 ? (
          <div className="h-44" data-testid="dissent-chart">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chartData} margin={{ top: 6, right: 8, bottom: 0, left: -22 }}>
                <XAxis dataKey="name" stroke="currentColor" strokeOpacity={0.3} fontSize={10} tickLine={false} />
                <YAxis
                  yAxisId="rate"
                  domain={[0, 100]}
                  stroke="currentColor"
                  strokeOpacity={0.3}
                  fontSize={10}
                  tickLine={false}
                />
                <YAxis yAxisId="net" orientation="right" hide />
                <Bar yAxisId="rate" dataKey="winRate" radius={[6, 6, 0, 0]}>
                  {chartData.map((d, i) => (
                    <Cell
                      key={i}
                      fill={
                        d.winRate >= 50
                          ? "var(--up, #10b981)"
                          : "var(--down, #f43f5e)"
                      }
                    />
                  ))}
                </Bar>
                <Line
                  yAxisId="net"
                  type="monotone"
                  dataKey="net"
                  stroke="var(--gold, #f5c451)"
                  strokeWidth={2}
                  dot={{ r: 3, fill: "var(--gold, #f5c451)", strokeWidth: 0 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        ) : null}

        {chartData.length > 0 ? (
          <div className="flex items-center justify-center gap-5 text-[10px] text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span className="size-2 rounded-sm bg-emerald-400" /> Win rate %
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-3 rounded bg-amber-400" /> Net P/L $
            </span>
          </div>
        ) : null}

        <div className="flex flex-col gap-1.5">
          {byDissent.length ? (
            byDissent.map((d) => (
              <div
                key={d.name}
                className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/60 px-3 py-1.5"
              >
                <p className="font-mono text-[11px] font-bold tabular-nums text-muted-foreground">
                  {d.name}
                </p>
                <p className="text-[10px] text-muted-foreground">{d.trades} trades</p>
                <p
                  className={`font-mono text-[11px] font-bold tabular-nums ${
                    d.winRate >= 50 ? "text-emerald-400" : "text-rose-400"
                  }`}
                >
                  {d.winRate.toFixed(0)}%
                </p>
              </div>
            ))
          ) : (
            <p className="py-6 text-center text-sm text-muted-foreground">
              No settled trades yet.
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/** Win rate + net P&L per market-regime band — does choppy gold punish entries? */
export function WinRateByVolatilityCard({
  byVolatility,
}: {
  byVolatility: { name: string; winRate: number; trades: number; net: number }[];
}) {
  const chartData = byVolatility.map((d) => ({
    name: d.name,
    winRate: Math.round(d.winRate * 10) / 10,
    net: Math.round(d.net * 100) / 100,
  }));
  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Activity className="size-4 text-amber-400" /> Win rate by volatility
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {chartData.length >= 1 ? (
          <div className="h-44" data-testid="volatility-chart">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chartData} margin={{ top: 6, right: 8, bottom: 0, left: -22 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="currentColor" strokeOpacity={0.06} />
                <XAxis dataKey="name" stroke="currentColor" strokeOpacity={0.3} fontSize={10} tickLine={false} />
                <YAxis
                  yAxisId="rate"
                  domain={[0, 100]}
                  stroke="currentColor"
                  strokeOpacity={0.3}
                  fontSize={10}
                  tickLine={false}
                />
                <YAxis yAxisId="net" orientation="right" hide />
                <Tooltip
                  contentStyle={tooltipStyle}
                  formatter={(v: number, name) => {
                    if (name === "net") {
                      return [formatUsd(Number(v), { sign: true }), "Net P/L"];
                    }
                    return [`${Number(v).toFixed(1)}%`, "Win rate"];
                  }}
                />
                <Bar yAxisId="rate" dataKey="winRate" radius={[6, 6, 0, 0]}>
                  {chartData.map((d, i) => (
                    <Cell
                      key={i}
                      fill={
                        d.winRate >= 50
                          ? "var(--up, #10b981)"
                          : "var(--down, #f43f5e)"
                      }
                    />
                  ))}
                </Bar>
                <Line
                  yAxisId="net"
                  type="monotone"
                  dataKey="net"
                  stroke="var(--gold, #f5c451)"
                  strokeWidth={2}
                  dot={{ r: 3, fill: "var(--gold, #f5c451)", strokeWidth: 0 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        ) : null}

        {chartData.length > 0 ? (
          <div className="flex items-center justify-center gap-5 text-[10px] text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span className="size-2 rounded-sm bg-emerald-400" /> Win rate %
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-3 rounded bg-amber-400" /> Net P/L $
            </span>
          </div>
        ) : null}

        <div className="flex flex-col gap-1.5">
          {byVolatility.length ? (
            byVolatility.map((d) => (
              <div
                key={d.name}
                className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/60 px-3 py-1.5"
              >
                <p className="font-mono text-[11px] font-bold tabular-nums text-muted-foreground">
                  {d.name}
                </p>
                <p className="text-[10px] text-muted-foreground">{d.trades} trades</p>
                <p
                  className={`font-mono text-[11px] font-bold tabular-nums ${
                    d.winRate >= 50 ? "text-emerald-400" : "text-rose-400"
                  }`}
                >
                  {d.winRate.toFixed(0)}%
                </p>
              </div>
            ))
          ) : (
            <p className="py-6 text-center text-sm text-muted-foreground">
              No settled trades yet.
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/** Per-broker win rate + net P&L breakdown for the 7 supported brokers. */
export function BrokerBreakdownCard({
  byBroker,
}: {
  byBroker: { id: string; label: string; winRate: number; trades: number; net: number }[];
}) {
  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Coins className="size-4 text-amber-400" /> Win rate by broker
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2" data-testid="broker-breakdown">
        {byBroker.length ? (
          byBroker.map((b) => (
            <div
              key={b.id}
              className="rounded-lg border border-border/60 bg-card/60 p-3"
            >
              <div className="flex items-center justify-between text-xs">
                <p className="truncate font-bold">{b.label}</p>
                <p
                  className={`font-mono font-bold tabular-nums ${
                    b.winRate >= 50 ? "text-emerald-400" : "text-rose-400"
                  }`}
                >
                  {b.winRate.toFixed(0)}%
                </p>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-border/40">
                <div
                  className={`h-full rounded-full transition-all ${
                    b.winRate >= 50 ? "bg-emerald-500" : "bg-rose-500"
                  }`}
                  style={{ width: `${Math.min(100, b.winRate)}%` }}
                />
              </div>
              <p className="mt-1 text-[10px] text-muted-foreground">
                {b.trades} trades ·{" "}
                <span
                  className={`font-mono font-bold tabular-nums ${
                    b.net >= 0 ? "text-emerald-400" : "text-rose-400"
                  }`}
                >
                  {formatUsd(b.net, { sign: true })}
                </span>{" "}
                net
              </p>
            </div>
          ))
        ) : (
          <p className="py-6 text-center text-sm text-muted-foreground">
            No settled trades yet.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/** Average entry dissent per day over the last 7 days. */
export function DissentTrendCard({
  dissentByDay,
}: {
  dissentByDay: { name: string; dissent: number }[];
}) {
  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Users className="size-4 text-amber-400" /> 7-day dissent trend
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="h-56" data-testid="dissent-trend-chart">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={dissentByDay} margin={{ top: 6, right: 8, bottom: 0, left: -22 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="currentColor" strokeOpacity={0.06} />
              <XAxis dataKey="name" stroke="currentColor" strokeOpacity={0.3} fontSize={10} tickLine={false} />
              <YAxis
                domain={[0, 100]}
                stroke="currentColor"
                strokeOpacity={0.3}
                fontSize={10}
                tickLine={false}
              />
              <Tooltip
                contentStyle={tooltipStyle}
                formatter={(v) => [`${Number(v).toFixed(0)}%`, "Avg dissent"]}
              />
              <Bar dataKey="dissent" radius={[6, 6, 0, 0]}>
                {dissentByDay.map((d, i) => (
                  <Cell
                    key={i}
                    fill={
                      d.dissent > 40
                        ? "var(--down, #f43f5e)"
                        : d.dissent >= 20
                          ? "var(--gold, #f5c451)"
                          : "var(--up, #10b981)"
                    }
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        <p className="mt-2 text-[10px] leading-4 text-muted-foreground">
          Rose days are heavily split boards (avg dissent &gt; 40%) — the guard
          holds more there. Green days are near-unanimous reads.
        </p>
      </CardContent>
    </Card>
  );
}

/** Last 7 days net P&L, green/red per day. */
export function SevenDayPnlCard({ byDay }: { byDay: { name: string; net: number }[] }) {
  return (
    <Card className="border-border/70 shadow-none xl:col-span-2">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <TrendingDown className="size-4 text-amber-400" /> 7-day P&L
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={byDay} margin={{ top: 6, right: 8, bottom: 0, left: -8 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="currentColor" strokeOpacity={0.06} />
              <XAxis dataKey="name" stroke="currentColor" strokeOpacity={0.3} fontSize={10} tickLine={false} />
              <YAxis
                stroke="currentColor"
                strokeOpacity={0.3}
                fontSize={10}
                tickLine={false}
                tickFormatter={(v: number) => formatUsd(v)}
              />
              <Tooltip
                contentStyle={tooltipStyle}
                formatter={(v) => [
                  formatUsd(Number(v), { sign: true }),
                  "Net P/L",
                ]}
              />
              <Bar dataKey="net" radius={[6, 6, 0, 0]}>
                {byDay.map((d, i) => (
                  <Cell
                    key={i}
                    fill={
                      d.net >= 0
                        ? "var(--up, #10b981)"
                        : "var(--down, #f43f5e)"
                    }
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </CardContent>
    </Card>
  );
}

/** 30-day estimated loss avoided by the payout guard. */
export function SavingsTrendCard({
  savingsByDay,
  hasHolds,
}: {
  savingsByDay: { name: string; holds: number; saved: number }[];
  hasHolds: boolean;
}) {
  return (
    <Card className="mb-4 border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <CircleDollarSign className="size-4 text-amber-400" /> 30-day guard savings trend
        </CardTitle>
      </CardHeader>
      <CardContent>
        {hasHolds ? (
          <div className="h-52">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={savingsByDay} margin={{ top: 6, right: 12, bottom: 0, left: -4 }}>
                <defs>
                  <linearGradient id="saveGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--up, #10b981)" stopOpacity={0.35} />
                    <stop offset="100%" stopColor="var(--up, #10b981)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="currentColor" strokeOpacity={0.06} />
                <XAxis
                  dataKey="name"
                  stroke="currentColor"
                  strokeOpacity={0.3}
                  fontSize={10}
                  tickLine={false}
                  interval={4}
                />
                <YAxis
                  stroke="currentColor"
                  strokeOpacity={0.3}
                  fontSize={10}
                  tickLine={false}
                  tickFormatter={(v: number) => formatUsd(v)}
                />
                <Tooltip
                  contentStyle={tooltipStyle}
                  formatter={(v, _n, props) => {
                    const p = props?.payload as
                      | { holds?: number }
                      | undefined;
                    return [
                      `${formatUsd(Number(v), { sign: true })} · ${p?.holds ?? 0} holds`,
                      "Est. loss avoided",
                    ];
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="saved"
                  stroke="var(--up, #10b981)"
                  strokeWidth={2}
                  fill="url(#saveGrad)"
                  dot={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="flex h-52 items-center justify-center text-sm text-muted-foreground">
            No guard holds in this scope yet.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/** Per-agent accuracy on traded signals. */
export function AgentAccuracyCard({
  agentAccuracy,
}: {
  agentAccuracy: { name: string; accuracy: number; calls: number }[];
}) {
  return (
    <Card className="border-border/70 shadow-none xl:col-span-2">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Bot className="size-4 text-amber-400" /> Agent accuracy on traded signals
        </CardTitle>
      </CardHeader>
      <CardContent>
        {agentAccuracy.length ? (
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={agentAccuracy} layout="vertical" margin={{ top: 4, right: 40, bottom: 0, left: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="currentColor" strokeOpacity={0.06} horizontal={false} />
                <XAxis type="number" domain={[0, 100]} stroke="currentColor" strokeOpacity={0.3} fontSize={10} tickLine={false} />
                <YAxis
                  type="category"
                  dataKey="name"
                  stroke="currentColor"
                  strokeOpacity={0.5}
                  fontSize={10}
                  width={64}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={tooltipStyle}
                  formatter={(v: number, _n, props) => {
                    const p = props?.payload as { calls?: number } | undefined;
                    return [`${Number(v).toFixed(0)}% · ${p?.calls ?? 0} calls`, "Accuracy"];
                  }}
                />
                <Bar dataKey="accuracy" radius={[0, 6, 6, 0]} barSize={14}>
                  {agentAccuracy.map((d, i) => (
                    <Cell key={i} fill={d.accuracy >= 70 ? "var(--up, #10b981)" : "var(--gold, #f5c451)"} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <p className="flex h-56 items-center justify-center text-sm text-muted-foreground">
            No traded signals with agent votes in this scope yet.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/** Average consensus on wins vs losses. */
export function ConsensusOutcomeCard({
  stats,
}: {
  stats: { avgConfWin: number; avgConfLoss: number };
}) {
  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <BrainCircuit className="size-4 text-amber-400" /> Consensus vs outcome
        </CardTitle>
      </CardHeader>
      <CardContent className="flex h-56 flex-col justify-center gap-3">
        <div className="rounded-xl border border-emerald-400/30 bg-emerald-400/10 p-4 text-center">
          <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
            Avg consensus on wins
          </p>
          <p className="mt-1 text-3xl font-extrabold tabular-nums text-emerald-300">
            {stats.avgConfWin.toFixed(0)}%
          </p>
        </div>
        <div className="rounded-xl border border-rose-400/30 bg-rose-400/10 p-4 text-center">
          <p className="text-[10px] font-bold uppercase tracking-wider text-rose-400">
            Avg consensus on losses
          </p>
          <p className="mt-1 text-3xl font-extrabold tabular-nums text-rose-300">
            {stats.avgConfLoss.toFixed(0)}%
          </p>
        </div>
        <p className="text-center text-[11px] leading-5 text-muted-foreground">
          The terminal only enters at {">"}= 90% consensus — this panel
          verifies whether high consensus actually paid off in your
          history.
        </p>
      </CardContent>
    </Card>
  );
}
