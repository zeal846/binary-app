import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api } from "@/convex/_generated/api";
import {
  isUsableLink,
  useBrokerFunding,
} from "@/hooks/use-broker-funding";
import { BrokerLinkChips } from "@/components/brokers/BrokerLinkChips";
import { useAction, useMutation, useQuery } from "convex/react";
import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  Cable,
  ExternalLink,
  KeyRound,
  Landmark,
  Loader2,
  Lock,
  Power,
  RefreshCw,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

interface BrokerConnectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * "Sync from broker" hint — binary brokers expose no balance API, so the
 * terminal ledger is matched by hand: open the cabinet, read the demo/live
 * balance, then press the ✏️ button on the terminal's balance card.
 */
function SyncFromBrokerHint({
  label,
  onOpenCabinet,
}: {
  label: string;
  onOpenCabinet: () => void;
}) {
  return (
    <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-400/20 bg-amber-400/5 p-3">
      <ArrowLeftRight className="mt-0.5 size-4 shrink-0 text-amber-400" />
      <div className="min-w-0 flex-1">
        <p className="text-[10px] font-extrabold uppercase tracking-wider text-amber-300">
          Sync balance from broker
        </p>
        <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">
          Binary brokers expose no balance API, so the ledger starts where you
          set it. Open the cabinet, read your demo/live balance, then press the{" "}
          <span className="font-bold text-foreground">✏️ button</span> on the
          terminal&apos;s balance card to match it to your real {label} balance.
        </p>
        <Button
          variant="outline"
          size="sm"
          className="mt-2 h-7 px-2.5 text-[10px] font-bold text-amber-400 hover:bg-amber-400/10 hover:text-amber-300"
          onClick={onOpenCabinet}
        >
          <ExternalLink className="size-3" /> Open {label} cabinet
        </Button>
      </div>
    </div>
  );
}

/**
 * Binary brokers expose no public trading API, so a "connection" is:
 * 1. sign-in stored in an encrypted server-side vault (when BROKER_ENC_KEY
 *    is configured) so the terminal stays linked to the account, and
 * 2. the broker's cabinet portal opened in a new tab so the user can finish
 *    any one-time verification (2FA / device trust) that only the broker
 *    can perform.
 */
export function BrokerConnectDialog({ open, onOpenChange }: BrokerConnectDialogProps) {
  const catalog = useQuery(api.brokers.catalog) ?? [];
  const connect = useAction(api.brokerConnect.connect);
  const disconnect = useAction(api.brokerConnect.disconnect);
  const healthCheck = useAction(api.brokerConnect.healthCheck);
  const ensure = useMutation(api.trading.accounts.ensure);

  // One-time per-session reachability sweep → auto-fixed funding URLs.
  const funding = useBrokerFunding();
  // Aggregate funding-link verification across every broker in the catalog.
  const fundStates = (funding.validation ?? []).flatMap((r) =>
    r.links.filter((l) => l.kind !== "portal"),
  );
  const fundingHealthy =
    fundStates.length > 0 && fundStates.every((l) => isUsableLink(l.state));
  const fundingFallback =
    fundStates.length > 0 && fundStates.some((l) => !isUsableLink(l.state));

  const [selected, setSelected] = useState<string | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState<string | null>(null);

  const handleConnect = async (brokerId: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await connect({
        broker: brokerId,
        username: username.trim() || undefined,
        password: password || undefined,
      });
      if (!res.ok) {
        toast.error("Connection failed — please try again.");
        return;
      }
      const meta = catalog.find((b) => b.id === brokerId);
      await ensure({ broker: brokerId });
      toast.success(
        res.encrypted
          ? `Connected to ${meta?.label ?? brokerId} — sign-in stored in the encrypted vault.`
          : `Connected to ${meta?.label ?? brokerId}.`,
      );
      if (meta) {
        window.open(meta.portalUrl, "_blank", "noopener,noreferrer");
      }
      setSelected(null);
      setPassword("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to connect broker.");
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async (brokerId: string) => {
    const meta = catalog.find((b) => b.id === brokerId);
    await disconnect({ broker: brokerId });
    toast(`Disconnected from ${meta?.label ?? brokerId}.`);
  };

  const handleCheck = async (brokerId: string) => {
    if (busy) return;
    setChecking(brokerId);
    try {
      const res = await healthCheck({ broker: brokerId });
      if (!res.ok) throw new Error("Health check failed.");
      const meta = catalog.find((b) => b.id === brokerId);
      toast.success(`${meta?.label ?? brokerId}: ${res.note} (${res.health})`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Health check failed.");
    } finally {
      setChecking(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Cable className="size-4 text-amber-400" /> Broker connections
          </DialogTitle>
          <DialogDescription>
            Binary brokers don&apos;t expose public trading APIs, so BINARY AI
            links to them the plausible way: your sign-in is stored in an encrypted
            vault and the broker&apos;s cabinet opens in a new tab for the
            one-time verification only the broker can perform.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2">
          {catalog.map((b) => {
            const isOpen = selected === b.id;
            const connected = b.status === "connected";
            return (
              <div
                key={b.id}
                className="rounded-xl border border-border/70 bg-card/60 p-3 transition-colors hover:border-border"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex size-9 items-center justify-center rounded-lg bg-amber-500/10 text-amber-400">
                    <Landmark className="size-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-extrabold tracking-wide">{b.label}</p>
                    <p className="truncate text-[10px] text-muted-foreground">
                      {b.domain}
                      {b.username ? ` · ${b.username}` : ""}
                    </p>
                  </div>
                  <Badge
                    className={
                      connected
                        ? "border-emerald-400/30 bg-emerald-400/10 text-[10px] font-bold text-emerald-300"
                        : "border-border bg-card text-[10px] font-bold text-muted-foreground"
                    }
                  >
                    <span
                      className={`mr-1 inline-block size-1.5 rounded-full ${
                        connected ? "bg-emerald-400" : "bg-zinc-500"
                      }`}
                    />
                    {connected ? "CONNECTED" : "NOT CONNECTED"}
                  </Badge>
                  {connected && (
                    <div className="flex items-center gap-1.5">
                      <Badge
                        className={
                          b.health === "healthy"
                            ? "border-emerald-400/30 bg-emerald-400/10 text-[9px] font-bold text-emerald-300"
                            : b.health === "stale"
                              ? "border-amber-400/30 bg-amber-400/10 text-[9px] font-bold text-amber-300"
                              : "border-border bg-card text-[9px] font-bold text-muted-foreground"
                        }
                        title={`Last checked: ${
                          b.lastCheckedAt
                            ? new Date(b.lastCheckedAt).toLocaleString()
                            : "never"
                        }`}
                      >
                        {b.health === "healthy"
                          ? "HEALTHY"
                          : b.health === "stale"
                            ? "STALE"
                            : "UNKNOWN"}
                      </Badge>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-8 px-2.5 text-[11px] font-bold"
                        onClick={() => handleCheck(b.id)}
                        disabled={checking === b.id}
                      >
                        {checking === b.id ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <ShieldCheck className="size-3.5" />
                        )}
                        Check
                      </Button>
                    </div>
                  )}
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="outline"
                      size="sm"
                      title={`Deposit — ${b.label} cabinet`}
                      className="h-8 px-2.5 text-[11px] font-bold text-emerald-400 hover:bg-emerald-400/10 hover:text-emerald-300"
                      onClick={() =>
                        window.open(funding.resolveDeposit(b.id), "_blank", "noopener,noreferrer")
                      }
                    >
                      <ArrowDownToLine className="size-3.5" /> Deposit
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      title={`Withdraw — ${b.label} cabinet`}
                      className="h-8 px-2.5 text-[11px] font-bold text-amber-400 hover:bg-amber-400/10 hover:text-amber-300"
                      onClick={() =>
                        window.open(funding.resolveWithdraw(b.id), "_blank", "noopener,noreferrer")
                      }
                    >
                      <ArrowUpFromLine className="size-3.5" /> Withdraw
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8 px-2.5 text-[11px] font-bold"
                      onClick={() =>
                        window.open(b.portalUrl, "_blank", "noopener,noreferrer")
                      }
                    >
                      <ExternalLink className="size-3.5" /> Cabinet
                    </Button>
                    {connected ? (
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-8 px-2.5 text-[11px] font-bold text-rose-400 hover:bg-rose-500/10"
                        onClick={() => handleDisconnect(b.id)}
                      >
                        <Power className="size-3.5" /> Disconnect
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        className="h-8 px-2.5 text-[11px] font-bold"
                        onClick={() => {
                          setSelected(b.id);
                          setUsername("");
                          setPassword("");
                        }}
                      >
                        <KeyRound className="size-3.5" /> Connect
                      </Button>
                    )}
                  </div>
                </div>

                {/* Per-broker funding-link verification detail */}
                <div className="mt-2">
                  <BrokerLinkChips
                    row={
                      funding.validation?.find((r) => r.id === b.id) ?? null
                    }
                  />
                </div>

                {connected && (
                  <button
                    type="button"
                    onClick={() =>
                      window.open(b.portalUrl, "_blank", "noopener,noreferrer")
                    }
                    title="Open the cabinet and match your balance on the terminal's balance card"
                    className="mt-2 flex w-full items-center gap-1.5 rounded-md border border-amber-400/20 bg-amber-400/5 px-2.5 py-1.5 text-left text-[10px] font-bold text-amber-300 transition-colors hover:bg-amber-400/10"
                  >
                    <ArrowLeftRight className="size-3 shrink-0" />
                    Sync from broker — open cabinet &amp; match balance via ✏️
                    <ExternalLink className="ml-auto size-3 shrink-0" />
                  </button>
                )}

                {isOpen && (
                  <div className="mt-3 grid gap-2 rounded-lg border border-border/60 bg-background p-3">
                    <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                      <Lock className="size-3.5 text-amber-400" />
                      Sign in to {b.label}
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="relative">
                        <UserRound className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          value={username}
                          onChange={(e) => setUsername(e.target.value)}
                          placeholder="Email / username"
                          className="pl-9"
                          disabled={busy}
                        />
                      </div>
                      <div className="relative">
                        <KeyRound className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                          type="password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Password"
                          className="pl-9"
                          disabled={busy}
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                        <ShieldCheck className="size-3.5 text-emerald-400" />
                        AES-256-GCM encrypted at rest
                        {!username && !password ? (
                          <span className="text-muted-foreground/60">
                            · can connect without credentials (vault key not set)
                          </span>
                        ) : null}
                      </p>
                      <div className="flex gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 text-[11px]"
                          onClick={() => setSelected(null)}
                          disabled={busy}
                        >
                          Cancel
                        </Button>
                        <Button
                          size="sm"
                          className="h-8 text-[11px] font-bold"
                          disabled={busy}
                          onClick={() => handleConnect(b.id)}
                        >
                          {busy ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <KeyRound className="size-3.5" />
                          )}
                          {busy ? "Connecting…" : "Connect & open cabinet"}
                        </Button>
                      </div>
                    </div>
                    <SyncFromBrokerHint
                      label={b.label}
                      onOpenCabinet={() =>
                        window.open(b.portalUrl, "_blank", "noopener,noreferrer")
                      }
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Funding-link verification — one shared sweep across all brokers */}
        <div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/60 px-3 py-2">
          <p className="flex min-w-0 items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
            <ShieldCheck className="size-3.5 shrink-0 text-amber-400" />
            <span className="truncate">Funding links</span>
            <span
              title={
                funding.status === "validating"
                  ? "Checking every broker's cabinet links…"
                  : funding.status === "error"
                    ? "Link check failed — using configured URLs."
                    : fundingFallback
                      ? "Some funding links fell back to the cabinet root."
                      : fundingHealthy
                        ? "All funding links verified."
                        : "Funding links not checked yet."
              }
              className={`flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[8px] font-extrabold uppercase tracking-widest ${
                funding.status === "validating"
                  ? "border-amber-400/30 bg-amber-400/10 text-amber-300"
                  : funding.status === "error"
                    ? "border-border bg-card text-muted-foreground"
                    : fundingFallback
                      ? "border-amber-400/30 bg-amber-400/10 text-amber-300"
                      : fundingHealthy
                        ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                        : "border-border bg-card text-muted-foreground"
              }`}
            >
              <span
                className={`size-1.5 rounded-full ${
                  funding.status === "validating"
                    ? "animate-pulse bg-amber-400"
                    : funding.status === "error"
                      ? "bg-zinc-500"
                      : fundingFallback
                        ? "bg-amber-400"
                        : fundingHealthy
                          ? "bg-emerald-400"
                          : "bg-zinc-500"
                }`}
              />
              {funding.status === "validating"
                ? "Verifying"
                : funding.status === "error"
                  ? "Unknown"
                  : fundingFallback
                    ? "Fallback"
                    : fundingHealthy
                      ? "Links OK"
                      : "Unchecked"}
            </span>
          </p>
          <button
            type="button"
            onClick={funding.refresh}
            title="Re-verify funding links"
            disabled={funding.status === "validating"}
            className="flex shrink-0 items-center gap-1 rounded-md border border-border px-2 py-1 text-[9px] font-bold uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw
              className={`size-3 ${
                funding.status === "validating" ? "animate-spin" : ""
              }`}
            />
            Re-verify
          </button>
        </div>

        <p className="text-center text-[10px] leading-4 text-muted-foreground/70">
          Demo/live balances are tracked independently on the terminal ledger —
          match them to your broker cabinet with the ✏️ button on each balance
          card. For the automated route, open the{" "}
          <span className="font-bold text-foreground">Auto-Sync · Balance
          Bridge</span> panel on the terminal: generate a pairing token and any
          web or mobile client can push the true demo/live balance live. No
          real trading is executed — the market feed runs simulated or streams
          live gold prices.
        </p>
      </DialogContent>
    </Dialog>
  );
}
