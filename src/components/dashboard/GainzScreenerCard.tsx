import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useGainzScreener } from "@/hooks/use-gainzalgo-screener";
import { useGainzPlugins } from "@/hooks/use-gainzalgo-plugins";
import { formatGainzPrice as fmt } from "@/lib/gainzalgo";
import {
  DEFAULT_GAINZ_SCREENER_TIMEFRAMES,
  GAINZ_SCREENER_MARKETS,
  GAINZ_SCREENER_TIMEFRAMES,
  GAINZ_SCREENER_WINDOWS,
  type GainzScreenerRow,
  type GainzScreenerTimeframeId,
  type GainzScreenerWindowId,
} from "@/lib/gainzalgo-screener";

import {
  AlertTriangle,
  Loader2,
  RefreshCw,
  Search,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

const SORT_OPTIONS = [
  { id: "newest", label: "Newest" },
  { id: "move", label: "Biggest move" },
  { id: "symbol", label: "A–Z" },
] as const;

type SortId = (typeof SORT_OPTIONS)[number]["id"];

export interface GainzScreenerCardProps {
  defaultPair?: string;
  onSelectSignal?: (row: GainzScreenerRow) => void;
}

export function GainzScreenerCard({
  onSelectSignal,
}: GainzScreenerCardProps) {
  const [windowId, setWindowId] = useState<GainzScreenerWindowId>("24h");
  const { plugins } = useGainzPlugins();
  const [tiers, setTiers] = useState<string[]>([]);
  // Default to every installed plugin once plugins load.
  const syncedRef = useRef(false);
  useEffect(() => {
    if (!syncedRef.current && plugins.length > 0 && tiers.length === 0) {
      syncedRef.current = true;
      setTiers(plugins.map((p) => p.id));
    }
  }, [plugins, tiers.length]);
  const [timeframes, setTimeframes] = useState<GainzScreenerTimeframeId[]>(() =>
    [...DEFAULT_GAINZ_SCREENER_TIMEFRAMES],
  );
  const [direction, setDirection] = useState<"both" | "buy" | "sell">("both");
  const [market, setMarket] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortId>("newest");

  const params = useMemo(
    () => ({
      window: windowId,
      tiers,
      timeframes,
      direction,
      assetClasses: market === "all" ? [] : [market],
      query,
      sort,
    }),
    [windowId, tiers, timeframes, direction, market, query, sort],
  );

  const screener = useGainzScreener(params);

  const toggleTier = (id: string) => {
    setTiers((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id],
    );
  };
  const toggleTf = (id: GainzScreenerTimeframeId) => {
    setTimeframes((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id],
    );
  };

  return (
    <Card
      data-testid="gainzalgo-screener-card"
      className="overflow-hidden border-border/70 shadow-none"
    >
      <CardHeader className="flex flex-col gap-3 border-b border-border/60 pb-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-sky-500/10 text-sky-400">
            <Search className="size-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-base">Signal Screener</CardTitle>
              <Badge
                variant="secondary"
                className="border-transparent bg-muted text-[10px] font-bold"
              >
                GainzAlgo
              </Badge>
              <Badge
                data-testid="gainz-screener-status"
                className={`text-[10px] font-bold ${
                  screener.status === "loading"
                    ? "border-sky-400/30 bg-sky-400/10 text-sky-300"
                    : screener.status === "error"
                      ? "border-rose-400/30 bg-rose-400/10 text-rose-300"
                      : "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                }`}
              >
                {screener.status === "loading" && (
                  <Loader2 className="size-3 animate-spin" />
                )}
                {screener.status === "loading"
                  ? "SCANNING"
                  : screener.status === "error"
                    ? "ERROR"
                    : `${screener.rows.length} SIGNALS`}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Fresh BUY/SELL signals on closed bars across the GainzAlgo
              market feed, filtered by every screener parameter.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {screener.progress.total > 0 && screener.status === "loading" && (
            <span className="text-[10px] tabular-nums text-muted-foreground">
              {screener.progress.done}/{screener.progress.total}
            </span>
          )}
          <button
            type="button"
            onClick={screener.refresh}
            aria-label="Rescan signals"
            title="Rescan"
            className="inline-flex size-8 items-center justify-center rounded-md border border-border bg-card text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <RefreshCw
              className={`size-3.5 ${screener.status === "loading" ? "animate-spin" : ""}`}
            />
          </button>
        </div>
      </CardHeader>

      <CardContent className="space-y-3 p-3 sm:p-4">
        {/* Parameter row 1: freshness + direction + market + sort + search */}
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <div
              data-testid="gainz-screener-freshness"
              role="group"
              aria-label="Freshness"
              className="flex items-center gap-0.5 rounded-lg border border-border bg-card p-1"
            >
              {GAINZ_SCREENER_WINDOWS.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  data-testid={`gainz-screener-window-${w.id}`}
                  aria-pressed={windowId === w.id}
                  onClick={() => setWindowId(w.id as GainzScreenerWindowId)}
                  className={`rounded-md px-2 py-1 text-[10px] font-bold tracking-wide transition-colors ${
                    windowId === w.id
                      ? "bg-sky-500/15 text-sky-300"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground"
                  }`}
                >
                  {w.label}
                </button>
              ))}
            </div>

            <div
              data-testid="gainz-screener-direction"
              role="group"
              aria-label="Direction"
              className="flex items-center gap-0.5 rounded-lg border border-border bg-card p-1"
            >
              {(["both", "buy", "sell"] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  data-testid={`gainz-screener-direction-${d}`}
                  aria-pressed={direction === d}
                  onClick={() => setDirection(d)}
                  className={`rounded-md px-2 py-1 text-[10px] font-bold tracking-wide transition-colors ${
                    direction === d
                      ? "bg-sky-500/15 text-sky-300"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground"
                  }`}
                >
                  {d === "both" ? "Both" : d === "buy" ? "Buy" : "Sell"}
                </button>
              ))}
            </div>

            <label className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              <span className="hidden sm:inline">Market</span>
              <select
                data-testid="gainz-screener-market"
                aria-label="Market"
                value={market}
                onChange={(e) => setMarket(e.target.value)}
                className="h-8 rounded-md border border-border bg-card px-2 text-xs font-semibold tracking-normal text-foreground outline-none transition-colors focus:border-sky-400/60"
              >
                {GAINZ_SCREENER_MARKETS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              <span className="hidden sm:inline">Sort</span>
              <select
                data-testid="gainz-screener-sort"
                aria-label="Sort"
                value={sort}
                onChange={(e) => setSort(e.target.value as SortId)}
                className="h-8 rounded-md border border-border bg-card px-2 text-xs font-semibold tracking-normal text-foreground outline-none transition-colors focus:border-sky-400/60"
              >
                {SORT_OPTIONS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="relative min-w-0 lg:w-64">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              data-testid="gainz-screener-search"
              aria-label="Search symbol"
              placeholder="Type a symbol or company"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-8 pl-7 text-xs"
            />
          </div>
        </div>

        {/* Tiers */}
        <div>
          <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Tiers
          </p>
          <div
            data-testid="gainz-screener-tiers"
            className="flex flex-wrap gap-1.5"
          >
            {plugins.length === 0 ? (
              <span className="text-[10px] text-muted-foreground">
                No external indicator plugins installed. Upload a ZIP in the
                chart above to add tiers.
              </span>
            ) : (
              plugins.map((p) => {
                const active = tiers.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    data-testid={`gainz-screener-tier-${p.id}`}
                    aria-pressed={active}
                    onClick={() => toggleTier(p.id)}
                    className={`rounded-md border px-2 py-1 text-[10px] font-bold tracking-wide transition-colors ${
                      active
                        ? "border-sky-400/40 bg-sky-400/10 text-sky-300"
                        : "border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground"
                    }`}
                  >
                    {p.name}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Timeframes */}
        <div>
          <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Timeframes
          </p>
          <div
            data-testid="gainz-screener-timeframes"
            className="flex flex-wrap gap-1"
          >
            {GAINZ_SCREENER_TIMEFRAMES.map((tf) => {
              const active = timeframes.includes(tf.id as GainzScreenerTimeframeId);
              return (
                <button
                  key={tf.id}
                  type="button"
                  data-testid={`gainz-screener-tf-${tf.id}`}
                  aria-pressed={active}
                  onClick={() => toggleTf(tf.id as GainzScreenerTimeframeId)}
                  className={`rounded-md px-2 py-1 text-[10px] font-bold tracking-wide transition-colors ${
                    active
                      ? "bg-sky-500/15 text-sky-300"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground"
                  }`}
                >
                  {tf.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Results */}
        {screener.status === "error" && (
          <div className="flex items-center gap-2 rounded-lg border border-rose-400/30 bg-rose-400/10 px-3 py-2 text-[11px] text-rose-200">
            <AlertTriangle className="size-3.5 shrink-0" />
            {screener.error ?? "The GainzAlgo feed is unavailable."}
          </div>
        )}

        <div className="overflow-x-auto rounded-xl border border-border/60">
          <table
            data-testid="gainz-screener-table"
            className="w-full min-w-[640px] text-xs"
          >
            <thead className="bg-card/60 text-[10px] uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="px-3 py-2 text-left">Symbol</th>
                <th className="px-3 py-2 text-left">TF</th>
                <th className="px-3 py-2 text-left">Tier</th>
                <th className="px-3 py-2 text-left">Dir</th>
                <th className="px-3 py-2 text-right">Price</th>
                <th className="px-3 py-2 text-right">Move</th>
                <th className="px-3 py-2 text-left">Signal time</th>
                <th className="px-3 py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {screener.rows.length === 0 && screener.status !== "loading" && (
                <tr>
                  <td
                    colSpan={8}
                    className="px-3 py-6 text-center text-muted-foreground"
                  >
                    No signals match the current filters.
                  </td>
                </tr>
              )}
              {screener.status === "loading" && screener.rows.length === 0 && (
                <tr>
                  <td
                    colSpan={8}
                    className="px-3 py-6 text-center text-muted-foreground"
                  >
                    <Loader2 className="mx-auto mb-2 size-4 animate-spin text-sky-400" />
                    Scanning live GainzAlgo candles…
                  </td>
                </tr>
              )}
              {screener.rows.map((row) => (
                <tr
                  key={row.id}
                  data-testid="gainz-screener-row"
                  className="border-t border-border/40 transition-colors hover:bg-accent/40"
                >
                  <td className="px-3 py-2">
                    <div className="font-semibold text-foreground">
                      {row.symbol}
                    </div>
                    <div className="text-[10px] text-muted-foreground">
                      {row.label}
                    </div>
                  </td>
                  <td className="px-3 py-2 font-mono">{row.timeframeLabel}</td>
                  <td className="px-3 py-2 text-[10px]">{row.tierName}</td>
                  <td className="px-3 py-2">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                        row.direction === "buy"
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-rose-500/15 text-rose-300"
                      }`}
                    >
                      {row.direction === "buy" ? "BUY" : "SELL"}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right font-mono">
                    {fmt(row.price, row.decimals)}
                  </td>
                  <td
                    className={`px-3 py-2 text-right font-mono ${
                      row.movePct >= 0 ? "text-emerald-300" : "text-rose-300"
                    }`}
                  >
                    {row.movePct >= 0 ? "+" : ""}
                    {row.movePct.toFixed(2)}%
                  </td>
                  <td className="px-3 py-2 text-[10px] text-muted-foreground">
                    {new Date(row.time * 1000).toLocaleString("en-US", {
                      month: "short",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                      hour12: false,
                    })}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {onSelectSignal && (
                      <button
                        type="button"
                        onClick={() => onSelectSignal(row)}
                        className="rounded-md border border-border bg-card px-2 py-1 text-[10px] font-semibold text-foreground transition-colors hover:bg-accent"
                      >
                        Open chart
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <p className="text-[10px] text-muted-foreground/70">
          Signals are computed on the device from real GainzAlgo candles with
          the selected preset rules. They are not trade advice.
        </p>
      </CardContent>
    </Card>
  );
}