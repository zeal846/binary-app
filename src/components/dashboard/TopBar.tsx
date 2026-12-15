import { BrandLogo } from "@/components/BrandLogo";
import { ThemeToggle } from "@/components/ThemeToggle";
import { WhatsAppChannelButton } from "@/components/WhatsAppChannelButton";
import { WorldClock } from "@/components/WorldClock";
import { AccountMenu } from "@/components/dashboard/AccountMenu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { BROKERS } from "@/convex/lib/constants";
import { useAuth } from "@/hooks/use-auth";
import type { TradingTerminal } from "@/hooks/use-trading-terminal";
import { statusChip } from "./shared";
import { Cable, Check, ChevronDown, Landmark, LineChart } from "lucide-react";
import { Link, useNavigate } from "react-router";

/** Sticky top bar — brand, broker selector (with dropdown arrow), demo/live
 *  toggle, analytics link, machine status chip and the user menu. */
export function TopBar({
  t,
  connected,
  onManageBrokers,
  isOperator,
}: {
  t: TradingTerminal;
  connected: boolean;
  onManageBrokers: () => void;
  /** Terminal-operator session (sign-in or "Continue as guest"). */
  isOperator?: boolean;
}) {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const brokerLabel =
    BROKERS.find((b) => b.id === t.broker)?.label ?? "POCKET OPTION";
  const chip = statusChip(t);

  const handleSignOut = async () => {
    await signOut();
    navigate("/");
  };

  return (
    <header className="sticky top-0 z-40 border-b border-border/60 bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
        {/* Brand */}
        <BrandLogo
          tileClassName="size-9"
          iconClassName="size-5"
          withWordmark
          wordmarkClassName="text-sm"
          subtitle="Binary Terminal"
        />

        {/* Broker selector — dropdown arrow next to the active broker */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="group flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm font-semibold shadow-sm transition-colors hover:bg-accent"
            >
              <span className="relative flex size-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                <span className="relative inline-flex size-2 rounded-full bg-emerald-400" />
              </span>
              {brokerLabel}
              {connected && <Cable className="size-3.5 text-emerald-400" />}
              <ChevronDown className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-72">
            <DropdownMenuLabel className="flex items-center gap-2">
              <Landmark className="size-3.5" /> Connect a broker
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            {BROKERS.map((b) => (
              <DropdownMenuItem
                key={b.id}
                onSelect={() => t.selectBroker(b.id)}
                className="flex items-center justify-between py-2"
              >
                <span className="flex flex-col">
                  <span className="text-sm font-semibold">{b.label}</span>
                  <span className="text-[10px] text-muted-foreground">
                    {b.domain}
                  </span>
                </span>
                {t.broker === b.id && <Check className="size-4 text-emerald-400" />}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onManageBrokers} className="py-2">
              <Cable className="size-4 text-amber-400" /> Manage connections
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Demo / Live */}
        <div className="flex items-center rounded-lg border border-border bg-card p-0.5 text-xs font-bold">
          {(["demo", "live"] as const).map((at) => (
            <button
              key={at}
              type="button"
              onClick={() => t.setAccountType(at)}
              className={`rounded-md px-3 py-1.5 uppercase tracking-wide transition-colors ${
                t.accountType === at
                  ? at === "demo"
                    ? "bg-emerald-500/15 text-emerald-300"
                    : "bg-rose-500/15 text-rose-300"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {at}
            </button>
          ))}
        </div>

        {/* Analytics */}
        <Link
          to="/analytics"
          className="flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-xs font-bold transition-colors hover:bg-accent"
        >
          <LineChart className="size-4 text-amber-400" /> Analytics
        </Link>

        {/* Bot status */}
        <div
          className={`hidden items-center gap-2 rounded-full border px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider sm:flex ${chip.ring}`}
        >
          <span className={`size-2 rounded-full ${chip.dot} ${chip.pulse ? "animate-pulse" : ""}`} />
          {chip.label}
        </div>

        {/* WhatsApp channel + World clock + User — the WhatsApp logo is on
            every page for the operator AND subscribers (backend link). */}
        <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
          <WhatsAppChannelButton />
          <WorldClock />
          <ThemeToggle />
          <AccountMenu t={t} user={user} onSignOut={handleSignOut} isOperator={isOperator} />
        </div>
      </div>
    </header>
  );
}
