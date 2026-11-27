import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { api } from "@/convex/_generated/api";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { useAction, useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import {
  BellRing,
  CheckCircle2,
  Clock3,
  Loader2,
  Mail,
  Send,
  XCircle,
} from "lucide-react";

type AlertKind =
  | "trade-outcome"
  | "session-update"
  | "market-score"
  | "standby-hold";

type AlertRow = {
  id: string;
  kind: AlertKind;
  subject: string;
  at: number;
  emailStatus: "pending" | "sent" | "failed" | "skipped";
  telegramStatus: "pending" | "sent" | "failed" | "skipped";
  emailDeliveredAt?: number;
  telegramDeliveredAt?: number;
};

const KIND_LABEL: Record<AlertKind, string> = {
  "trade-outcome": "TRADE OUTCOME",
  "session-update": "SESSION UPDATE",
  "market-score": "MARKET SCORE",
  "standby-hold": "STANDBY HOLD",
};

const KIND_COLOR: Record<AlertKind, string> = {
  "trade-outcome": "border-emerald-400/40 bg-emerald-400/10 text-emerald-300",
  "session-update": "border-sky-400/40 bg-sky-400/10 text-sky-300",
  "market-score": "border-amber-400/40 bg-amber-400/10 text-amber-300",
  "standby-hold": "border-violet-400/40 bg-violet-400/10 text-violet-300",
};

const KIND_DESC: Record<AlertKind, string> = {
  "trade-outcome": "Per settlement — win/loss report with session stats",
  "session-update": "On session change / at most every 6h",
  "market-score": "Every 30 min — 9-dimension market score",
  "standby-hold": "When a real guard (payout/dissent/spike) holds a trade",
};

type AlertPrefs = {
  tradeOutcome: boolean;
  sessionUpdate: boolean;
  marketScore: boolean;
  standbyHold: boolean;
};

const DEFAULT_PREFS: AlertPrefs = {
  tradeOutcome: true,
  sessionUpdate: true,
  marketScore: true,
  standbyHold: true,
};

const PREFS_FIELDS: { key: keyof AlertPrefs; kind: AlertKind; label: string }[] =
  [
    { key: "tradeOutcome", kind: "trade-outcome", label: "Trade outcome reports" },
    { key: "sessionUpdate", kind: "session-update", label: "Market session updates" },
    { key: "marketScore", kind: "market-score", label: "Market scores" },
    { key: "standbyHold", kind: "standby-hold", label: "Standby hold alerts" },
  ];

function StatusPill({
  status,
  icon,
}: {
  status: AlertRow["emailStatus"] | AlertRow["telegramStatus"];
  icon: "mail" | "send";
}) {
  const Icon = icon === "mail" ? Mail : Send;
  if (status === "sent") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-400/10 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-emerald-300">
        <CheckCircle2 className="size-3" /> {icon === "mail" ? "Email" : "TG"} ✓
      </span>
    );
  }
  if (status === "pending") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/40 bg-amber-400/10 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-amber-300">
        <Clock3 className="size-3" /> {icon === "mail" ? "Email" : "TG"} queued
      </span>
    );
  }
  if (status === "failed") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-rose-400/40 bg-rose-400/10 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-rose-300">
        <XCircle className="size-3" /> {icon === "mail" ? "Email" : "TG"} failed
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-muted-foreground">
      {icon === "mail" ? "Email" : "TG"} off
    </span>
  );
}

const fmtAgo = (ts: number) => {
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
};

/**
 * BINARY AI alert dispatch — real rows the backend queued for the operator's
 * email + Telegram channel, the operator's per-report preferences, and a
 * "send now" that runs the same real pipeline the cron uses. Nothing here is
 * simulated: delivery status records what actually happened per channel.
 */
export function AlertDispatchCard({ t, className }: { t?: TradingTerminal; className?: string }) {
  const rows = useQuery(api.alerts.recent) ?? [];
  const prefs = useQuery(api.alerts.alertPrefs);
  // The REAL configured channels — read server-side from the env keys, so
  // this strip always matches what the next dispatch will actually do.
  const channel = useQuery(api.alerts.channelStatus);
  const updatePrefs = useMutation(api.alerts.updateAlertPrefs);
  const sendNow = useAction(api.alertSendNow.sendNow);
  const [draft, setDraft] = useState<AlertPrefs | null>(null);
  const [sending, setSending] = useState(false);
  const [saving, setSaving] = useState(false);

  const current = draft ?? prefs;
  const dirty =
    !!draft && !!prefs && JSON.stringify(draft) !== JSON.stringify(prefs);

  const toggle = (key: keyof AlertPrefs, value: boolean) => {
    setDraft((d) => ({ ...(d ?? prefs ?? DEFAULT_PREFS), [key]: value }));
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      await updatePrefs(draft);
      setDraft(null);
      toast.success("Alert preferences saved — dispatch respects them from now.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to save preferences.");
    } finally {
      setSaving(false);
    }
  };

  const handleSendNow = async () => {
    setSending(true);
    try {
      const res = await sendNow();
      toast(
        res.dispatched > 0
          ? `Sent now — ${res.dispatched} pending alert${res.dispatched === 1 ? "" : "s"} dispatched to email + Telegram.`
          : "Nothing pending — periodic reports only queue when their real cadence is due.",
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Send now failed.");
    } finally {
      setSending(false);
    }
  };

  return (
    <Card className={`border-border/70 shadow-none ${className ?? ""}`}>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <BellRing className="size-4 text-amber-400" /> BINARY AI Alerts
            {t && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-amber-300">
                {t.pair ?? "Gold OTC"}
              </span>
            )}
          </CardTitle>
          <div className="flex items-center gap-1.5">
            <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-muted-foreground">
              {rows.length} dispatched
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleSendNow}
              disabled={sending}
              className="h-6 px-2 text-[9px] font-extrabold uppercase tracking-wider"
            >
              {sending ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <Send className="size-3" />
              )}
              Send now
            </Button>
          </div>
        </div>
        <p className="text-[10px] leading-4 text-muted-foreground">
          Trade outcome reports, market session updates, market scores and
          standby-hold alerts go to the operator&apos;s stored email (Resend →
          Brevo → the secure OTP default) and the optional Telegram channel —
          each row below records the real delivery outcome. Toggling a report
          off marks its rows as skipped (never dropped); Send now runs the same
          real pipeline the cron uses.
        </p>
        {/* Live channel status — real env config, read server-side */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-wider ${
              channel?.mailChannel === "otp-default"
                ? "border-border bg-card text-muted-foreground"
                : "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
            }`}
            title="The mail provider the next dispatch will use"
          >
            <Mail className="size-3" />
            Mail:{" "}
            {channel?.mailChannel === "resend"
              ? "Resend"
              : channel?.mailChannel === "brevo"
                ? "Brevo"
                : "Default (OTP)"}
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9px] font-extrabold uppercase tracking-wider ${
              channel?.telegramConfigured
                ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
                : "border-border bg-card text-muted-foreground"
            }`}
            title="Telegram posts when TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID are set in the Keys tab"
          >
            <Send className="size-3" />
            Telegram: {channel?.telegramConfigured ? "Live" : "not configured"}
          </span>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {/* Operator preferences — the real gate the dispatch pipeline honors */}
        <div className="grid grid-cols-1 gap-1.5 rounded-lg border border-border/50 bg-card/60 p-2.5 sm:grid-cols-2">
          {PREFS_FIELDS.map((f) => (
            <label
              key={f.key}
              className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-1.5 py-1"
            >
              <span className="min-w-0">
                <span className="block truncate text-[11px] font-semibold">
                  {f.label}
                </span>
                <span className="block truncate text-[9px] text-muted-foreground/70">
                  {KIND_DESC[f.kind]}
                </span>
              </span>
              <Switch
                checked={current?.[f.key] ?? true}
                onCheckedChange={(v) => toggle(f.key, v)}
                aria-label={f.label}
              />
            </label>
          ))}
          <div className="flex items-center justify-end gap-1.5 sm:col-span-2">
            {dirty && (
              <Button
                type="button"
                size="sm"
                onClick={save}
                disabled={saving}
                className="h-6 px-2 text-[9px] font-extrabold uppercase tracking-wider"
              >
                {saving ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <CheckCircle2 className="size-3" />
                )}
                Save prefs
              </Button>
            )}
          </div>
        </div>

        {rows.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border/70 bg-muted/20 px-4 py-6 text-center">
            <BellRing className="mx-auto mb-1.5 size-5 text-muted-foreground/60" />
            <p className="text-xs font-medium text-muted-foreground">
              No alerts dispatched yet
            </p>
            <p className="mx-auto mt-0.5 max-w-sm text-[10px] leading-4 text-muted-foreground/70">
              The first settled trade queues a trade outcome report; session
              updates and market scores queue on their real cadence (session
              change / 6h and every 30 min); a guard hold queues a standby
              alert.{" "}
              {channel?.telegramConfigured
                ? "Telegram is live — every dispatch posts to the configured channel."
                : "Telegram needs TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID in the Keys tab."}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {rows.map((r) => (
              <div
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/50 bg-card/60 px-2.5 py-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[8px] font-extrabold tracking-wider ${KIND_COLOR[r.kind]}`}
                  >
                    {KIND_LABEL[r.kind]}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-[11px] font-semibold">
                      {r.subject}
                    </p>
                    <p className="text-[9px] text-muted-foreground/70">
                      {fmtAgo(r.at)}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <StatusPill status={r.emailStatus} icon="mail" />
                  <StatusPill status={r.telegramStatus} icon="send" />
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
