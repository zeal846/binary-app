import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { api } from "@/convex/_generated/api";
import { formatCountdown } from "@/lib/trading-utils";
import { useQuery } from "convex/react";
import {
  Apple,
  Ban,
  CheckCircle2,
  Clock3,
  Download,
  KeyRound,
  Loader2,
  Lock,
  Monitor,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { useEffect, useState } from "react";

const OS_META: Record<string, { label: string; icon: React.ReactNode }> = {
  linux: { label: "Linux", icon: <Terminal className="size-3.5" /> },
  macos: { label: "macOS", icon: <Apple className="size-3.5" /> },
  windows: { label: "Windows", icon: <Monitor className="size-3.5" /> },
};

const fmtTs = (ts: number) =>
  new Date(ts).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

/**
 * SUBSCRIBER SELF-SERVICE — \"My access\". Every subscriber sees ONLY their
 * own data (backend-scoped to the signed-in email): passcode status
 * (active / blocked / expired / used), the live 72-hour expiry countdown, and
 * the real per-OS desktop license status (every download row bound to their
 * email: issued / activated / blocked / expired). Nothing is simulated — all
 * rows come straight from the backend.
 */
export function MyAccessPanel({ className = "" }: { className?: string }) {
  // Wall clock for the plan countdown — advanced by a timer, so no clock is
  // ever read while rendering.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const access = useQuery(api.subscriptions.myAccess);
  const [nowTick, setNowTick] = useState(() => Date.now());

  // Live countdown — tick every second while the panel is mounted.
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  if (access === undefined) {
    return (
      <Card className="border-border/70 shadow-none">
        <CardContent className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Loading your access…
        </CardContent>
      </Card>
    );
  }

  if (!access.signedIn) {
    return null;
  }

  const sub = access.subscriber;
  const downloads = access.downloads ?? [];

  // Live feed daily trade data — only meaningful for subscribers.
  const liveLimit = sub && 'liveTradeLimitPerDay' in sub ? (sub as Record<string, unknown>).liveTradeLimitPerDay as number ?? 10 : 10;
  const liveUsed = sub && 'liveTradesUsedToday' in sub ? (sub as Record<string, unknown>).liveTradesUsedToday as number ?? 0 : 0;
  const brokerLimit = sub && 'brokerConnectionLimit' in sub ? (sub as Record<string, unknown>).brokerConnectionLimit as number ?? 1 : 1;

  const status =
    sub === null
      ? "none"
      : sub.status === "blocked"
        ? "blocked"
        : sub.expired
          ? "expired"
          : sub.used
            ? "active"
            : "issued";

  const statusMeta: Record<
    string,
    { label: string; cls: string; icon: React.ReactNode }
  > = {
    active: {
      label: "Active",
      cls: "border-emerald-500/30 bg-emerald-500/10 text-emerald-400",
      icon: <CheckCircle2 className="size-3" />,
    },
    issued: {
      label: "Issued — not yet used",
      cls: "border-sky-500/30 bg-sky-500/10 text-sky-400",
      icon: <Clock3 className="size-3" />,
    },
    expired: {
      label: "Expired — ask the operator for a new code",
      cls: "border-amber-500/30 bg-amber-500/10 text-amber-400",
      icon: <Clock3 className="size-3" />,
    },
    blocked: {
      label: "Blocked",
      cls: "border-rose-500/30 bg-rose-500/10 text-rose-400",
      icon: <Ban className="size-3" />,
    },
    none: {
      label: "No passcode yet",
      cls: "border-border bg-muted/40 text-muted-foreground",
      icon: <KeyRound className="size-3" />,
    },
  };

  const meta = statusMeta[status];
  const expiresIn =
    sub?.expiresAt != null ? Math.max(0, sub.expiresAt - nowTick) : null;

  return (
    <Card className={`border-border/70 shadow-none ${className}`}>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          <ShieldCheck className="size-4 text-emerald-400" /> My access
        </CardTitle>
        <CardDescription className="text-[11px]">
          {sub ? (
            <>
              Passcode for{" "}
              <b className="text-foreground">{sub.email}</b> — subscribed{" "}
              {fmtTs(sub.subscribedAt)}
            </>
          ) : (
            <>Signed in as <b className="text-foreground">{access.email}</b></>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {/* Passcode status */}
        <div className="rounded-lg border border-border/50 bg-card/60 p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-xs font-extrabold">
              <KeyRound className="size-3.5 text-amber-400" /> Passcode status
            </p>
            <Badge className={meta.cls}>
              {meta.icon}
              <span className="ml-1">{meta.label}</span>
            </Badge>
          </div>
          {sub !== null && (
            <div className="mt-2 space-y-1 text-[11px] leading-4 text-muted-foreground">
              {expiresIn !== null && status !== "blocked" && (
                <p className="flex items-center gap-1.5">
                  <Clock3 className="size-3 text-amber-400" />
                  {sub.expired ? (
                    <span className="text-amber-300">
                      Expired on {fmtTs(sub.expiresAt)} — the operator must
                      issue a fresh code.
                    </span>
                  ) : (
                    <>
                      Expires in{" "}
                      <b className="font-mono text-foreground tabular-nums">
                        {formatCountdown(expiresIn)}
                      </b>
                      <span className="text-muted-foreground/70">
                        (issued {fmtTs(sub.expiresAt - 72 * 3600_000)})
                      </span>
                    </>
                  )}
                </p>
              )}
              {sub.usedAt != null && (
                <p className="flex items-center gap-1.5">
                  <CheckCircle2 className="size-3 text-emerald-400" />
                  First used {fmtTs(sub.usedAt)} — the code became active and
                  stays valid for re-entry.
                </p>
              )}
              {status === "blocked" && (
                <p className="text-rose-300">
                  Access is frozen by the operator — contact the terminal
                  operator to restore it.
                </p>
              )}
            </div>
          )}
        </div>

        {/* Subscription plan & duration */}
        <div className="rounded-lg border border-border/50 bg-card/60 p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-xs font-extrabold">
              <Clock3 className="size-3.5 text-amber-400" /> Subscription plan
            </p>
            {(() => {
              const plan = sub && typeof sub === "object" && "subscriptionPlan" in sub ? (sub as Record<string, unknown>).subscriptionPlan as string ?? "free" : "free";
              const expiryAt = sub && typeof sub === "object" && "subscriptionExpiryAt" in sub ? (sub as Record<string, unknown>).subscriptionExpiryAt as number | null ?? null : null;
              const isExpired = plan !== "free" && expiryAt && expiryAt < now;
              return (
                <Badge className={
                  isExpired
                    ? "border-rose-500/30 bg-rose-500/10 text-rose-400"
                    : plan !== "free"
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                      : "border-sky-500/30 bg-sky-500/10 text-sky-400"
                }>
                  {isExpired ? <Ban className="size-3" /> : <CheckCircle2 className="size-3" />}
                  <span className="ml-1">{plan === "free" ? "Free (unlimited)" : plan === "1month" ? "1 Month" : plan === "2month" ? "2 Months" : plan === "3month" ? "3 Months" : plan === "4month" ? "4 Months" : plan === "6month" ? "6 Months" : "1 Year"}</span>
                </Badge>
              );
            })()}
          </div>
          {(() => {
            const plan = sub && typeof sub === "object" && "subscriptionPlan" in sub ? (sub as Record<string, unknown>).subscriptionPlan as string ?? "free" : "free";
            const expiryAt = sub && typeof sub === "object" && "subscriptionExpiryAt" in sub ? (sub as Record<string, unknown>).subscriptionExpiryAt as number | null ?? null : null;
            if (plan === "free" || !expiryAt) return null;
            const remaining = Math.max(0, expiryAt - nowTick);
            const isExpired = remaining <= 0;
            return (
              <div className="mt-2 space-y-1 text-[11px] leading-4 text-muted-foreground">
                <p className="flex items-center gap-1.5">
                  <Clock3 className="size-3 text-amber-400" />
                  {isExpired ? (
                    <span className="text-rose-300">
                      Subscription expired on {fmtTs(expiryAt)} — re-subscribe to regain access.
                    </span>
                  ) : (
                    <>
                      Expires in{" "}
                      <b className="font-mono text-foreground tabular-nums">
                        {formatCountdown(remaining)}
                      </b>
                      <span className="text-muted-foreground/70">
                        (until {fmtTs(expiryAt)})
                      </span>
                    </>
                  )}
                </p>
                {isExpired && (
                  <p className="text-rose-300">
                    Your access has been blocked. Contact the operator to renew your subscription.
                  </p>
                )}
              </div>
            );
          })()}
        </div>

        {/* Per-OS desktop license status */}
        <div className="rounded-lg border border-border/50 bg-card/60 p-2.5">
          <p className="flex items-center gap-1.5 text-xs font-extrabold">
            <Download className="size-3.5 text-amber-400" /> Desktop licenses
          </p>
          {downloads.length === 0 ? (
            <p className="mt-1.5 text-[11px] leading-4 text-muted-foreground">
              No desktop launcher has been issued to this email yet. Use the{" "}
              <b className="text-foreground">Desktop apps</b> link at the bottom
              of the landing page.
            </p>
          ) : (
            <ul className="mt-2 flex flex-col gap-1.5">
              {downloads.map((d) => {
                const osMeta = OS_META[d.os] ?? {
                  label: d.os,
                  icon: <Monitor className="size-3.5" />,
                };
                const licStatus =
                  d.status === "activated"
                    ? { label: "Active", cls: "text-emerald-300" }
                    : d.status === "blocked"
                      ? { label: "Blocked", cls: "text-rose-300" }
                      : d.expiredAt != null || (d.expiresAt != null && d.expiresAt < nowTick)
                        ? { label: "Expired", cls: "text-amber-300" }
                        : { label: "Issued", cls: "text-sky-300" };
                return (
                  <li
                    key={d.id}
                    className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-border/40 bg-background px-2.5 py-2"
                  >
                    <span className="flex items-center gap-1.5 text-[11px] font-bold">
                      {osMeta.icon}
                      {osMeta.label}
                      {d.flow && (
                        <span className="rounded border border-border px-1 text-[8px] font-extrabold uppercase tracking-wider text-muted-foreground">
                          {d.flow}
                        </span>
                      )}
                    </span>
                    <span className="flex items-center gap-2 text-[10px] text-muted-foreground">
                      {d.status === "activated" ? (
                        <>
                          <Lock className="size-3 text-emerald-400" />
                          Activated {fmtTs(d.activatedAt ?? 0)}
                        </>
                      ) : (
                        <>
                          Issued {fmtTs(d.issuedAt)}
                          {d.expiresAt != null && !d.expiredAt && (
                            <span className="font-mono tabular-nums">
                              · expires {fmtTs(d.expiresAt)}
                            </span>
                          )}
                          {d.expiredAt != null && (
                            <span className="text-amber-300">
                              · expired {fmtTs(d.expiredAt)}
                            </span>
                          )}
                        </>
                      )}
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[8px] font-extrabold uppercase tracking-wider ${licStatus.cls}`}
                    >
                      {licStatus.label}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Live feed trade usage — daily limit (only applies to live feed; simulated + demo are unlimited). */}
        {sub !== null && (
          <div className="rounded-lg border border-border/50 bg-card/60 p-2.5">
            <p className="flex items-center gap-1.5 text-xs font-extrabold">
              <ShieldCheck className="size-3.5 text-amber-400" /> Live feed trade usage
            </p>
            <div className="mt-2 space-y-1.5 text-[11px] leading-4">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Trades used today</span>
                <span className={`font-mono font-bold tabular-nums ${
                  liveUsed >= liveLimit ? "text-rose-400" : "text-emerald-400"
                }`}>
                  {liveUsed} / {liveLimit}
                </span>
              </div>
              <p className="text-[9px] text-muted-foreground/70">
                Simulated and demo feeds are unlimited. The operator can increase your live feed limit on request.
              </p>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Broker connections</span>
                <span className="font-mono font-bold tabular-nums text-sky-400">
                  max {brokerLimit}
                </span>
              </div>
              <p className="text-[9px] text-muted-foreground/70">
                The operator can increase your broker connection limit on request.
              </p>
            </div>
          </div>
        )}

        <p className="text-center text-[9px] leading-4 text-muted-foreground/60">
          Real backend rows scoped to your signed-in email — live countdown, no
          simulation.
        </p>
      </CardContent>
    </Card>
  );
}
