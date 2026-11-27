import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Slider } from "@/components/ui/slider";
import {
  BROKERS,
  CONFIDENCE_GUIDE,
  DEFAULT_SETTINGS,
  TIMEFRAMES,
  confidenceContextKey,
  resolveConfidenceGate,
} from "@/convex/lib/constants";
import { api } from "@/convex/_generated/api";
import { useMutation } from "convex/react";
import { Target } from "lucide-react";
import { useCallback } from "react";
import { toast } from "sonner";

interface GuideMemoryProps {
  /** Current settings doc — the guide memory lives here. */
  settingsDoc: {
    confidenceGate?: number;
    confidenceByBroker?: Record<string, number>;
    confidenceByTimeframe?: Record<string, number>;
  } | null;
}

/**
 * Confidence consensus guide memory — a broker × timeframe matrix of the
 * remembered gates. Every cell is a draggable slider (70–90, snapped to the
 * guide levels) for that context; the per-context memory wins, then the broker
 * default, then the global default. Dragging a cell persists the new gate so
 * the terminal picks it up on the next broker/timeframe switch.
 */
export function GuideMemory({ settingsDoc }: GuideMemoryProps) {
  const upsert = useMutation(api.trading.settings.upsert);
  const byBroker = settingsDoc?.confidenceByBroker;
  const byTimeframe = settingsDoc?.confidenceByTimeframe;
  const fallback =
    settingsDoc?.confidenceGate ?? DEFAULT_SETTINGS.confidenceGate;

  const persistGate = useCallback(
    (broker: string, timeframe: string, value: number) => {
      // Snap to the guide while dragging — 70/75/80/85/90 only.
      const snapped = CONFIDENCE_GUIDE.reduce((best, g) =>
        Math.abs(g - value) < Math.abs(best - value) ? g : best,
      );
      const key = confidenceContextKey(broker, timeframe);
      void upsert({
        confidenceByTimeframe: { ...(byTimeframe ?? {}), [key]: snapped },
      })
        .then(() =>
          toast(
            `Guide for ${broker.toUpperCase()} · ${
              TIMEFRAMES.find((t) => t.id === timeframe)?.label ?? timeframe
            } set to ≥${snapped}%.`,
          ),
        )
        .catch(() => {});
    },
    [byTimeframe, upsert],
  );

  return (
    <Card className="border-border/70 shadow-none">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <Target className="size-4 text-amber-400" /> Confidence guide memory
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-[10px] leading-4 text-muted-foreground/70">
          Each broker × timeframe context remembers its own consensus gate.
          Drag any cell to set its gate (snapped to 70/75/80/85/90) — amber
          cells hold an explicit memory, muted cells inherit the broker default
          (≥{fallback}%). The terminal restores each context's gate on switch.
        </p>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className="pb-1.5 pr-2 text-left text-[9px] font-extrabold uppercase tracking-wider text-muted-foreground">
                  Broker
                </th>
                {TIMEFRAMES.map((tf) => (
                  <th
                    key={tf.id}
                    className="pb-1.5 text-[9px] font-extrabold uppercase tracking-wider text-muted-foreground"
                  >
                    {tf.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {BROKERS.map((b) => (
                <tr key={b.id}>
                  <td className="py-1 pr-2 text-left text-[10px] font-bold text-foreground/90">
                    {b.label}
                  </td>
                  {TIMEFRAMES.map((tf) => {
                    const gate = resolveConfidenceGate(
                      b.id,
                      tf.id,
                      byBroker,
                      byTimeframe,
                      fallback,
                    );
                    const explicit =
                      byTimeframe?.[confidenceContextKey(b.id, tf.id)] !==
                      undefined;
                    return (
                      <td key={tf.id} className="p-1">
                        <div
                          data-testid={`guide-cell-${b.id}-${tf.id}`}
                          className={`flex flex-col items-center gap-1 rounded-md border px-1 py-1.5 ${
                            explicit
                              ? "border-amber-400/50 bg-amber-400/10"
                              : "border-border/60 bg-card"
                          }`}
                        >
                          <span
                            className={`text-[9px] font-bold tabular-nums ${
                              explicit
                                ? "text-amber-300"
                                : "text-muted-foreground/80"
                            }`}
                          >
                            ≥{gate}%
                          </span>
                          <Slider
                            value={[gate]}
                            min={70}
                            max={90}
                            step={5}
                            aria-label={`${b.label} ${tf.label} guide gate`}
                            onValueCommit={([v]) =>
                              persistGate(b.id, tf.id, v)
                            }
                            className="h-3 w-full"
                          />
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex items-center gap-3 text-[9px] text-muted-foreground/60">
          <Badge className="border-amber-400/40 bg-amber-400/10 text-[8px] font-bold text-amber-300">
            Explicit memory
          </Badge>
          <span>muted cells inherit the broker default</span>
        </div>
      </CardContent>
    </Card>
  );
}
