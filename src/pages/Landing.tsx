import { Badge } from "@/components/ui/badge";
import { BrandLogo } from "@/components/BrandLogo";
import { Button } from "@/components/ui/button";
import { BrokerChoiceDialog } from "@/components/BrokerChoiceDialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OperatorDesktopDialog } from "@/components/OperatorDesktopDialog";
import { PoweredByShcs } from "@/components/PoweredByShcs";
import { ThemeToggle } from "@/components/ThemeToggle";
import { WhatsAppChannelButton } from "@/components/WhatsAppChannelButton";
import { WorldClock } from "@/components/WorldClock";
import { api } from "@/convex/_generated/api";
import { BROKERS, TIMEFRAMES } from "@/convex/lib/constants"
import { motion } from "framer-motion";
import { useMutation } from "convex/react";
import {
  Activity,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  AtSign,
  Bot,
  BrainCircuit,
  Check,
  ChevronDown,
  Coins,
  Download,
  Gauge,
  KeyRound,
  Landmark,
  Layers,
  Loader2,
  ShieldCheck,
  Sparkles,
  Timer,
  TrendingUp,
  Wallet,
  Zap,
} from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";

const AGENTS = ["CLAUDE", "DEEPSEEK", "CHATGPT", "CODEX", "VLY", "CURSOR", "DEVIN", "GEMINI", "GROK", "LLAMA"];

const FEATURES = [
  {
    icon: <BrainCircuit className="size-5" />,
    title: "10-Agent neural consensus",
    body: "Claude, DeepSeek, ChatGPT, Codex, Vly, Cursor, Devin, Gemini, Grok and Llama each run an independent read of the market. A weighted ensemble fuses them into a single consensus score.",
  },
  {
    icon: <ShieldCheck className="size-5" />,
    title: "Standby intelligence",
    body: "The machine refuses to trade below the consensus gate. Weak or conflicting setups are held on standby — it waits for a high-confidence entry instead of gambling.",
  },
  {
    icon: <Layers className="size-5" />,
    title: "Zero martingale",
    body: "Every trade risks the exact same fixed amount. No doubling after a loss, no revenge sizing — losses are capped at your chosen risk per trade (from $1).",
  },
  {
    icon: <Zap className="size-5" />,
    title: "One trade at a time",
    body: "A single open position per account. Trades execute sequentially — the next entry only happens after the previous one settles and the balance updates.",
  },
  {
    icon: <Timer className="size-5" />,
    title: "Six expiries, one pair",
    body: "Gold OTC only, with 10S, 30S, 1M, 3M, 5M and 10M expiries. Shorter expiries trade faster; longer ones give the consensus more room to breathe.",
  },
  {
    icon: <Wallet className="size-5" />,
    title: "Per-broker live balances",
    body: "Demo and live balances are tracked independently for every connected broker and update in real time as trades settle — no manual bookkeeping.",
  },
];

const STEPS = [
  {
    n: "01",
    title: "Connect a broker",
    body: "Pick Pocket Option, Quotex, IQ Option, InstaForex, Exnova, Deriv or Headway. Each broker gets its own demo and live account.",
  },
  {
    n: "02",
    title: "The ensemble scans",
    body: "Ten AI agents analyse the Gold OTC feed every cycle. When weighted consensus clears the gate, the machine is cleared to enter.",
  },
  {
    n: "03",
    title: "Execute & settle",
    body: "Auto or manual — one trade at a time, fixed risk, real-time settlement that flows straight back into your broker balance.",
  },
];

export default function Landing() {
  // The landing page is shared by the terminal operator and subscribers. The
  // gate page flags this browser session when the OPERATOR unlocks (and
  // clears it on a subscriber unlock), so the footer's Desktop-apps entry
  // opens the operator's two-field window for the operator and sends
  // subscribers to the subscriber-only /download page.
  const [desktopDialogOpen, setDesktopDialogOpen] = useState(false);
  const [brokerChoiceOpen, setBrokerChoiceOpen] = useState(false);
  const isOperator =
    typeof sessionStorage !== "undefined" &&
    sessionStorage.getItem("binary-ai-operator") === "1";
  // Subscriber gate — popup on landing page before accessing /auth
  const navigate = useNavigate();
  const [subGateOpen, setSubGateOpen] = useState(false);
  const [subGateEmail, setSubGateEmail] = useState("");
  const [subGatePermit, setSubGatePermit] = useState("");
  const [subGateLoading, setSubGateLoading] = useState(false);
  const [subGateError, setSubGateError] = useState<string | null>(null);
  const validatePermitCode = useMutation(api.subscriptions.validatePermitCode);

  /** Intercept subscriber clicks heading to /auth — open the gate dialog. */
  const handleSubscriberAuthClick = (e: React.MouseEvent) => {
    e.preventDefault();
    setSubGateEmail("");
    setSubGatePermit("");
    setSubGateError(null);
    setSubGateOpen(true);
  };

  /** Open the broker choice dialog — the second auth page gate. */
  const handleBrokerChoiceOpen = (e?: React.MouseEvent) => {
    if (e) e.preventDefault();
    setBrokerChoiceOpen(true);
  };

  /** User chose existing accounts — route to auth flow. */
  const handleExistingAccounts = () => {
    setBrokerChoiceOpen(false);
    if (isOperator) {
      navigate("/auth");
    } else {
      // Subscriber: go through the permit gate → /auth
      setSubGateOpen(true);
    }
  };

  const handleSubGateSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubGateLoading(true);
    setSubGateError(null);
    try {
      const res = await validatePermitCode({
        email: subGateEmail.trim(),
        permitCode: subGatePermit.trim(),
      });
      if (res.blocked) {
        setSubGateError("This permit code has been blocked by the terminal operator.");
        setSubGateLoading(false);
        return;
      }
      if (res.expired) {
        setSubGateError("This permit code has expired (72h validity). Re-subscribe or ask the operator for a new one.");
        setSubGateLoading(false);
        return;
      }
      if (!res.ok) {
        setSubGateError("Invalid subscribing email or permit code. Check your details and try again.");
        setSubGateLoading(false);
        return;
      }
      // Valid — store verified email and navigate to auth
      sessionStorage.setItem("binary-ai-sub-email", subGateEmail.trim());
      setSubGateOpen(false);
      navigate("/auth");
    } catch {
      setSubGateError("Verification failed. Please try again.");
      setSubGateLoading(false);
    }
  };

  return (
    <div className="min-h-screen overflow-x-clip bg-background text-foreground">
      {/* ambient glow */}
      <div
        className="pointer-events-none fixed inset-0"
        style={{
          background:
            "radial-gradient(600px 300px at 20% -10%, rgba(245,196,81,0.10), transparent 60%), radial-gradient(700px 400px at 85% 10%, rgba(16,185,129,0.07), transparent 60%)",
        }}
      />

      {/* Nav — sticky so the world clock + date stay visible while scrolling */}
      <header className="sticky top-0 z-40 border-b border-border/50 bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-5 py-4">
          <BrandLogo
            tileClassName="size-9"
            iconClassName="size-5"
            withWordmark
            wordmarkClassName="text-base"
          />
          <nav className="hidden items-center gap-6 text-sm text-muted-foreground md:flex">
            <a href="#features" className="transition-colors hover:text-foreground">Features</a>
            <a href="#how" className="transition-colors hover:text-foreground">How it works</a>
            <a href="#brokers" className="transition-colors hover:text-foreground">Brokers</a>
          </nav>
          <div className="flex items-center gap-2">
            <WorldClock className="hidden sm:flex" />
            <WhatsAppChannelButton />
            <ThemeToggle />
            <Button
              size="sm"
              className="rounded-lg"              onClick={(e) => {
                if (isOperator) {
                  handleBrokerChoiceOpen(e);
                } else {
                  handleBrokerChoiceOpen(e);
                }
              }}
            >
              Open terminal <ArrowRight className="size-4" />
            </Button>
          </div>
        </div>
      </header>

      {/* Hero */}
      <section className="relative z-10 mx-auto max-w-6xl px-5 pb-16 pt-14 md:pt-20">
        <div className="grid items-center gap-12 lg:grid-cols-2">
          <div>
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5 }}
            >
              <Badge className="mb-5 border-amber-400/30 bg-amber-400/10 px-3 py-1 text-amber-300">
                <Sparkles className="size-3" /> MULTI-AGENT AI · GOLD OTC · BINARY OPTIONS
              </Badge>
              <h1 className="text-4xl font-extrabold leading-[1.08] tracking-tight sm:text-5xl">
                A 10-agent AI consensus,{" "}
                <span className="bg-gradient-to-r from-gold via-amber-400 to-gold bg-clip-text text-transparent">
                  trading Gold OTC
                </span>
              </h1>
              <p className="mt-5 max-w-lg text-base leading-7 text-muted-foreground">
                Claude, DeepSeek, ChatGPT, Codex, Vly, Cursor, Devin, Gemini,
                Grok and Llama vote on every setup. The machine only pulls the
                trigger when weighted consensus clears the gate — and it never
                martingales, ever. Fixed risk, one trade at a time, across 7
                brokers.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-3">
                <Button
                  size="lg"
                  className="rounded-xl px-6"
                  onClick={(e) => {
                    handleBrokerChoiceOpen(e);
                  }}
                >
                  Launch the terminal <ArrowRight className="size-4" />
                </Button>
                <Button asChild size="lg" variant="outline" className="rounded-xl px-6">
                  <a href="#how">See how it works</a>
                </Button>
              </div>
              <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <Check className="size-3.5 text-emerald-400" /> No martingale
                </span>
                <span className="flex items-center gap-1.5">
                  <Check className="size-3.5 text-emerald-400" /> ≥ 90% consensus gate
                </span>
                <span className="flex items-center gap-1.5">
                  <Check className="size-3.5 text-emerald-400" /> Demo & live per broker
                </span>
              </div>
            </motion.div>
          </div>

          {/* Terminal mock */}
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.15 }}
            className="relative"
          >
            <div className="rounded-2xl border border-border/70 bg-card/80 p-4 shadow-2xl shadow-black/40 backdrop-blur">
              {/* window chrome */}
              <div className="mb-3 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="size-2.5 rounded-full bg-rose-500/80" />
                    <span className="size-2.5 rounded-full bg-amber-400/80" />
                    <span className="size-2.5 rounded-full bg-emerald-500/80" />
                  </div>
                  <span className="ml-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Binary Terminal
                  </span>
                </div>
                <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 text-[9px] font-bold text-emerald-300">
                  <span className="mr-1 inline-block size-1.5 animate-pulse rounded-full bg-emerald-400 align-middle" />
                  CONNECTED · DEMO
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-[11px] font-bold"
                >
                  <span className="size-1.5 rounded-full bg-emerald-400" />
                  POCKET OPTION
                  <ChevronDown className="size-3 text-muted-foreground" />
                </button>
                <div className="flex items-center gap-1 rounded-lg border border-border bg-background p-0.5 text-[9px] font-bold">
                  {["DEMO", "LIVE"].map((x) => (
                    <span key={x} className={`rounded px-2 py-1 ${x === "DEMO" ? "bg-emerald-500/15 text-emerald-300" : "text-muted-foreground"}`}>
                      {x}
                    </span>
                  ))}
                </div>
                <span className="text-sm font-extrabold tabular-nums">$50,000.00</span>
              </div>

              {/* mini chart */}
              <div className="mt-3 rounded-xl border border-border/60 bg-background p-2">
                <MiniChart />
              </div>

              {/* consensus + trade */}
              <div className="mt-3 grid grid-cols-1 items-center gap-3 min-[480px]:grid-cols-[1fr_auto]">
                <div className="rounded-xl border border-border/60 bg-background p-3">
                  <p className="text-[9px] font-bold uppercase tracking-widest text-muted-foreground">
                    Consensus · 10 agents
                  </p>
                  <div className="mt-1.5 flex items-end gap-2">
                    <p className="text-3xl font-extrabold leading-none text-emerald-400">93%</p>
                    <div className="mb-1 flex gap-1">
                      {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => (
                        <span
                          key={i}
                          className={`h-6 w-1 rounded-full ${i < 9 ? "bg-emerald-400/80" : "bg-amber-400/40"}`}
                          style={{ height: 8 + ((i * 7) % 14) }}
                        />
                      ))}
                    </div>
                  </div>
                  <p className="mt-1 flex items-center gap-1 text-[10px] font-bold text-emerald-400">
                    <ArrowUpRight className="size-3" /> BUY GOLD · ABOVE 90% GATE
                  </p>
                </div>
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    className="rounded-xl bg-gradient-to-b from-emerald-500 to-emerald-600 px-5 py-3 text-xs font-extrabold uppercase text-white shadow-lg shadow-emerald-500/20"
                  >
                    <ArrowUpRight className="mr-1 inline size-3.5" /> Buy
                  </button>
                  <button
                    type="button"
                    className="rounded-xl bg-gradient-to-b from-rose-500 to-rose-600 px-5 py-3 text-xs font-extrabold uppercase text-white shadow-lg shadow-rose-500/20"
                  >
                    <ArrowDownRight className="mr-1 inline size-3.5" /> Sell
                  </button>
                </div>
              </div>
            </div>

            {/* floating badge */}
            <div className="absolute -right-3 -top-3 hidden rotate-3 rounded-xl border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-[10px] font-bold text-amber-300 backdrop-blur sm:block">
              <Gauge className="mr-1 inline size-3" /> STANDBY until ≥90%
            </div>
          </motion.div>
        </div>
      </section>

      {/* Brokers */}
      <section id="brokers" className="relative z-10 scroll-mt-16 border-y border-border/50 bg-card/40">
        <div className="mx-auto max-w-6xl px-5 py-8">
          <p className="mb-4 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.2em] text-muted-foreground">
            <Landmark className="size-4 text-amber-400" /> Seamless multi-broker connectivity
          </p>
          <div className="flex flex-wrap gap-2.5">
            {BROKERS.map((b) => (
              <div
                key={b.id}
                className="flex items-center gap-2 rounded-xl border border-border bg-background px-4 py-2.5 transition-colors hover:border-amber-400/40"
              >
                <span className="size-1.5 rounded-full bg-emerald-400" />
                <span className="text-xs font-extrabold tracking-wide">{b.label}</span>
                <span className="text-[10px] text-muted-foreground">{b.domain}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Features */}
      <section id="features" className="relative z-10 mx-auto max-w-6xl scroll-mt-16 px-5 py-16">
        <div className="mb-10 max-w-2xl">
          <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.2em] text-amber-400">
            The engine room
          </p>
          <h2 className="text-3xl font-extrabold tracking-tight">
            Built around the machine, not around martingale.
          </h2>
          <p className="mt-3 text-sm leading-6 text-muted-foreground">
            Everything in the terminal exists to answer one question: is this
            the trade worth taking? If the ensemble can&apos;t agree, it holds.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f, i) => (
            <motion.div
              key={f.title}
              initial={{ opacity: 0, y: 14 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: "-60px" }}
              transition={{ duration: 0.4, delay: i * 0.05 }}
              className="group rounded-2xl border border-border/70 bg-card/60 p-5 transition-all hover:-translate-y-0.5 hover:border-amber-400/30 hover:bg-card"
            >
              <div className="mb-3 flex size-10 items-center justify-center rounded-lg bg-amber-500/10 text-amber-400 transition-colors group-hover:bg-amber-500/20">
                {f.icon}
              </div>
              <h3 className="text-sm font-extrabold tracking-wide">{f.title}</h3>
              <p className="mt-2 text-xs leading-5 text-muted-foreground">{f.body}</p>
            </motion.div>
          ))}
        </div>

        {/* agents strip */}
        <div className="mt-10 rounded-2xl border border-border/70 bg-card/60 p-5">
          <p className="mb-3 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.2em] text-muted-foreground">
            <Bot className="size-4 text-amber-400" /> The ensemble
          </p>
          <div className="flex flex-wrap gap-2">
            {AGENTS.map((a) => (
              <span
                key={a}
                className="rounded-lg border border-border bg-background px-3 py-1.5 text-[11px] font-extrabold tracking-wide transition-colors hover:border-amber-400/40"
              >
                {a}
              </span>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1.5 text-[11px] text-muted-foreground">
            {TIMEFRAMES.map((tf) => (
              <span key={tf.id} className="flex items-center gap-1">
                <Timer className="size-3 text-amber-400/70" /> {tf.label}
              </span>
            ))}
          </div>
        </div>
      </section>

      {/* How it works */}
      <section id="how" className="relative z-10 scroll-mt-16 border-y border-border/50 bg-card/40">
        <div className="mx-auto max-w-6xl px-5 py-16">
          <h2 className="mb-10 text-center text-3xl font-extrabold tracking-tight">
            Three moves from sign-in to signal
          </h2>
          <div className="grid gap-6 md:grid-cols-3">
            {STEPS.map((s, i) => (
              <div key={s.n} className="relative rounded-2xl border border-border/70 bg-background p-6">
                <span className="text-4xl font-extrabold text-amber-400/20">{s.n}</span>
                <h3 className="mt-3 flex items-center gap-2 text-base font-extrabold">
                  {i === 0 && <Landmark className="size-4 text-amber-400" />}
                  {i === 1 && <BrainCircuit className="size-4 text-amber-400" />}
                  {i === 2 && <Activity className="size-4 text-amber-400" />}
                  {s.title}
                </h3>
                <p className="mt-2 text-xs leading-5 text-muted-foreground">{s.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className="relative z-10 mx-auto max-w-6xl px-5 py-20">
        <div className="relative overflow-hidden rounded-3xl border border-amber-400/20 bg-gradient-to-br from-amber-500/10 via-card to-card px-6 py-14 text-center">
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              background:
                "radial-gradient(400px 200px at 50% 0%, rgba(245,196,81,0.15), transparent 70%)",
            }}
          />
          <p className="relative text-[11px] font-bold uppercase tracking-[0.25em] text-amber-400">
            Fixed risk · no martingale · one trade at a time
          </p>
          <h2 className="relative mt-3 text-3xl font-extrabold tracking-tight sm:text-4xl">
            Put the machine to work on Gold OTC
          </h2>
          <p className="relative mx-auto mt-3 max-w-md text-sm text-muted-foreground">
            Connect Pocket Option first — then switch between all seven brokers
            from one terminal. Demo and live balances included.
          </p>
          <div className="relative mt-7 flex flex-wrap justify-center gap-3">
            <Button
              size="lg"
              className="rounded-xl px-7"
              onClick={(e) => {
                if (isOperator) {
                  navigate("/auth");
                } else {
                  handleSubscriberAuthClick(e);
                }
              }}
            >
              Start trading <ArrowRight className="size-4" />
            </Button>
            <Button
              size="lg"
              variant="outline"
              className="rounded-xl px-7"
              onClick={(e) => {
                if (isOperator) {
                  navigate("/auth");
                } else {
                  handleSubscriberAuthClick(e);
                }
              }}
            >
              Try the demo account
            </Button>
          </div>
          <p className="relative mx-auto mt-8 max-w-xl text-[10px] leading-4 text-muted-foreground/70">
            The terminal streams a simulated or real-time gold feed — flip
            between the two from the terminal. Binary options are high-risk
            financial instruments — never trade money you cannot afford to
            lose, and remember that no AI prediction can ever guarantee an
            outcome.
          </p>
        </div>
      </section>

      {/* Footer */}
      <footer className="relative z-10 border-t border-border/50">
        <div className="mx-auto max-w-6xl px-5 py-6">
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
            <p className="flex items-center gap-2 font-bold text-foreground">
              <Coins className="size-4 text-amber-400" /> BINARY AI
              <span className="font-normal text-muted-foreground">· Gold OTC binary terminal</span>
            </p>
            <div className="flex items-center gap-4">
              {isOperator ? (
                /* Operator — the two-field window (any email freely, or
                   Continue as guest; no activation password). */
                <button
                  type="button"
                  onClick={() => setDesktopDialogOpen(true)}
                  className="flex cursor-pointer items-center gap-1.5 transition-colors hover:text-foreground"
                >
                  <Download className="size-3.5 text-amber-400" /> Desktop apps
                </button>
              ) : (
                /* Subscriber — the current subscriber-only window (registered
                   subscriber email + activation password from the operator). */
                <Link
                  to="/download"
                  className="flex items-center gap-1.5 transition-colors hover:text-foreground"
                >
                  <Download className="size-3.5 text-amber-400" /> Desktop apps
                </Link>
              )}
              <p className="flex items-center gap-1.5">
                <TrendingUp className="size-3.5 text-emerald-400" /> live market data -v1
              </p>
            </div>
          </div>
          <PoweredByShcs />
        </div>
      </footer>

      {/* Operator's desktop-apps window — ONLY for the operator session (the
          gate flags it). Subscribers go to /download instead. */}
      <OperatorDesktopDialog
        open={desktopDialogOpen}
        onOpenChange={setDesktopDialogOpen}
      />

      {/* Second auth page — broker account choice dialog. Appears when any
          CTA button on the landing page is clicked. Asks whether the user
          wants to trade with existing broker accounts or new ones. */}
      <BrokerChoiceDialog
        open={brokerChoiceOpen}
        onOpenChange={setBrokerChoiceOpen}
        onExistingAccounts={handleExistingAccounts}
      />

      {/* Subscriber gate — popup on landing page to verify subscribing email
          and unique permit code before accessing the auth page. Only shown
          to non-operator sessions. */}
      <Dialog open={subGateOpen} onOpenChange={setSubGateOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldCheck className="size-5 text-amber-400" />
              Subscriber access gate
            </DialogTitle>
            <DialogDescription>
              Enter your subscribing email address and unique permit code to
              access the terminal.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubGateSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="sub-gate-email">Subscribing email address</Label>
              <div className="relative">
                <AtSign className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                <Input
                  id="sub-gate-email"
                  type="email"
                  placeholder="you@example.com"
                  className="pl-9"
                  value={subGateEmail}
                  onChange={(e) => setSubGateEmail(e.target.value)}
                  autoComplete="email"
                  disabled={subGateLoading}
                  required
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sub-gate-permit">Unique permit code</Label>
              <div className="relative">
                <KeyRound className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                <Input
                  id="sub-gate-permit"
                  placeholder="Your unique permit code"
                  className="pl-9 font-mono tracking-widest"
                  value={subGatePermit}
                  onChange={(e) => setSubGatePermit(e.target.value)}
                  autoComplete="one-time-code"
                  disabled={subGateLoading}
                  required
                />
              </div>
              <p className="text-[10px] text-muted-foreground/70">
                Issued when you subscribe. Valid for 72 hours.
              </p>
            </div>
            {subGateError && (
              <p className="text-sm text-red-500">{subGateError}</p>
            )}
            <DialogFooter>
              <Button
                type="submit"
                className="w-full"
                disabled={subGateLoading || !subGateEmail.trim() || !subGatePermit.trim()}
              >
                {subGateLoading ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <ArrowRight className="mr-2 h-4 w-4" />
                )}
                Verify & continue
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Static decorative mini candle chart for the hero mock
// ---------------------------------------------------------------------------

function MiniChart() {
  const candles = [
    { o: 40, c: 52, h: 58, l: 36 },
    { o: 52, c: 48, h: 56, l: 44 },
    { o: 48, c: 61, h: 64, l: 45 },
    { o: 61, c: 58, h: 66, l: 54 },
    { o: 58, c: 72, h: 75, l: 55 },
    { o: 72, c: 69, h: 76, l: 65 },
    { o: 69, c: 81, h: 84, l: 66 },
    { o: 81, c: 90, h: 93, l: 78 },
    { o: 90, c: 86, h: 94, l: 82 },
    { o: 86, c: 97, h: 100, l: 83 },
    { o: 97, c: 94, h: 101, l: 90 },
    { o: 94, c: 108, h: 110, l: 91 },
  ];
  const W = 560;
  const H = 150;
  const pad = 8;
  const slot = (W - pad * 2) / candles.length;
  const bw = slot * 0.55;
  const lo = 30;
  const hi = 112;
  const y = (v: number) => pad + ((hi - v) / (hi - lo)) * (H - pad * 2);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-32 w-full">
      {[0, 0.33, 0.66, 1].map((f) => (
        <line
          key={f}
          x1={pad}
          x2={W - pad}
          y1={pad + f * (H - pad * 2)}
          y2={pad + f * (H - pad * 2)}
          stroke="currentColor"
          strokeOpacity={0.05}
        />
      ))}
      {candles.map((c, i) => {
        const up = c.c >= c.o;
        const color = up ? "var(--up, #10b981)" : "var(--down, #f43f5e)";
        const cx = pad + i * slot + slot / 2;
        return (
          <g key={i}>
            <line x1={cx} x2={cx} y1={y(c.h)} y2={y(c.l)} stroke={color} strokeWidth={1.5} opacity={0.9} />
            <rect
              x={cx - bw / 2}
              y={y(Math.max(c.o, c.c))}
              width={bw}
              height={Math.max(2, Math.abs(y(c.o) - y(c.c)))}
              rx={1.5}
              fill={color}
            />
          </g>
        );
      })}
    </svg>
  );
}
