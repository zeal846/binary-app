import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { csvTimestamp, downloadCsvFile, toCsv } from "@/lib/csv";
import { useAction, useConvex, useMutation, useQuery } from "convex/react";
import {
  AtSign,
  Ban,
  Bell,
  Check,
  CheckCircle2,
  Clock3,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileX2,
  History,
  Inbox,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  MessageCircle,
  Paperclip,
  Pencil,
  ReceiptText,
  RefreshCw,
  Save,
  Search,
  Settings2,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unlock,
  UserCog,
  UserPlus,
  Wallet,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

/** One row of the registry — every subscriber + their stored pass code. */
interface SubscriberRow {
  email: string;
  status: "active" | "blocked";
  blockedReason: string | null;
  subscribedAt: number;
  codeUpdatedAt: number;
  /** Pass-code validity window (72h from issue) + whether it has elapsed. */
  expiresAt: number;
  expired: boolean;
  /** When the code was first used to unlock the landing page (became active). */
  usedAt: number | null;
  /** True once used — the code has become active and can never be regenerated. */
  used: boolean;
  passCode: string | null;
  /** Permit code — unique per subscriber, 72h validity, issued alongside pass code. */
  permitCode: string | null;
  permitCodeExpiresAt: number | null;
  permitCodeUsedAt: number | null;
  permitCodeUsed: boolean;
  liveTradeLimitPerDay: number;
  liveTradesUsedToday: number;
  liveTradesResetDate: string | null;
  subscriptionPlan: string;
  subscriptionExpiryAt: number | null;
  subscriptionStartedAt: number | null;
}

/** Ticket context joined for route-reminder deliveries. */
interface RouteAuditContext {
  broker: string;
  brokerLabel: string;
  direction: "BUY" | "SELL";
  pair: string;
  amount: number;
  routedAt: number;
  remindedAt: number;
  /** The per-broker delay that was in effect when the reminder fired. */
  delayMinutesUsed: number;
}

/** One entry of the delivery audit log (from the backend mailbox). */
interface AuditRow {
  id: string;
  kind: string;
  to: string;
  subject: string;
  body: string;
  delivered: boolean;
  createdAt: number;
  attachmentName?: string | null;
  route?: RouteAuditContext;
}

/** One payment receipt ("Send a passcode" flow) awaiting operator review. */
interface PaymentRow {
  id: Id<"operatorMailbox">;
  subscriberEmail: string | null;
  subject: string;
  body: string;
  attachmentName: string | null;
  attachmentType: string | null;
  paymentStatus: "pending" | "confirmed" | "rejected" | "deleted";
  createdAt: number;
  delivered: boolean;
}

/** One subscriber's LEDGER — real balances + settled trade summary. */
interface LedgerRow {
  email: string;
  status: "active" | "blocked";
  subscribedAt: number;
  accounts: {
    broker: string;
    brokerLabel: string;
    accountType: "demo" | "live";
    balance: number;
    syncedAt: number | null;
  }[];
  trades: number;
  wins: number;
  net: number;
  lastActivityAt: number | null;
}

/** One registered sign-up email (auth-page account). */
interface SignupRow {
  id: string;
  email: string;
  status: "active" | "blocked";
  hasPassword: boolean;
  registeredAt: number;
}

const formatTs = (ts: number) =>
  new Date(ts).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

/** Human label per mailbox kind. */
const auditKindLabel = (kind: string) => {
  switch (kind) {
    case "subscription":
      return "Subscription";
    case "subscription-payment":
      return "Payment";
    case "subscription-issue":
      return "Issue";
    case "subscriber-notice":
      return "Notice";
    case "subscriber-code":
      return "Pass code";
    case "operator-passcode":
      return "Operator code";
    case "operator-email-code":
      return "Email reveal code";
    case "route-reminder":
      return "Route reminder";
    default:
      return kind;
  }
};

/** Badge color per mailbox kind. */
const auditKindStyles: Record<string, string> = {
  subscription: "border-sky-500/30 bg-sky-500/10 text-sky-400",
  "subscription-payment": "border-emerald-500/30 bg-emerald-500/10 text-emerald-400",
  "subscription-issue": "border-sky-500/30 bg-sky-500/10 text-sky-400",
  "subscriber-notice": "border-amber-500/30 bg-amber-500/10 text-amber-400",
  "subscriber-code": "border-violet-500/30 bg-violet-500/10 text-violet-400",
  "operator-passcode": "border-emerald-500/30 bg-emerald-500/10 text-emerald-400",
  "operator-email-code": "border-amber-500/30 bg-amber-500/10 text-amber-400",
  "route-reminder": "border-amber-500/30 bg-amber-500/10 text-amber-400",
};

/**
 * Terminal Operator Console — subscriber management (block / unblock / change
 * pass codes, all stored + enforced in the backend) plus a delivery AUDIT LOG
 * of every outbound mail (subscription requests, notices, regenerated codes).
 * Self-contained: the operator's email + passphrase are entered here and
 * re-verified server-side on every action, so the console is safe to embed on
 * any page (the gate page and the landing page both use it). Includes a live
 * search/filter box over the subscriber registry and per-code expiry
 * (72-hour validity window) flags.
 */
export function OperatorConsole({ className }: { className?: string }) {
  // Email-sending management actions run as Convex ACTIONS (mutations cannot
  // send mail); the payment-review mutations are plain mutations.
  const setSubscriberStatus = useAction(api.subscriptions.setSubscriberStatus);
  const regenerateSubscriberCode = useAction(
    api.subscriptions.regenerateSubscriberCode,
  );
  const sendSubscriberCode = useAction(api.subscriptions.sendSubscriberCode);
  const confirmPayment = useAction(api.subscriptions.confirmPayment);
  const rejectPayment = useMutation(api.subscriptions.rejectPayment);
  const deletePayment = useMutation(api.subscriptions.deletePayment);
  const setLiveTradeLimit = useMutation(api.subscriptions.setSubscriberLiveTradeLimit);
  // Hidden operator email — visible/change/update (code-gated in the backend).
  const requestOperatorEmailCode = useAction(api.operator.requestOperatorEmailCode);
  const verifyOperatorEmailCode = useMutation(api.operator.verifyOperatorEmailCode);
  const updateOperatorEmail = useMutation(api.operator.updateOperatorEmail);
  // SECONDARY operator email — same hidden/reveal/change/update lifecycle.
  const requestSecondaryEmailCode = useAction(
    api.operator.requestOperatorSecondaryEmailCode,
  );
  const verifySecondaryEmailCode = useMutation(
    api.operator.verifyOperatorSecondaryEmailCode,
  );
  const updateSecondaryEmail = useMutation(
    api.operator.updateOperatorSecondaryEmail,
  );
  // WhatsApp channel + chat links — visible/editable only inside the
  // short code-gated window, then re-encrypted in the backend.
  const requestWhatsAppCode = useAction(api.operator.requestOperatorWhatsAppCode);
  const verifyWhatsAppCode = useMutation(api.operator.verifyOperatorWhatsAppCode);
  const saveWhatsAppLinks = useMutation(api.operator.saveOperatorWhatsAppLinks);
  // Registered sign-up emails — block / unblock / delete / change / update
  // (every action re-verifies the operator credentials server-side).
  const setSignupStatus = useMutation(api.signups.setSignupStatus);
  const deleteSignup = useMutation(api.signups.deleteSignup);
  const changeSignupPassword = useMutation(api.signups.changeSignupPassword);
  const updateSignupEmail = useMutation(api.signups.updateSignupEmail);
  // Permit code management — block / unblock / change / delete / send
  // (every action re-verifies the operator credentials server-side).
  const blockPermitCode = useMutation(api.subscriptions.blockPermitCode);
  const unblockPermitCode = useMutation(api.subscriptions.unblockPermitCode);
  const changePermitCode = useMutation(api.subscriptions.changePermitCode);
  const deletePermitCode = useMutation(api.subscriptions.deletePermitCode);
  const sendPermitCode = useMutation(api.subscriptions.sendPermitCode);
  const setSubscriptionPlan = useMutation(api.subscriptions.setSubscriptionPlan);
  const convex = useConvex();

  // Operator credentials for this console (verified server-side per action).
  const [opEmail, setOpEmail] = useState("");
  const [opPassphrase, setOpPassphrase] = useState("");
  const [consoleRows, setConsoleRows] = useState<SubscriberRow[] | null>(null);
  const [deliveryMethod, setDeliveryMethod] = useState<"all" | "primary" | "secondary" | "whatsapp">("all");
  const [auditRows, setAuditRows] = useState<AuditRow[] | null>(null);
  const [view, setView] = useState<
    | "subscribers"
    | "audit"
    | "reminders"
    | "payments"
    | "ledgers"
    | "operator-email"
    | "whatsapp"
    | "signups"
  >("subscribers");
  const [consoleLoading, setConsoleLoading] = useState(false);
  const [consoleError, setConsoleError] = useState<string | null>(null);
  const [consoleNotice, setConsoleNotice] = useState<string | null>(null);
  const [consoleBusy, setConsoleBusy] = useState<string | null>(null);
  const [consoleCreds, setConsoleCreds] = useState<{
    email: string;
    passphrase: string;
  } | null>(null);
  // Payment receipts ("Send a passcode" flow) awaiting operator review.
  const [paymentRows, setPaymentRows] = useState<PaymentRow[] | null>(null);
  // Subscriber LEDGERS — every subscriber's real balances + settled trades
  // (operator-only view; each subscriber sees only their own on the terminal).
  const [ledgerRows, setLedgerRows] = useState<LedgerRow[] | null>(null);
  // Registered sign-up emails — the operator console's block/unblock/delete/
  // change/update management for each auth-page sign-up email.
  const [signupRows, setSignupRows] = useState<SignupRow[] | null>(null);
  const [signupBusy, setSignupBusy] = useState<string | null>(null);
  const [signupPanel, setSignupPanel] = useState<
    Record<string, { mode: "change" | "update"; value: string }>
  >({});
  const [signupConfirmDelete, setSignupConfirmDelete] = useState<
    Record<string, boolean>
  >({});
  // Live search/filter over the loaded registry.
  const [search, setSearch] = useState("");
  const [manageTarget, setManageTarget] = useState<{
    email: string;
    action: "block" | "newcode";
  } | null>(null);
  const [blockReason, setBlockReason] = useState("");
  const [newCodeResult, setNewCodeResult] = useState<string | null>(null);
  const [liveLimitTarget, setLiveLimitTarget] = useState<string | null>(null);
  const [liveLimitValue, setLiveLimitValue] = useState("10");
  const [planTarget, setPlanTarget] = useState<string | null>(null);
  const [planValue, setPlanValue] = useState<string>("free");
  const [copied, setCopied] = useState(false);
  // Hidden operator email management (visible → code → change → update).
  const [emailView, setEmailView] = useState<
    "hidden" | "code" | "revealed" | "editing"
  >("hidden");
  const [emailCodeInput, setEmailCodeInput] = useState("");
  const [revealedEmail, setRevealedEmail] = useState<string | null>(null);
  const [emailVisibleUntil, setEmailVisibleUntil] = useState<number | null>(
    null,
  );
  const [emailNewValue, setEmailNewValue] = useState("");
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailNotice, setEmailNotice] = useState<string | null>(null);
  // SECONDARY operator email management (same code-gated lifecycle).
  const [secEmailView, setSecEmailView] = useState<
    "hidden" | "code" | "revealed" | "editing"
  >("hidden");
  const [secEmailCodeInput, setSecEmailCodeInput] = useState("");
  const [revealedSecEmail, setRevealedSecEmail] = useState<string | null>(
    null,
  );
  const [secEmailVisibleUntil, setSecEmailVisibleUntil] = useState<number | null>(
    null,
  );
  const [secEmailNewValue, setSecEmailNewValue] = useState("");
  const [secEmailBusy, setSecEmailBusy] = useState(false);
  const [secEmailError, setSecEmailError] = useState<string | null>(null);
  const [secEmailNotice, setSecEmailNotice] = useState<string | null>(null);
  // WhatsApp links management (channel + fallback + chat, code-gated window).
  const [waView, setWaView] = useState<"hidden" | "code" | "revealed">(
    "hidden",
  );
  const [waCodeInput, setWaCodeInput] = useState("");
  const [waVisibleUntil, setWaVisibleUntil] = useState<number | null>(null);
  const [waChannelUrl, setWaChannelUrl] = useState("");
  const [waChannelFallback, setWaChannelFallback] = useState("");
  const [waChatUrl, setWaChatUrl] = useState("");
  const [waBusy, setWaBusy] = useState(false);
  const [waError, setWaError] = useState<string | null>(null);
  const [waNotice, setWaNotice] = useState<string | null>(null);
  // Live countdown while the email is revealed (hides again on expiry).
  const [nowTick, setNowTick] = useState(() => Date.now());

  const loadConsole = async (
    creds: { email: string; passphrase: string } | null = consoleCreds,
    opts?: { preserveNotice?: boolean },
  ) => {
    const email = creds?.email ?? opEmail;
    const passphrase = creds?.passphrase ?? opPassphrase;
    if (!email.trim() || !passphrase) {
      setConsoleError(
        "Enter the terminal operator email + passphrase to unlock the registry.",
      );
      return;
    }
    setConsoleLoading(true);
    setConsoleError(null);
    // Refresh after an action keeps the success notice visible.
    if (!opts?.preserveNotice) setConsoleNotice(null);
    try {
      const args = {
        operatorEmail: email.trim(),
        operatorPassphrase: passphrase,
      };
      // Registry + audit log + payment receipts + subscriber LEDGERS + the
      // registered sign-up emails load together, newest first.
      const [rows, audit, payments, ledgers, signups] = await Promise.all([
        convex.query(api.subscriptions.listSubscribers, args),
        convex.query(api.subscriptions.listAuditLog, args),
        convex.query(api.subscriptions.listPaymentReceipts, args),
        convex.query(api.operator.subscriberLedgers, args),
        convex.query(api.signups.listSignups, args),
      ]);
      setConsoleRows(rows ?? []);
      setAuditRows(audit ?? []);
      setPaymentRows(payments ?? []);
      setLedgerRows(ledgers ?? []);
      setSignupRows(signups ?? []);
      setConsoleCreds({ email: email.trim(), passphrase });
    } catch (error) {
      setConsoleRows(null);
      setAuditRows(null);
      setPaymentRows(null);
      setLedgerRows(null);
      setSignupRows(null);
      setConsoleError(
        error instanceof Error
          ? error.message
          : "Failed to load subscribers. Check the operator credentials.",
      );
    } finally {
      setConsoleLoading(false);
    }
  };

  const refreshConsole = async () => {
    if (consoleCreds) await loadConsole(consoleCreds, { preserveNotice: true });
  };

  const closeManage = () => {
    setManageTarget(null);
    setBlockReason("");
    setNewCodeResult(null);
  };

  const handleBlock = async () => {
    if (!manageTarget || !consoleCreds) return;
    setConsoleBusy(manageTarget.email);
    setConsoleError(null);
    try {
      await setSubscriberStatus({
        operatorEmail: consoleCreds.email,
        operatorPassphrase: consoleCreds.passphrase,
        email: manageTarget.email,
        status: "blocked",
        reason: blockReason.trim(),
      });
      closeManage();
      setConsoleNotice(
        `${manageTarget.email} blocked — their pass code no longer unlocks the terminal.`,
      );
      await refreshConsole();
    } catch (error) {
      setConsoleError(
        error instanceof Error ? error.message : "Failed to block the subscriber.",
      );
    } finally {
      setConsoleBusy(null);
    }
  };

  const handleUnblock = async (email: string) => {
    if (!consoleCreds) return;
    setConsoleBusy(email);
    setConsoleError(null);
    try {
      await setSubscriberStatus({
        operatorEmail: consoleCreds.email,
        operatorPassphrase: consoleCreds.passphrase,
        email,
        status: "active",
      });
      setConsoleNotice(`${email} unblocked — the pass code works again.`);
      await refreshConsole();
    } catch (error) {
      setConsoleError(
        error instanceof Error ? error.message : "Failed to unblock the subscriber.",
      );
    } finally {
      setConsoleBusy(null);
    }
  };

  const handleConfirmPayment = async (paymentId: Id<"operatorMailbox">) => {
    if (!consoleCreds) return;
    setConsoleBusy(`confirm:${paymentId}`);
    setConsoleError(null);
    try {
      const res = await confirmPayment({
        operatorEmail: consoleCreds.email,
        operatorPassphrase: consoleCreds.passphrase,
        mailboxId: paymentId,
      });
      setConsoleNotice(
        `Payment confirmed — a unique pass code (${res.passCode}) was generated and emailed directly to the subscriber.`,
      );
      await refreshConsole();
    } catch (error) {
      setConsoleError(
        error instanceof Error ? error.message : "Failed to confirm the payment.",
      );
    } finally {
      setConsoleBusy(null);
    }
  };

  const handleRejectPayment = async (paymentId: Id<"operatorMailbox">) => {
    if (!consoleCreds) return;
    setConsoleBusy(`reject:${paymentId}`);
    setConsoleError(null);
    try {
      await rejectPayment({
        operatorEmail: consoleCreds.email,
        operatorPassphrase: consoleCreds.passphrase,
        mailboxId: paymentId,
      });
      setConsoleNotice(`Payment rejected — no pass code was issued.`);
      await refreshConsole();
    } catch (error) {
      setConsoleError(
        error instanceof Error ? error.message : "Failed to reject the payment.",
      );
    } finally {
      setConsoleBusy(null);
    }
  };

  const handleDeletePayment = async (paymentId: Id<"operatorMailbox">) => {
    if (!consoleCreds) return;
    setConsoleBusy(`delete:${paymentId}`);
    setConsoleError(null);
    try {
      await deletePayment({
        operatorEmail: consoleCreds.email,
        operatorPassphrase: consoleCreds.passphrase,
        mailboxId: paymentId,
      });
      setConsoleNotice(`Payment receipt deleted — the stored file was purged.`);
      await refreshConsole();
    } catch (error) {
      setConsoleError(
        error instanceof Error ? error.message : "Failed to delete the payment.",
      );
    } finally {
      setConsoleBusy(null);
    }
  };

  const handleNewCode = async () => {
    if (!manageTarget || !consoleCreds) return;
    setConsoleBusy(manageTarget.email);
    setConsoleError(null);
    try {
      const res = await regenerateSubscriberCode({
        operatorEmail: consoleCreds.email,
        operatorPassphrase: consoleCreds.passphrase,
        email: manageTarget.email,
      });
      setNewCodeResult(res.passCode);
      await refreshConsole();
    } catch (error) {
      setConsoleError(
        error instanceof Error
          ? error.message
          : "Failed to issue a new pass code.",
      );
    } finally {
      setConsoleBusy(null);
    }
  };

  /**
   * OPERATOR TRIGGER "send" — forwards the subscriber's stored unique pass
   * code DIRECTLY to their email, but ONLY while it has not expired (the
   * backend refuses expired codes). Blocked subscribers are refused too.
   */
  const handleSendCode = async (email: string) => {
    if (!consoleCreds) return;
    setConsoleBusy(`send:${email}`);
    setConsoleError(null);
    try {
      const res = await sendSubscriberCode({
        operatorEmail: consoleCreds.email,
        operatorPassphrase: consoleCreds.passphrase,
        email,
      });
      setConsoleNotice(
        res.delivered
          ? `Pass code forwarded directly to ${email}.`
          : `Pass code queued for ${email} — the mail channel is unreachable, the delivery is logged.`,
      );
      await refreshConsole();
    } catch (error) {
      setConsoleError(        error instanceof Error ? error.message : "Failed to send the pass code.",
      );
    } finally {
      setConsoleBusy(null);
    }
  };

  /** Change the daily live-trade limit for a subscriber (operator console). */
  const handleChangeLiveTradeLimit = async (email: string, limit: number) => {
    if (!consoleCreds) return;
    setConsoleBusy(`limit:${email}`);
    setConsoleError(null);
    setConsoleNotice(null);
    try {
      // listSubscribers returns emails but not _id — we use the email-based
      // query that listSubscribers uses, then patch by id.
      const rows = await convex.query(api.subscriptions.listSubscribers, {
        operatorEmail: consoleCreds.email,
        operatorPassphrase: consoleCreds.passphrase,
      });
      const row = rows?.find((r: any) => r.email === email);
      if (!row?._id) throw new Error('Subscriber not found.');
      await setLiveTradeLimit({ subscriberId: row._id, limit });
      setConsoleNotice(`Live trade limit for ${email} changed to ${limit}/day.`);
      setLiveLimitTarget(null);
      await refreshConsole();
    } catch (error) {
      setConsoleError(
        error instanceof Error ? error.message : 'Failed to change live trade limit.',
      );
    } finally {
      setConsoleBusy(null);
    }
  };

  const handleChangePlan = async (email: string, plan: string) => {
    if (!consoleCreds) return;
    setConsoleBusy(`plan:${email}`);
    setConsoleError(null);
    setConsoleNotice(null);
    try {
      await setSubscriptionPlan({
        operatorEmail: consoleCreds.email,
        operatorPassphrase: consoleCreds.passphrase,
        email,
        plan: plan as any,
      });
      const planLabel = plan === "free" ? "Free" : plan === "1month" ? "1 Month" : plan === "2month" ? "2 Months" : plan === "3month" ? "3 Months" : plan === "4month" ? "4 Months" : plan === "6month" ? "6 Months" : "1 Year";
      setConsoleNotice(`Subscription plan for ${email} set to ${planLabel}.`);
      setPlanTarget(null);
      await refreshConsole();
    } catch (error) {
      setConsoleError(
        error instanceof Error ? error.message : "Failed to change subscription plan.",
      );
    } finally {
      setConsoleBusy(null);
    }
  };


  /** BLOCK a registered sign-up email — it can no longer sign in. */
  const handleSignupBlock = async (email: string) => {
    if (!consoleCreds) return;
    setSignupBusy(email);
    setConsoleError(null);
    try {
      await setSignupStatus({
        operatorEmail: consoleCreds.email,
        operatorPassphrase: consoleCreds.passphrase,
        email,
        status: "blocked",
      });
      setConsoleNotice(`${email} blocked — it can no longer sign in on the auth page.`);
      await refreshConsole();
    } catch (error) {
      setConsoleError(
        error instanceof Error ? error.message : "Failed to block the sign-up email.",
      );
    } finally {
      setSignupBusy(null);
    }
  };

  /** UNBLOCK a registered sign-up email — sign-in works again. */
  const handleSignupUnblock = async (email: string) => {
    if (!consoleCreds) return;
    setSignupBusy(email);
    setConsoleError(null);
    try {
      await setSignupStatus({
        operatorEmail: consoleCreds.email,
        operatorPassphrase: consoleCreds.passphrase,
        email,
        status: "active",
      });
      setConsoleNotice(`${email} unblocked — sign-in works again.`);
      await refreshConsole();
    } catch (error) {
      setConsoleError(
        error instanceof Error ? error.message : "Failed to unblock the sign-up email.",
      );
    } finally {
      setSignupBusy(null);
    }
  };

  /** DELETE a registered sign-up email — account + auth rows are removed. */
  const handleSignupDelete = async (email: string) => {
    if (!consoleCreds) return;
    setSignupBusy(email);
    setConsoleError(null);
    try {
      await deleteSignup({
        operatorEmail: consoleCreds.email,
        operatorPassphrase: consoleCreds.passphrase,
        email,
      });
      setSignupConfirmDelete((prev) => {
        const next = { ...prev };
        delete next[email];
        return next;
      });
      setSignupPanel((prev) => {
        const next = { ...prev };
        delete next[email];
        return next;
      });
      setConsoleNotice(`${email} deleted — the account and its auth links are gone.`);
      await refreshConsole();
    } catch (error) {
      setConsoleError(
        error instanceof Error ? error.message : "Failed to delete the sign-up email.",
      );
    } finally {
      setSignupBusy(null);
    }
  };

  /** CHANGE — set a new preferred password for a sign-up email. */
  const handleSignupChange = async (email: string, newPassword: string) => {
    if (!consoleCreds) return;
    setSignupBusy(email);
    setConsoleError(null);
    try {
      await changeSignupPassword({
        operatorEmail: consoleCreds.email,
        operatorPassphrase: consoleCreds.passphrase,
        email,
        newPassword,
      });
      setSignupPanel((prev) => {
        const next = { ...prev };
        delete next[email];
        return next;
      });
      setConsoleNotice(`${email} — password changed (hashed in the backend).`);
      await refreshConsole();
    } catch (error) {
      setConsoleError(
        error instanceof Error ? error.message : "Failed to change the password.",
      );
    } finally {
      setSignupBusy(null);
    }
  };

  /** UPDATE — change the email address of a sign-up account. */
  const handleSignupUpdate = async (email: string, newEmail: string) => {
    if (!consoleCreds) return;
    setSignupBusy(email);
    setConsoleError(null);
    try {
      await updateSignupEmail({
        operatorEmail: consoleCreds.email,
        operatorPassphrase: consoleCreds.passphrase,
        email,
        newEmail,
      });
      setSignupPanel((prev) => {
        const next = { ...prev };
        delete next[email];
        return next;
      });
      setConsoleNotice(`${email} updated to ${newEmail.trim().toLowerCase()} — the new address resolves to the same account.`);
      await refreshConsole();
    } catch (error) {
      setConsoleError(
        error instanceof Error ? error.message : "Failed to update the email.",
      );
    } finally {
      setSignupBusy(null);
    }
  };

  /** Make the hidden operator email visible — a code is emailed to it. */
  const handleRequestEmailCode = async () => {
    if (!consoleCreds) return;
    setEmailBusy(true);
    setEmailError(null);
    setEmailNotice(null);
    try {
      await requestOperatorEmailCode();
      setEmailView("code");
      setEmailCodeInput("");
      setEmailNotice(
        "A reveal code was emailed to the hidden operator email — it expires in 5 minutes.",
      );
    } catch (error) {
      setEmailError(
        error instanceof Error ? error.message : "Failed to send the reveal code.",
      );
    } finally {
      setEmailBusy(false);
    }
  };

  /** Verify the emailed code → the email becomes VISIBLE BUT UNCHANGEABLE. */
  const handleVerifyEmailCode = async () => {
    if (!consoleCreds) return;
    setEmailBusy(true);
    setEmailError(null);
    try {
      const res = await verifyOperatorEmailCode({
        code: emailCodeInput.trim(),
        passphrase: consoleCreds.passphrase,
      });
      setRevealedEmail(res.email);
      setEmailVisibleUntil(res.visibleUntil);
      setEmailView("revealed");
      setEmailCodeInput("");
    } catch (error) {
      setEmailError(
        error instanceof Error ? error.message : "Invalid or expired reveal code.",
      );
    } finally {
      setEmailBusy(false);
    }
  };

  /** Commit the edited email — the window closes and the email is hidden again. */
  const handleUpdateEmail = async () => {
    if (!consoleCreds) return;
    setEmailBusy(true);
    setEmailError(null);
    try {
      await updateOperatorEmail({
        passphrase: consoleCreds.passphrase,
        newEmail: emailNewValue.trim(),
      });
      // The operator now authenticates with the NEW email.
      setConsoleCreds({
        email: emailNewValue.trim(),
        passphrase: consoleCreds.passphrase,
      });
      setOpEmail(emailNewValue.trim());
      setEmailView("hidden");
      setRevealedEmail(null);
      setEmailVisibleUntil(null);
      setEmailNewValue("");
      setEmailNotice("Operator email updated — it is hidden again until the next verified reveal.");
    } catch (error) {
      setEmailError(
        error instanceof Error
          ? error.message
          : "Failed to update the operator email.",
      );
    } finally {
      setEmailBusy(false);
    }
  };

  // While the email is revealed, tick every second so the "hides in…"
  // countdown stays live — when the window elapses the email is hidden again
  // ("if the time elapses it becomes hidden again").
  useEffect(() => {
    if (emailView !== "revealed" || emailVisibleUntil == null) return;
    const id = window.setInterval(() => {
      setNowTick(Date.now());
      if (Date.now() > emailVisibleUntil) {
        setEmailView("hidden");
        setRevealedEmail(null);
        setEmailVisibleUntil(null);
        setEmailError(null);
        setEmailNotice(
          "The reveal window elapsed — the operator email is hidden again.",
        );
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [emailView, emailVisibleUntil]);
  const hideInSecs =
    emailVisibleUntil != null
      ? Math.max(0, Math.ceil((emailVisibleUntil - nowTick) / 1000))
      : 0;

  /** SECONDARY email — request the reveal code (emailed to BOTH inboxes). */
  const handleRequestSecEmailCode = async () => {
    setSecEmailBusy(true);
    setSecEmailError(null);
    setSecEmailNotice(null);
    try {
      await requestSecondaryEmailCode();
      setSecEmailView("code");
      setSecEmailCodeInput("");
      setSecEmailNotice(
        "A reveal code was emailed to both operator inboxes — it expires in 5 minutes.",
      );
    } catch (error) {
      setSecEmailError(
        error instanceof Error ? error.message : "Failed to send the reveal code.",
      );
    } finally {
      setSecEmailBusy(false);
    }
  };

  /** SECONDARY email — verify the code → visible for a short window. */
  const handleVerifySecEmailCode = async () => {
    setSecEmailBusy(true);
    setSecEmailError(null);
    try {
      const res = await verifySecondaryEmailCode({
        code: secEmailCodeInput.trim(),
      });
      setRevealedSecEmail(res.email);
      setSecEmailVisibleUntil(res.visibleUntil);
      setSecEmailView("revealed");
      setSecEmailCodeInput("");
    } catch (error) {
      setSecEmailError(
        error instanceof Error ? error.message : "Invalid or expired reveal code.",
      );
    } finally {
      setSecEmailBusy(false);
    }
  };

  /** SECONDARY email — commit the new address (window closes + hides). */
  const handleUpdateSecEmail = async () => {
    setSecEmailBusy(true);
    setSecEmailError(null);
    try {
      await updateSecondaryEmail({ newEmail: secEmailNewValue.trim() });
      setSecEmailView("hidden");
      setRevealedSecEmail(null);
      setSecEmailVisibleUntil(null);
      setSecEmailNewValue("");
      setSecEmailNotice(
        "Secondary email updated — it is hidden again until the next verified reveal.",
      );
    } catch (error) {
      setSecEmailError(
        error instanceof Error ? error.message : "Failed to update the secondary email.",
      );
    } finally {
      setSecEmailBusy(false);
    }
  };

  // Secondary email countdown (same 1s tick as the primary email).
  useEffect(() => {
    if (secEmailView !== "revealed" || secEmailVisibleUntil == null) return;
    const id = window.setInterval(() => {
      setNowTick(Date.now());
      if (Date.now() > secEmailVisibleUntil) {
        setSecEmailView("hidden");
        setRevealedSecEmail(null);
        setSecEmailVisibleUntil(null);
        setSecEmailError(null);
        setSecEmailNotice(
          "The reveal window elapsed — the secondary email is hidden again.",
        );
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [secEmailView, secEmailVisibleUntil]);
  const secHideInSecs =
    secEmailVisibleUntil != null
      ? Math.max(0, Math.ceil((secEmailVisibleUntil - nowTick) / 1000))
      : 0;

  /** WHATSAPP — request the reveal code (emailed to BOTH inboxes). */
  const handleRequestWaCode = async () => {
    setWaBusy(true);
    setWaError(null);
    setWaNotice(null);
    try {
      await requestWhatsAppCode();
      setWaView("code");
      setWaCodeInput("");
      setWaNotice(
        "A WhatsApp reveal code was emailed to both operator inboxes — it expires in 5 minutes.",
      );
    } catch (error) {
      setWaError(
        error instanceof Error ? error.message : "Failed to send the reveal code.",
      );
    } finally {
      setWaBusy(false);
    }
  };

  /** WHATSAPP — verify the code → links visible + editable briefly. */
  const handleVerifyWaCode = async () => {
    setWaBusy(true);
    setWaError(null);
    try {
      const res = await verifyWhatsAppCode({ code: waCodeInput.trim() });
      setWaChannelUrl(res.channelUrl);
      setWaChannelFallback(res.channelUrlFallback);
      setWaChatUrl(res.chatUrl);
      setWaVisibleUntil(res.visibleUntil);
      setWaView("revealed");
      setWaCodeInput("");
    } catch (error) {
      setWaError(
        error instanceof Error ? error.message : "Invalid or expired reveal code.",
      );
    } finally {
      setWaBusy(false);
    }
  };

  /** WHATSAPP — save the edited links; window closes + re-encrypts. */
  const handleSaveWaLinks = async () => {
    setWaBusy(true);
    setWaError(null);
    try {
      await saveWhatsAppLinks({
        channelUrl: waChannelUrl.trim(),
        channelUrlFallback: waChannelFallback.trim(),
        chatUrl: waChatUrl.trim(),
      });
      setWaView("hidden");
      setWaVisibleUntil(null);
      setWaNotice(
        "WhatsApp links saved — re-encrypted in the backend and hidden again.",
      );
    } catch (error) {
      setWaError(
        error instanceof Error ? error.message : "Failed to save the WhatsApp links.",
      );
    } finally {
      setWaBusy(false);
    }
  };

  // WhatsApp reveal countdown — hides the editable links when it elapses.
  useEffect(() => {
    if (waView !== "revealed" || waVisibleUntil == null) return;
    const id = window.setInterval(() => {
      setNowTick(Date.now());
      if (Date.now() > waVisibleUntil) {
        setWaView("hidden");
        setWaVisibleUntil(null);
        setWaError(null);
        setWaNotice(
          "The WhatsApp reveal window elapsed — the links are hidden again.",
        );
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [waView, waVisibleUntil]);
  const waHideInSecs =
    waVisibleUntil != null
      ? Math.max(0, Math.ceil((waVisibleUntil - nowTick) / 1000))
      : 0;

  // Live search/filter over the loaded registry.
  const filteredRows = useMemo(() => {
    if (consoleRows === null) return null;
    const q = search.trim().toLowerCase();
    if (!q) return consoleRows;
    return consoleRows.filter(
      (r) =>
        r.email.toLowerCase().includes(q) || (r.passCode ?? "").includes(q),
    );
  }, [consoleRows, search]);

  // Route-reminder history — every unconfirmed-ticket nudge sent, newest
  // first, with the ticket + the per-broker delay that triggered it.
  const reminderRows = useMemo(
    () => (auditRows ?? []).filter((r) => r.kind === "route-reminder"),
    [auditRows],
  );

  /**
   * Downloadable CSV — the delivery audit log (or the route-reminder subset)
   * as a spreadsheet-ready .csv. Every row the console shows is exported
   * with the same fields, plus ISO timestamps for machine use.
   */
  const handleExportAuditCsv = (scope: "audit" | "reminders") => {
    const rows = scope === "reminders" ? reminderRows : auditRows ?? [];
    if (rows.length === 0) {
      setConsoleNotice("Nothing to export yet — the log is empty.");
      return;
    }
    const csv = toCsv(
      rows.map((entry) => ({
        time: new Date(entry.createdAt).toISOString(),
        type: auditKindLabel(entry.kind),
        recipient: entry.to,
        subject: entry.subject,
        body: entry.body,
        attachment: entry.attachmentName ?? "",
        delivered: entry.delivered ? "Yes" : "No",
        route: entry.route
          ? `${entry.route.brokerLabel} · ${entry.route.direction} ${entry.route.pair} · $${entry.route.amount.toFixed(2)} · delay ${entry.route.delayMinutesUsed}m`
          : "",
      })),
      [
        "time",
        "type",
        "recipient",
        "subject",
        "body",
        "attachment",
        "delivered",
        "route",
      ],
    );
    downloadCsvFile(
      `binary-ai-${scope === "reminders" ? "route-reminders" : "audit-log"}-${csvTimestamp()}.csv`,
      csv,
    );
    setConsoleNotice(
      `${scope === "reminders" ? "Route reminders" : "Audit log"} exported — ${rows.length} entr${rows.length === 1 ? "y" : "ies"} downloaded as CSV.`,
    );
  };


  /**
   * Downloadable CSV — the subscriber registry as a spreadsheet-ready .csv.
   * Exports every subscriber row with email, status, pass code, expiry, etc.
   */
  const handleExportSubscribersCsv = () => {
    const rows = consoleRows ?? [];
    if (rows.length === 0) {
      setConsoleNotice("No subscribers to export yet — the registry is empty.");
      return;
    }
    const csv = toCsv(
      rows.map((row) => ({
        email: row.email,
        status: row.status,
        blockedReason: row.blockedReason ?? "",
        subscribedAt: new Date(row.subscribedAt).toISOString(),
        passCode: row.passCode ?? "",
        expiresAt: new Date(row.expiresAt).toISOString(),
        expired: row.expired ? "Yes" : "No",
        used: row.used ? "Yes" : "No",
        usedAt: row.usedAt ? new Date(row.usedAt).toISOString() : "",
      })),
      [
        "email",
        "status",
        "blockedReason",
        "subscribedAt",
        "passCode",
        "expiresAt",
        "expired",
        "used",
        "usedAt",
      ],
    );
    downloadCsvFile(
      `binary-ai-subscribers-${csvTimestamp()}.csv`,
      csv,
    );
    setConsoleNotice(
      `Subscriber registry exported — ${rows.length} subscriber${rows.length === 1 ? "" : "s"} downloaded as CSV.`,
    );
  };
  return (
    <Card
      className={cn(
        "relative overflow-hidden border-border/70",
        className,
      )}
    >
      <div className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-amber-400 via-rose-400 to-violet-500" />
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-amber-300 to-rose-500 text-[#1a1405] shadow-lg shadow-rose-500/20">
            <UserCog className="size-5" />
          </div>
          <div>
            <CardTitle className="text-lg">Terminal Operator Console</CardTitle>
            <CardDescription className="mt-0.5">
              Block, unblock or issue new pass codes for any subscriber — every
              code is stored in the backend, every action is verified
              server-side, and affected subscribers are notified by email.
              Codes expire 72 hours after issue; a full delivery audit log is
              included below.
            </CardDescription>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => loadConsole()}
          disabled={
            consoleLoading ||
            (!consoleCreds && (!opEmail.trim() || !opPassphrase))
          }
        >
          {consoleLoading ? (
            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
          )}
          {consoleRows ? "Refresh registry" : "Load subscribers"}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {/* Operator credentials (verified server-side per action) */}
        <div className="grid gap-2 rounded-lg border border-border/60 bg-muted/30 p-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <div className="space-y-1">
            <Label htmlFor="console-email" className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Operator email
            </Label>
            <div className="relative">
              <KeyRound className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
              <Input
                id="console-email"
                type="email"
                placeholder="Operator email"
                className="pl-9"
                value={opEmail}
                onChange={(e) => setOpEmail(e.target.value)}
                autoComplete="username"
                disabled={consoleLoading}
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="console-passphrase" className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Passphrase
            </Label>
            <div className="relative">
              <Lock className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
              <Input
                id="console-passphrase"
                type="password"
                placeholder="Operator passphrase"
                className="pl-9"
                value={opPassphrase}
                onChange={(e) => setOpPassphrase(e.target.value)}
                autoComplete="current-password"
                disabled={consoleLoading}
              />
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => loadConsole()}
            disabled={
              consoleLoading ||
              (!consoleCreds && (!opEmail.trim() || !opPassphrase))
            }
          >
            {consoleLoading ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <ShieldCheck className="mr-1.5 h-3.5 w-3.5" />
            )}
            Verify & load
          </Button>
        </div>

        {consoleError && (
          <div className="flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            {consoleError}
          </div>
        )}
        {consoleNotice && (
          <div className="flex items-start gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-400">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            {consoleNotice}
          </div>
        )}

        {consoleRows === null ? (
          <div className="rounded-lg border border-dashed border-border/70 bg-muted/20 px-4 py-8 text-center">
            <ShieldCheck className="mx-auto mb-2 h-8 w-8 text-amber-400/70" />
            <p className="text-sm font-medium text-foreground">
              Subscriber registry locked
            </p>
            <p className="mx-auto mt-1 max-w-md text-xs leading-5 text-muted-foreground">
              Enter the terminal operator email + passphrase above, then click{" "}
              <span className="font-semibold text-foreground">
                Verify &amp; load
              </span>{" "}
              to list every stored pass code (with 72-hour expiry status) and
              the delivery audit log.
            </p>
          </div>
        ) : (
          <>
            {/* View toggle — registry vs delivery audit log (wraps on mobile) */}
            <div className="flex flex-wrap rounded-lg border border-border/60 bg-muted/30 p-0.5">
              <button
                type="button"
                onClick={() => setView("subscribers")}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  view === "subscribers"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <UserCog className="size-3.5" />
                Subscribers
              </button>
              <button
                type="button"
                onClick={() => setView("audit")}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  view === "audit"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <History className="size-3.5" />
                Audit log
              </button>
              <button
                type="button"
                onClick={() => setView("reminders")}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  view === "reminders"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Bell className="size-3.5" />
                Route reminders
              </button>
              <button
                type="button"
                onClick={() => setView("payments")}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  view === "payments"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <ReceiptText className="size-3.5" />
                Payment receipts
              </button>
              <button
                type="button"
                onClick={() => setView("ledgers")}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  view === "ledgers"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Wallet className="size-3.5" />
                Subscriber ledgers
              </button>
              <button
                type="button"
                onClick={() => setView("operator-email")}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  view === "operator-email"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Mail className="size-3.5" />
                Operator email
              </button>
              <button
                type="button"
                onClick={() => setView("whatsapp")}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  view === "whatsapp"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <MessageCircle className="size-3.5" />
                WhatsApp & email
              </button>
              <button
                type="button"
                onClick={() => setView("signups")}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  view === "signups"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <UserPlus className="size-3.5" />
                Sign-up emails
              </button>
            </div>

            {view === "signups" ? (
              signupRows === null || signupRows.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border/70 bg-muted/20 px-4 py-8 text-center">
                  <UserPlus className="mx-auto mb-2 h-8 w-8 text-muted-foreground/70" />
                  <p className="text-sm font-medium text-foreground">
                    No sign-up emails yet
                  </p>
                  <p className="mx-auto mt-1 max-w-md text-xs leading-5 text-muted-foreground">
                    Every email used to sign up freely on the auth page (no pass
                    codes) lands here — the operator can block / unblock /
                    delete / change / update each one. Any email used here can
                    also request a desktop app download.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[860px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-border/60 text-[11px] uppercase tracking-wider text-muted-foreground">
                        <th className="py-2 pr-3 font-semibold">Email</th>
                        <th className="py-2 pr-3 font-semibold">Status</th>
                        <th className="py-2 pr-3 font-semibold">Password</th>
                        <th className="py-2 pr-3 font-semibold">Registered</th>
                        <th className="py-2 font-semibold text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {signupRows.map((row) => {
                        const blocked = row.status === "blocked";
                        const busy = signupBusy === row.email;
                        const panel = signupPanel[row.email];
                        const confirmDel = signupConfirmDelete[row.email];
                        return (
                          <tr
                            key={row.email}
                            className="border-b border-border/40 align-top transition-colors hover:bg-muted/30"
                          >
                            <td className="max-w-[260px] py-2.5 pr-3">
                              <p className="truncate font-medium text-foreground">
                                {row.email}
                              </p>
                              <p className="text-[11px] text-muted-foreground">
                                Registered {formatTs(row.registeredAt)}
                              </p>
                            </td>
                            <td className="py-2.5 pr-3">
                              <Badge
                                className={
                                  blocked
                                    ? "border-red-500/30 bg-red-500/10 text-red-400"
                                    : "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                                }
                              >
                                {blocked ? (
                                  <Ban className="mr-1 size-3" />
                                ) : (
                                  <Check className="mr-1 size-3" />
                                )}
                                {blocked ? "Blocked" : "Active"}
                              </Badge>
                            </td>
                            <td className="py-2.5 pr-3">
                              {row.hasPassword ? (
                                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-emerald-300">
                                  <Lock className="size-2.5" />
                                  Hashed
                                </span>
                              ) : (
                                <span className="text-xs text-muted-foreground">
                                  none set
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 pr-3 text-xs text-muted-foreground">
                              {formatTs(row.registeredAt)}
                            </td>
                            <td className="py-2.5 text-right">
                              <div className="flex flex-wrap items-center justify-end gap-1.5">
                                {blocked ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => handleSignupUnblock(row.email)}
                                    disabled={busy}
                                  >
                                    {busy ? (
                                      <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <Unlock className="mr-1 h-3.5 w-3.5" />
                                    )}
                                    Unblock
                                  </Button>
                                ) : (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="text-red-500 hover:text-red-400"
                                    onClick={() => handleSignupBlock(row.email)}
                                    disabled={busy}
                                  >
                                    <Ban className="mr-1 h-3.5 w-3.5" />
                                    Block
                                  </Button>
                                )}
                                {panel ? (
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <Input
                                      className="h-8 w-44 bg-background text-xs"
                                      placeholder={
                                        panel.mode === "change"
                                          ? "New password"
                                          : "New email address"
                                      }
                                      type={panel.mode === "change" ? "password" : "email"}
                                      value={panel.value}
                                      onChange={(e) =>
                                        setSignupPanel((prev) => ({
                                          ...prev,
                                          [row.email]: {
                                            ...panel,
                                            value: e.target.value,
                                          },
                                        }))
                                      }
                                    />
                                    <Button
                                      type="button"
                                      size="sm"
                                      className="h-8 gap-1 rounded-md px-2 text-[11px]"
                                      disabled={
                                        busy || !panel.value.trim()
                                      }
                                      onClick={() =>
                                        panel.mode === "change"
                                          ? handleSignupChange(row.email, panel.value)
                                          : handleSignupUpdate(row.email, panel.value)
                                      }
                                    >
                                      {busy ? (
                                        <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                                      ) : (
                                        <Check className="mr-1 h-3.5 w-3.5" />
                                      )}
                                      Apply
                                    </Button>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      className="h-8 gap-1 rounded-md px-2 text-[11px]"
                                      disabled={busy}
                                      onClick={() =>
                                        setSignupPanel((prev) => {
                                          const next = { ...prev };
                                          delete next[row.email];
                                          return next;
                                        })
                                      }
                                    >
                                      cancel
                                    </Button>
                                  </div>
                                ) : (
                                  <>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      title="Set a new password for this sign-up email (hashed in the backend)"
                                      onClick={() =>
                                        setSignupPanel((prev) => ({
                                          ...prev,
                                          [row.email]: { mode: "change", value: "" },
                                        }))
                                      }
                                      disabled={busy}
                                    >
                                      <Pencil className="mr-1 h-3.5 w-3.5" />
                                      Change
                                    </Button>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      title="Change the email address of this account"
                                      onClick={() =>
                                        setSignupPanel((prev) => ({
                                          ...prev,
                                          [row.email]: { mode: "update", value: "" },
                                        }))
                                      }
                                      disabled={busy}
                                    >
                                      <Mail className="mr-1 h-3.5 w-3.5" />
                                      Update
                                    </Button>
                                  </>
                                )}
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="text-red-500 hover:text-red-400"
                                  disabled={busy}
                                  onClick={() => {
                                    if (confirmDel) {
                                      void handleSignupDelete(row.email);
                                    } else {
                                      setSignupConfirmDelete((prev) => ({
                                        ...prev,
                                        [row.email]: true,
                                      }));
                                      window.setTimeout(() => {
                                        setSignupConfirmDelete((prev) => {
                                          const next = { ...prev };
                                          delete next[row.email];
                                          return next;
                                        });
                                      }, 3000);
                                    }
                                  }}
                                >
                                  {confirmDel ? (
                                    <>
                                      <ShieldAlert className="mr-1 h-3.5 w-3.5" />
                                      Confirm?
                                    </>
                                  ) : (
                                    <>
                                      <Trash2 className="mr-1 h-3.5 w-3.5" />
                                      Delete
                                    </>
                                  )}
                                </Button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )
            ) : view === "subscribers" ? (
              <>
                {/* Subscribers header bar with CSV export + delivery method selector */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="relative min-w-[200px] flex-1">
                    <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                    <Input
                      aria-label="Search subscribers"
                      placeholder="Search by email or pass code…"
                      className="pl-9"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      aria-label="Delivery method for incoming messages"
                      className="h-9 rounded-md border border-border/60 bg-background px-2 text-xs text-foreground"
                      value={deliveryMethod}
                      onChange={(e) => setDeliveryMethod(e.target.value as typeof deliveryMethod)}
                    >
                      <option value="all">All (emails + WhatsApp)</option>
                      <option value="primary">Primary email only</option>
                      <option value="secondary">Secondary email only</option>
                      <option value="whatsapp">WhatsApp only</option>
                    </select>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleExportSubscribersCsv}
                      disabled={!consoleRows || consoleRows.length === 0}
                    >
                      <Download className="mr-1 h-3.5 w-3.5" />
                      Download CSV
                    </Button>
                  </div>
                </div>

                {filteredRows === null ? null : filteredRows.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border/70 bg-muted/20 px-4 py-8 text-center">
                    <p className="text-sm font-medium text-foreground">
                      {consoleRows.length === 0
                        ? "No subscribers yet"
                        : "No subscribers match your search"}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {consoleRows.length === 0
                        ? "New subscription requests (with their pass codes) will appear here automatically."
                        : "Try a different email or pass code."}
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[800px] text-left text-sm">
                      <thead>
                        <tr className="border-b border-border/60 text-[11px] uppercase tracking-wider text-muted-foreground">
                          <th className="py-2 pr-3 font-semibold">Subscriber</th>
                          <th className="py-2 pr-3 font-semibold">Status</th>
                          <th className="py-2 pr-3 font-semibold">Pass code</th>
                          <th className="py-2 pr-3 font-semibold">Permit code</th>
                          <th className="py-2 pr-3 font-semibold">Expiry</th>
                          <th className="py-2 pr-3 font-semibold">Live Trades</th>
                          <th className="py-2 pr-3 font-semibold">Subscription</th>
                          <th className="py-2 font-semibold text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredRows.map((row) => {
                          const blocked = row.status === "blocked";
                          const busy = consoleBusy === row.email;
                          const sendBusy = consoleBusy === `send:${row.email}`;
                          return (
                            <tr
                              key={row.email}
                              className="border-b border-border/40 transition-colors hover:bg-muted/30"
                            >
                              <td className="py-2.5 pr-3">
                                <p className="font-medium text-foreground">
                                  {row.email}
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  Subscribed {formatTs(row.subscribedAt)}
                                </p>
                                {blocked && row.blockedReason && (
                                  <p className="mt-0.5 max-w-[260px] text-[11px] leading-4 text-red-400/90">
                                    {row.blockedReason}
                                  </p>
                                )}
                              </td>
                              <td className="py-2.5 pr-3">
                                <Badge
                                  className={
                                    blocked
                                      ? "border-red-500/30 bg-red-500/10 text-red-400"
                                      : "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                                  }
                                >
                                  {blocked ? (
                                    <Ban className="mr-1 size-3" />
                                  ) : (
                                    <Check className="mr-1 size-3" />
                                  )}
                                  {blocked ? "Blocked" : "Active"}
                                </Badge>
                                {row.used && !blocked && (
                                  <p
                                    data-testid={`used-${row.email}`}
                                    className="mt-1 inline-flex items-center gap-1 rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-violet-300"
                                    title="This pass code was used to unlock the landing page — it has become active and can never be regenerated."
                                  >
                                    <CheckCircle2 className="size-2.5" />
                                    Used · active
                                  </p>
                                )}
                              </td>
                              <td className="py-2.5 pr-3">
                                <span className="font-mono text-xs tracking-[0.2em] text-foreground">
                                  {row.passCode ?? "—"}
                                </span>
                              </td>
                              <td className="py-2.5 pr-3">
                                <span className="font-mono text-xs tracking-[0.2em] text-foreground">
                                  {row.permitCode ?? "—"}
                                </span>
                                {row.permitCodeUsed && (
                                  <p className="mt-0.5 text-[9px] font-bold uppercase tracking-wider text-violet-300">
                                    Used · active
                                  </p>
                                )}
                                {row.permitCodeExpiresAt && row.permitCode && (
                                  <p className="text-[9px] text-muted-foreground">
                                    Exp: {formatTs(row.permitCodeExpiresAt)}
                                  </p>
                                )}
                              </td>
                              <td className="py-2.5 pr-3">
                                {row.expired ? (
                                  <Badge className="border-red-500/30 bg-red-500/10 text-red-400">
                                    <Clock3 className="mr-1 size-3" />
                                    Expired
                                  </Badge>
                                ) : (
                                  <span className="text-xs text-muted-foreground">
                                    {formatTs(row.expiresAt)}
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 pr-3">
                                <div className="flex flex-col gap-1">
                                  <span className="text-xs font-medium text-foreground">
                                    {row.liveTradesUsedToday ?? 0} / {row.liveTradeLimitPerDay ?? 10}
                                  </span>
                                  <span className="text-[9px] text-muted-foreground">today</span>
                                  <span className="text-[9px] text-muted-foreground">
                                    Reset: {row.liveTradesResetDate ?? "—"}
                                  </span>
                                </div>
                              </td>
                              {/* Subscription plan */}
                              <td className="py-2.5 pr-3">
                                <div className="flex flex-col gap-1">
                                  <span className={`text-xs font-medium ${
                                    row.subscriptionPlan && row.subscriptionPlan !== "free" && row.subscriptionExpiryAt && row.subscriptionExpiryAt < Date.now()
                                      ? "text-red-400"
                                      : "text-foreground"
                                  }`}>
                                    {row.subscriptionPlan === "free" || !row.subscriptionPlan ? "Free" : row.subscriptionPlan === "1month" ? "1 Month" : row.subscriptionPlan === "2month" ? "2 Months" : row.subscriptionPlan === "3month" ? "3 Months" : row.subscriptionPlan === "4month" ? "4 Months" : row.subscriptionPlan === "6month" ? "6 Months" : "1 Year"}
                                  </span>
                                  {row.subscriptionPlan && row.subscriptionPlan !== "free" && row.subscriptionExpiryAt && (
                                    <span className={`text-[9px] ${row.subscriptionExpiryAt < Date.now() ? "text-red-400" : "text-muted-foreground"}`}>
                                      {row.subscriptionExpiryAt < Date.now() ? "Expired" : `Until ${formatTs(row.subscriptionExpiryAt)}`}
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    className="text-[9px] text-amber-400 underline hover:text-amber-300"
                                    onClick={() => {
                                      setPlanTarget(planTarget === row.email ? null : row.email);
                                      setPlanValue(row.subscriptionPlan ?? "free");
                                    }}
                                  >
                                    {planTarget === row.email ? "Cancel" : "Set plan"}
                                  </button>
                                  {planTarget === row.email && (
                                    <div className="mt-1 flex flex-col gap-1.5 rounded border border-border/60 bg-muted/30 p-2">
                                      <select
                                        className="h-7 rounded border border-border bg-background px-2 text-xs text-foreground"
                                        value={planValue}
                                        onChange={(e) => setPlanValue(e.target.value)}
                                      >
                                        <option value="free">Free (unlimited)</option>
                                        <option value="1month">1 Month</option>
                                        <option value="2month">2 Months</option>
                                        <option value="3month">3 Months</option>
                                        <option value="4month">4 Months</option>
                                        <option value="6month">6 Months</option>
                                        <option value="1year">1 Year</option>
                                      </select>
                                      <div className="flex gap-1.5">
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="outline"
                                          className="h-7 flex-1 text-xs"
                                          onClick={() => handleChangePlan(row.email, planValue)}
                                          disabled={busy}
                                        >
                                          Save
                                        </Button>
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="ghost"
                                          className="h-7 text-xs"
                                          onClick={() => setPlanTarget(null)}
                                        >
                                          Cancel
                                        </Button>
                                      </div>
                                      <span className="text-[8px] text-muted-foreground/70">
                                        {planValue === "free" ? "No expiry — unlimited access" : `Expires ${planValue === "1month" ? "in 30 days" : planValue === "2month" ? "in 60 days" : planValue === "3month" ? "in 90 days" : planValue === "4month" ? "in 120 days" : planValue === "6month" ? "in 180 days" : "in 365 days"} from assignment`}
                                      </span>
                                    </div>
                                  )}
                                </div>
                              </td>
                              <td className="py-2.5 text-right">
                                <div className="flex items-center justify-end gap-1.5">
                                  {blocked ? (
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      onClick={() => handleUnblock(row.email)}
                                      disabled={busy}
                                    >
                                      {busy ? (
                                        <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                                      ) : (
                                        <Unlock className="mr-1 h-3.5 w-3.5" />
                                      )}
                                      Unblock
                                    </Button>
                                  ) : (
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      className="text-red-500 hover:text-red-400"
                                      onClick={() => {
                                        setBlockReason("");
                                        setNewCodeResult(null);
                                        setManageTarget({
                                          email: row.email,
                                          action: "block",
                                        });
                                      }}
                                      disabled={busy}
                                    >
                                      <Ban className="mr-1 h-3.5 w-3.5" />
                                      Block
                                    </Button>
                                  )}
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => {
                                      setBlockReason("");
                                      setNewCodeResult(null);
                                      setManageTarget({
                                        email: row.email,
                                        action: "newcode",
                                      });
                                    }}
                                    disabled={busy}
                                  >
                                    <RefreshCw className="mr-1 h-3.5 w-3.5" />
                                    New code
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    data-testid={`send-code-${row.email}`}
                                    title="Forward the stored pass code directly to the subscriber's email — only while it has not expired"
                                    onClick={() => handleSendCode(row.email)}
                                    disabled={busy || sendBusy || row.expired}
                                  >
                                    {sendBusy ? (
                                      <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <Send className="mr-1 h-3.5 w-3.5" />
                                    )}
                                    Send
                                  </Button>
                                  {/* Permit code actions */}
                                  {row.permitCode && (
                                    <>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        title="Issue a new permit code for this subscriber"
                                        onClick={async () => {
                                          if (!consoleCreds) return;
                                          setConsoleBusy(row.email);
                                          try {
                                            await changePermitCode({
                                              operatorEmail: consoleCreds.email,
                                              operatorPassphrase: consoleCreds.passphrase,
                                              email: row.email,
                                            });
                                            setConsoleNotice(`Permit code regenerated for ${row.email}.`);
                                            void (consoleCreds && loadConsole(consoleCreds, { preserveNotice: true }));
                                          } catch (e) {
                                            setConsoleError(e instanceof Error ? e.message : 'Failed to change permit code.');
                                          } finally {
                                            setConsoleBusy(null);
                                          }
                                        }}
                                        disabled={busy}
                                      >
                                        <RefreshCw className="mr-1 h-3.5 w-3.5" />
                                        P-Code
                                      </Button>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        title="Send the permit code to the subscriber's email"
                                        onClick={async () => {
                                          if (!consoleCreds) return;
                                          setConsoleBusy(`send:${row.email}`);
                                          try {
                                            await sendPermitCode({
                                              operatorEmail: consoleCreds.email,
                                              operatorPassphrase: consoleCreds.passphrase,
                                              email: row.email,
                                            });
                                            setConsoleNotice(`Permit code sent to ${row.email}.`);
                                          } catch (e) {
                                            setConsoleError(e instanceof Error ? e.message : 'Failed to send permit code.');
                                          } finally {
                                            setConsoleBusy(null);
                                          }
                                        }}
                                        disabled={busy}
                                      >
                                        <Send className="mr-1 h-3.5 w-3.5" />
                                        Send PC
                                      </Button>
                                    </>
                                  )}
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    title="Change daily live feed trade limit"
                                    onClick={() => {
                                      setLiveLimitTarget(liveLimitTarget === row.email ? null : row.email);
                                      setLiveLimitValue(String(row.liveTradeLimitPerDay ?? 10));
                                    }}
                                    disabled={busy}
                                  >
                                    <Settings2 className="mr-1 h-3.5 w-3.5" />
                                    Limit
                                  </Button>
                                </div>
                                {liveLimitTarget === row.email && (
                                  <div className="mt-2 flex items-center gap-2 rounded border border-border/60 bg-muted/30 p-2">
                                    <Input
                                      type="number"
                                      min={0}
                                      className="h-7 w-20 text-xs"
                                      value={liveLimitValue}
                                      onChange={(e) => setLiveLimitValue(e.target.value)}
                                      placeholder="10"
                                    />
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className="h-7 text-xs"
                                      onClick={() => handleChangeLiveTradeLimit(row.email, parseInt(liveLimitValue, 10) || 10)}
                                      disabled={busy}
                                    >
                                      Save
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      className="h-7 text-xs"
                                      onClick={() => setLiveLimitTarget(null)}
                                    >
                                      Cancel
                                    </Button>
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                </table>
              </div>
            )}
              </>
            ) : view === "whatsapp" ? (
              <div className="flex flex-col gap-4">
                {/* SECONDARY operator email — same hidden/reveal/change/update
                    lifecycle as the primary email, all code-gated. Every
                    outbound message is also delivered to this inbox. */}
                <div className="rounded-lg border border-border/60 bg-muted/20 p-4">
                  <div className="flex items-start gap-3">
                    <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-amber-400">
                      <Mail className="size-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold text-foreground">
                        Secondary operator email
                      </p>
                      <p className="mt-1 text-xs leading-5 text-muted-foreground">
                        The alternative operator inbox — every subscription
                        message, pass code, activation password and alert is
                        delivered to this address AND the primary email AND the
                        WhatsApp chat link simultaneously. Hidden + encrypted;
                        a code emailed to both inboxes makes it visible +
                        changeable for a short window.
                      </p>
                    </div>
                  </div>

                  {secEmailView === "hidden" && (
                    <div className="mt-4 flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleRequestSecEmailCode}
                        disabled={secEmailBusy || !consoleCreds}
                      >
                        {secEmailBusy ? (
                          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Eye className="mr-1.5 h-3.5 w-3.5" />
                        )}
                        Make secondary email visible
                      </Button>
                    </div>
                  )}

                  {secEmailView === "code" && (
                    <div className="mt-4 space-y-2">
                      <div className="flex items-center gap-2">
                        <Input
                          aria-label="Secondary email reveal code"
                          placeholder="6-digit reveal code"
                          inputMode="numeric"
                          maxLength={6}
                          className="max-w-[180px] font-mono tracking-widest"
                          value={secEmailCodeInput}
                          onChange={(e) => setSecEmailCodeInput(e.target.value)}
                          disabled={secEmailBusy}
                        />
                        <Button
                          type="button"
                          size="sm"
                          onClick={handleVerifySecEmailCode}
                          disabled={
                            secEmailBusy || secEmailCodeInput.trim().length !== 6
                          }
                        >
                          {secEmailBusy ? (
                            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Eye className="mr-1.5 h-3.5 w-3.5" />
                          )}
                          Reveal
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setSecEmailView("hidden");
                            setSecEmailCodeInput("");
                            setSecEmailError(null);
                          }}
                          disabled={secEmailBusy}
                        >
                          Cancel
                        </Button>
                      </div>
                      <p className="text-[10px] text-muted-foreground/70">
                        The code expires in 5 minutes. Once verified, the email
                        stays visible for a short window and then hides again.
                      </p>
                    </div>
                  )}

                  {secEmailView === "revealed" && (
                    <div className="mt-4 space-y-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-md border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-sm font-bold text-foreground">
                          {revealedSecEmail ?? "—"}
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                          <Clock3 className="size-3" />
                          hides in {secHideInSecs}s
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setSecEmailNewValue(revealedSecEmail ?? "");
                            setSecEmailView("editing");
                          }}
                          disabled={secEmailBusy}
                        >
                          <Pencil className="mr-1.5 h-3.5 w-3.5" />
                          Change email
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setSecEmailView("hidden");
                            setRevealedSecEmail(null);
                            setSecEmailVisibleUntil(null);
                          }}
                          disabled={secEmailBusy}
                        >
                          Hide now
                        </Button>
                      </div>
                    </div>
                  )}

                  {secEmailView === "editing" && (
                    <div className="mt-4 space-y-2">
                      <div className="flex max-w-md items-center gap-2">
                        <Input
                          aria-label="New secondary operator email"
                          type="email"
                          placeholder="new-secondary@operator.com"
                          value={secEmailNewValue}
                          onChange={(e) => setSecEmailNewValue(e.target.value)}
                          disabled={secEmailBusy}
                        />
                        <Button
                          type="button"
                          size="sm"
                          onClick={handleUpdateSecEmail}
                          disabled={
                            secEmailBusy ||
                            !secEmailNewValue.trim() ||
                            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
                              secEmailNewValue.trim(),
                            )
                          }
                        >
                          {secEmailBusy ? (
                            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Save className="mr-1.5 h-3.5 w-3.5" />
                          )}
                          Update
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setSecEmailView("revealed");
                            setSecEmailNewValue("");
                          }}
                          disabled={secEmailBusy}
                        >
                          Cancel
                        </Button>
                      </div>
                      <p className="text-[10px] text-muted-foreground/70">
                        Updating hides the email again immediately — the new
                        address becomes the secondary operator inbox.
                      </p>
                    </div>
                  )}

                  {secEmailError && (
                    <p className="mt-3 text-xs text-red-400">{secEmailError}</p>
                  )}
                  {secEmailNotice && (
                    <p className="mt-3 flex items-center gap-1 text-xs text-emerald-400">
                      <CheckCircle2 className="size-3.5" />
                      {secEmailNotice}
                    </p>
                  )}
                </div>

                {/* WhatsApp — channel link (every-page logo), its fallback,
                    and the chat link that receives subscriber info + pass
                    codes + activation passwords. All encrypted at rest;
                    visible/editable only inside the code-gated window. */}
                <div className="rounded-lg border border-border/60 bg-muted/20 p-4">
                  <div className="flex items-start gap-3">
                    <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-400">
                      <MessageCircle className="size-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold text-foreground">
                        WhatsApp links
                      </p>
                      <p className="mt-1 text-xs leading-5 text-muted-foreground">
                        <b className="text-foreground">Channel</b> — the link
                        the WhatsApp logo on every page opens (fallback used
                        when it fails/expires). <b className="text-foreground">Chat</b> —
                        the encrypted link that receives every subscriber's
                        info + unique pass codes + desktop activation passwords
                        instantly. All three are encrypted at rest; a code
                        emailed to both operator inboxes makes them visible +
                        editable for a short window, then they re-encrypt.
                      </p>
                    </div>
                  </div>

                  {waView === "hidden" && (
                    <div className="mt-4 flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleRequestWaCode}
                        disabled={waBusy || !consoleCreds}
                      >
                        {waBusy ? (
                          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Eye className="mr-1.5 h-3.5 w-3.5" />
                        )}
                        Make WhatsApp links visible
                      </Button>
                    </div>
                  )}

                  {waView === "code" && (
                    <div className="mt-4 space-y-2">
                      <div className="flex items-center gap-2">
                        <Input
                          aria-label="WhatsApp reveal code"
                          placeholder="6-digit reveal code"
                          inputMode="numeric"
                          maxLength={6}
                          className="max-w-[180px] font-mono tracking-widest"
                          value={waCodeInput}
                          onChange={(e) => setWaCodeInput(e.target.value)}
                          disabled={waBusy}
                        />
                        <Button
                          type="button"
                          size="sm"
                          onClick={handleVerifyWaCode}
                          disabled={waBusy || waCodeInput.trim().length !== 6}
                        >
                          {waBusy ? (
                            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Eye className="mr-1.5 h-3.5 w-3.5" />
                          )}
                          Reveal
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setWaView("hidden");
                            setWaCodeInput("");
                            setWaError(null);
                          }}
                          disabled={waBusy}
                        >
                          Cancel
                        </Button>
                      </div>
                      <p className="text-[10px] text-muted-foreground/70">
                        The code expires in 5 minutes — then the links stay
                        visible + editable for a short window and re-encrypt.
                      </p>
                    </div>
                  )}

                  {waView === "revealed" && (
                    <div className="mt-4 space-y-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                          <Clock3 className="size-3" />
                          editable for {waHideInSecs}s
                        </span>
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2">
                        <div className="space-y-1">
                          <Label className="text-[10px] uppercase tracking-wider text-muted-foreground">
                            Channel URL (primary)
                          </Label>
                          <Input
                            type="url"
                            value={waChannelUrl}
                            onChange={(e) => setWaChannelUrl(e.target.value)}
                            disabled={waBusy}
                            placeholder="https://whatsapp.com/channel/…"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-[10px] uppercase tracking-wider text-muted-foreground">
                            Channel URL (fallback)
                          </Label>
                          <Input
                            type="url"
                            value={waChannelFallback}
                            onChange={(e) =>
                              setWaChannelFallback(e.target.value)
                            }
                            disabled={waBusy}
                            placeholder="https://web.whatsapp.com/channel/…"
                          />
                        </div>
                        <div className="space-y-1 sm:col-span-2">
                          <Label className="text-[10px] uppercase tracking-wider text-muted-foreground">
                            Chat link (receives subscriber info + codes)
                          </Label>
                          <Input
                            type="url"
                            value={waChatUrl}
                            onChange={(e) => setWaChatUrl(e.target.value)}
                            disabled={waBusy}
                            placeholder="https://wa.me/message/…"
                          />
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          onClick={handleSaveWaLinks}
                          disabled={
                            waBusy ||
                            !waChannelUrl.trim() ||
                            !waChannelFallback.trim() ||
                            !waChatUrl.trim()
                          }
                        >
                          {waBusy ? (
                            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Save className="mr-1.5 h-3.5 w-3.5" />
                          )}
                          Save links
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setWaView("hidden");
                            setWaVisibleUntil(null);
                          }}
                          disabled={waBusy}
                        >
                          Hide now
                        </Button>
                      </div>
                    </div>
                  )}

                  {waError && (
                    <p className="mt-3 text-xs text-red-400">{waError}</p>
                  )}
                  {waNotice && (
                    <p className="mt-3 flex items-center gap-1 text-xs text-emerald-400">
                      <CheckCircle2 className="size-3.5" />
                      {waNotice}
                    </p>
                  )}
                </div>
              </div>
            ) : view === "ledgers" ? (
              ledgerRows === null || ledgerRows.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border/70 bg-muted/20 px-4 py-8 text-center">
                  <ReceiptText className="mx-auto mb-2 h-8 w-8 text-emerald-400/70" />
                  <p className="text-sm font-medium text-foreground">
                    No subscriber ledgers yet
                  </p>
                  <p className="mx-auto mt-1 max-w-md text-xs leading-5 text-muted-foreground">
                    Every subscriber's real per-broker demo/live balances and
                    settled trade summary appears here — the operator sees all
                    ledgers, while each subscriber only ever sees their own on
                    the terminal page.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[900px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-border/60 text-[11px] uppercase tracking-wider text-muted-foreground">
                        <th className="py-2 pr-3 font-semibold">Subscriber</th>
                        <th className="py-2 pr-3 font-semibold">Balances</th>
                        <th className="py-2 pr-3 font-semibold">Trades</th>
                        <th className="py-2 pr-3 font-semibold">Win rate</th>
                        <th className="py-2 pr-3 font-semibold">Net P&L</th>
                        <th className="py-2 font-semibold">Last activity</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ledgerRows.map((row) => {
                        const winRate =
                          row.trades > 0
                            ? Math.round((row.wins / row.trades) * 100)
                            : 0;
                        return (
                          <tr
                            key={row.email}
                            className="border-b border-border/40 align-top transition-colors hover:bg-muted/30"
                          >
                            <td className="max-w-[240px] py-2.5 pr-3">
                              <p className="truncate font-medium text-foreground">
                                {row.email}
                              </p>
                              <p className="text-[11px] text-muted-foreground">
                                {row.status === "blocked" ? "blocked" : "active"}{" "}
                                · subscribed {formatTs(row.subscribedAt)}
                              </p>
                            </td>
                            <td className="py-2.5 pr-3">
                              {row.accounts.length === 0 ? (
                                <span className="text-xs text-muted-foreground">
                                  none
                                </span>
                              ) : (
                                <div className="space-y-0.5">
                                  {row.accounts.map((a, i) => (
                                    <p
                                      key={i}
                                      className="font-mono text-[11px] tabular-nums"
                                    >
                                      <span
                                        className={`font-extrabold uppercase tracking-wider ${
                                          a.accountType === "demo"
                                            ? "text-emerald-400"
                                            : "text-rose-400"
                                        }`}
                                      >
                                        {a.accountType}
                                      </span>{" "}
                                      <span className="text-muted-foreground">
                                        {a.brokerLabel} ·
                                      </span>{" "}
                                      <span className="text-foreground">
                                        ${a.balance.toLocaleString("en-US", {
                                          minimumFractionDigits: 2,
                                          maximumFractionDigits: 2,
                                        })}
                                      </span>
                                    </p>
                                  ))}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 pr-3 text-xs tabular-nums text-foreground">
                              {row.trades}
                            </td>
                            <td className="py-2.5 pr-3 text-xs tabular-nums text-foreground">
                              {row.trades > 0 ? `${winRate}%` : "—"}
                            </td>
                            <td className="py-2.5 pr-3">
                              <span
                                className={`font-mono text-xs font-extrabold tabular-nums ${
                                  row.net > 0
                                    ? "text-emerald-400"
                                    : row.net < 0
                                      ? "text-rose-400"
                                      : "text-muted-foreground"
                                }`}
                              >
                                {row.net > 0 ? "+" : ""}${
                                  row.net.toLocaleString("en-US", {
                                    minimumFractionDigits: 2,
                                    maximumFractionDigits: 2,
                                  })
                                }
                              </span>
                            </td>
                            <td className="whitespace-nowrap py-2.5 text-xs text-muted-foreground">
                              {row.lastActivityAt
                                ? formatTs(row.lastActivityAt)
                                : "never"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )
            ) : view === "payments" ? (
              paymentRows === null || paymentRows.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border/70 bg-muted/20 px-4 py-8 text-center">
                  <ReceiptText className="mx-auto mb-2 h-8 w-8 text-muted-foreground/70" />
                  <p className="text-sm font-medium text-foreground">
                    No payment receipts yet
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Every &quot;Send a passcode&quot; upload lands here for
                    review. Confirming issues a unique pass code and emails it
                    directly to the subscriber; rejecting never issues one;
                    deleting purges the stored receipt file.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[820px] text-left text-sm">
                    <thead>
                      <tr className="border-b border-border/60 text-[11px] uppercase tracking-wider text-muted-foreground">
                        <th className="py-2 pr-3 font-semibold">Submitted</th>
                        <th className="py-2 pr-3 font-semibold">Subscriber</th>
                        <th className="py-2 pr-3 font-semibold">Receipt file</th>
                        <th className="py-2 pr-3 font-semibold">Status</th>
                        <th className="py-2 font-semibold text-right">Review</th>
                      </tr>
                    </thead>
                    <tbody>
                      {paymentRows.map((payment) => {
                        const busy = consoleBusy !== null;
                        return (
                          <tr
                            key={payment.id}
                            className="border-b border-border/40 align-top transition-colors hover:bg-muted/30"
                          >
                            <td className="whitespace-nowrap py-2.5 pr-3 text-xs text-muted-foreground">
                              {formatTs(payment.createdAt)}
                            </td>
                            <td className="max-w-[240px] py-2.5 pr-3">
                              <p className="font-medium text-foreground">
                                {payment.subscriberEmail ?? "—"}
                              </p>
                              <p className="line-clamp-1 text-[11px] text-muted-foreground">
                                {payment.subject}
                              </p>
                            </td>
                            <td className="max-w-[200px] py-2.5 pr-3">
                              <span className="inline-flex items-center gap-1 text-xs text-foreground">
                                <Paperclip className="size-3 text-emerald-400" />
                                {payment.attachmentName ?? "receipt"}
                              </span>
                            </td>
                            <td className="py-2.5 pr-3">
                              <Badge
                                className={
                                  payment.paymentStatus === "confirmed"
                                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                                    : payment.paymentStatus === "rejected"
                                      ? "border-red-500/30 bg-red-500/10 text-red-400"
                                      : payment.paymentStatus === "deleted"
                                        ? "border-muted-foreground/30 bg-muted/40 text-muted-foreground"
                                        : "border-amber-500/30 bg-amber-500/10 text-amber-400"
                                }
                              >
                                {payment.paymentStatus === "pending" && (
                                  <Clock3 className="mr-1 size-3" />
                                )}
                                {payment.paymentStatus === "confirmed" && (
                                  <Check className="mr-1 size-3" />
                                )}
                                {payment.paymentStatus === "rejected" && (
                                  <XCircle className="mr-1 size-3" />
                                )}
                                {payment.paymentStatus === "deleted" && (
                                  <FileX2 className="mr-1 size-3" />
                                )}
                                {payment.paymentStatus}
                              </Badge>
                            </td>
                            <td className="py-2.5 text-right">
                              {payment.paymentStatus === "pending" ? (
                                <div className="flex items-center justify-end gap-1.5">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="text-emerald-500 hover:text-emerald-400"
                                    onClick={() =>
                                      handleConfirmPayment(payment.id)
                                    }
                                    disabled={busy}
                                  >
                                    <CheckCircle2 className="mr-1 h-3.5 w-3.5" />
                                    Confirm
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="text-red-500 hover:text-red-400"
                                    onClick={() =>
                                      handleRejectPayment(payment.id)
                                    }
                                    disabled={busy}
                                  >
                                    <XCircle className="mr-1 h-3.5 w-3.5" />
                                    Reject
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() =>
                                      handleDeletePayment(payment.id)
                                    }
                                    disabled={busy}
                                  >
                                    <FileX2 className="mr-1 h-3.5 w-3.5" />
                                    Delete
                                  </Button>
                                </div>
                              ) : (
                                <span className="text-xs text-muted-foreground">
                                  Reviewed{" "}
                                  {payment.paymentStatus === "confirmed"
                                    ? "— pass code issued + emailed"
                                    : "— no pass code issued"}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )
            ) : view === "operator-email" ? (
              <div className="rounded-lg border border-border/60 bg-muted/20 p-4">
                <div className="flex items-start gap-3">
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-amber-400">
                    <Mail className="size-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold text-foreground">
                      Hidden operator email
                    </p>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">
                      The terminal operator email is hidden and cryptographically
                      secured — nobody sees it. Click{" "}
                      <span className="font-semibold text-foreground">
                        Make visible
                      </span>{" "}
                      and a code is emailed to the stored address. Enter it here
                      to make the email{" "}
                      <span className="font-semibold text-foreground">
                        visible but unchangeable
                      </span>{" "}
                      for a short window — when it elapses the email is hidden
                      again. While visible, {" "}
                      <span className="font-semibold text-foreground">
                        Change
                      </span>{" "}
                      unlocks editing and{" "}
                      <span className="font-semibold text-foreground">
                        Update
                      </span>{" "}
                      commits the new address.
                    </p>
                  </div>
                </div>

                {emailView === "hidden" && (
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleRequestEmailCode}
                      disabled={emailBusy || !consoleCreds}
                    >
                      {emailBusy ? (
                        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Eye className="mr-1.5 h-3.5 w-3.5" />
                      )}
                      Make email visible
                    </Button>
                    <p className="text-[10px] text-muted-foreground/70">
                      {!consoleCreds
                        ? "Verify & load the console first."
                        : "A reveal code is emailed to the hidden operator email."}
                    </p>
                  </div>
                )}

                {emailView === "code" && (
                  <div className="mt-4 space-y-2">
                    <div className="flex items-center gap-2">
                      <Input
                        aria-label="Email reveal code"
                        placeholder="6-digit reveal code"
                        inputMode="numeric"
                        maxLength={6}
                        className="max-w-[180px] font-mono tracking-widest"
                        value={emailCodeInput}
                        onChange={(e) => setEmailCodeInput(e.target.value)}
                        disabled={emailBusy}
                      />
                      <Button
                        type="button"
                        size="sm"
                        onClick={handleVerifyEmailCode}
                        disabled={emailBusy || emailCodeInput.trim().length !== 6}
                      >
                        {emailBusy ? (
                          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Eye className="mr-1.5 h-3.5 w-3.5" />
                        )}
                        Reveal
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setEmailView("hidden");
                          setEmailCodeInput("");
                          setEmailError(null);
                        }}
                        disabled={emailBusy}
                      >
                        Cancel
                      </Button>
                    </div>
                    <p className="text-[10px] text-muted-foreground/70">
                      The code expires in 5 minutes. Once verified, the email
                      stays visible for a short window and then hides again.
                    </p>
                  </div>
                )}

                {emailView === "revealed" && (
                  <div className="mt-4 space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-sm font-bold text-foreground">
                        {revealedEmail ?? "—"}
                      </span>
                      <span
                        data-testid="email-reveal-countdown"
                        className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-300"
                      >
                        <Clock3 className="size-3" />
                        hides in {hideInSecs}s
                      </span>
                    </div>
                    <p className="text-[10px] text-muted-foreground/70">
                      Visible but <b>unchangeable</b> — the window closes on its
                      own. Click Change to edit it, then Update to commit.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setEmailNewValue(revealedEmail ?? "");
                          setEmailView("editing");
                        }}
                        disabled={emailBusy}
                      >
                        <Pencil className="mr-1.5 h-3.5 w-3.5" />
                        Change email
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setEmailView("hidden");
                          setRevealedEmail(null);
                          setEmailVisibleUntil(null);
                        }}
                        disabled={emailBusy}
                      >
                        Hide now
                      </Button>
                    </div>
                  </div>
                )}

                {emailView === "editing" && (
                  <div className="mt-4 space-y-2">
                    <div className="flex max-w-md items-center gap-2">
                      <Input
                        aria-label="New operator email"
                        type="email"
                        placeholder="new@operator.com"
                        value={emailNewValue}
                        onChange={(e) => setEmailNewValue(e.target.value)}
                        disabled={emailBusy}
                      />
                      <Button
                        type="button"
                        size="sm"
                        onClick={handleUpdateEmail}
                        disabled={
                          emailBusy ||
                          !emailNewValue.trim() ||
                          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
                            emailNewValue.trim(),
                          )
                        }
                      >
                        {emailBusy ? (
                          <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Save className="mr-1.5 h-3.5 w-3.5" />
                        )}
                        Update
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setEmailView("revealed");
                          setEmailNewValue("");
                        }}
                        disabled={emailBusy}
                      >
                        Cancel
                      </Button>
                    </div>
                    <p className="text-[10px] text-muted-foreground/70">
                      Updating makes the change effective immediately and hides
                      the email again — the new address becomes the registered
                      operator email.
                    </p>
                  </div>
                )}

                {emailError && (
                  <p className="mt-3 text-xs text-red-400">{emailError}</p>
                )}
                {emailNotice && (
                  <p className="mt-3 flex items-center gap-1 text-xs text-emerald-400">
                    <CheckCircle2 className="size-3.5" />
                    {emailNotice}
                  </p>
                )}
              </div>
            ) : view === "reminders" ? (
              reminderRows.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border/70 bg-muted/20 px-4 py-8 text-center">
                  <Bell className="mx-auto mb-2 h-8 w-8 text-muted-foreground/70" />
                  <p className="text-sm font-medium text-foreground">
                    No route reminders yet
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Every unconfirmed routed-ticket nudge — the broker, the
                    ticket, the per-broker delay that triggered it and its
                    delivery status — will appear here as the cron sends them.
                  </p>
                </div>
              ) : (
                <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] font-medium text-muted-foreground">
                    {reminderRows.length} reminder{reminderRows.length === 1 ? "" : "s"}{" "}
                    · newest first
                  </p>
                  <button
                    type="button"
                    onClick={() => handleExportAuditCsv("reminders")}
                    title="Download the route-reminder log as a CSV spreadsheet"
                    className="flex shrink-0 items-center gap-1.5 rounded-md border border-amber-400/30 bg-amber-400/10 px-2.5 py-1.5 text-[10px] font-extrabold uppercase tracking-wider text-amber-300 transition-colors hover:border-amber-400/60 hover:bg-amber-400/20"
                  >
                    <Download className="size-3" />
                    Download CSV
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table
                    data-testid="route-reminders-table"
                    className="w-full min-w-[760px] text-left text-sm"
                  >
                    <thead>
                      <tr className="border-b border-border/60 text-[11px] uppercase tracking-wider text-muted-foreground">
                        <th className="py-2 pr-3 font-semibold">Time</th>
                        <th className="py-2 pr-3 font-semibold">Ticket</th>
                        <th className="py-2 pr-3 font-semibold">Delay used</th>
                        <th className="py-2 pr-3 font-semibold">Recipient</th>
                        <th className="py-2 font-semibold text-right">Delivery</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reminderRows.map((entry) => {
                        const rt = entry.route;
                        return (
                          <tr
                            key={entry.id}
                            className="border-b border-border/40 align-top transition-colors hover:bg-muted/30"
                          >
                            <td className="whitespace-nowrap py-2.5 pr-3 text-xs text-muted-foreground">
                              {formatTs(entry.createdAt)}
                            </td>
                            <td className="max-w-[300px] py-2.5 pr-3">
                              {rt ? (
                                <>
                                  <p className="text-xs font-bold text-foreground">
                                    {rt.brokerLabel}
                                  </p>
                                  <p className="truncate text-[11px] text-muted-foreground">
                                    <span
                                      className={
                                        rt.direction === "BUY"
                                          ? "font-bold text-emerald-400"
                                          : "font-bold text-rose-400"
                                      }
                                    >
                                      {rt.direction}
                                    </span>{" "}
                                    {rt.pair} · ${rt.amount.toFixed(2)} · routed{" "}
                                    {formatTs(rt.routedAt)}
                                  </p>
                                </>
                              ) : (
                                <p className="text-xs text-muted-foreground">
                                  ticket no longer in history
                                </p>
                              )}
                            </td>
                            <td className="py-2.5 pr-3">
                              <Badge className="border-amber-500/30 bg-amber-500/10 text-amber-400">
                                <Clock3 className="mr-1 size-3" />
                                {rt ? `${rt.delayMinutesUsed}m` : "—"}
                              </Badge>
                            </td>
                            <td className="py-2.5 pr-3 text-xs text-foreground">
                              {entry.to}
                            </td>
                            <td className="py-2.5 text-right">
                              {entry.delivered ? (
                                <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
                                  <CheckCircle2 className="size-3.5" />
                                  Delivered
                                </span>
                              ) : (
                                <span
                                  className="inline-flex items-center gap-1 text-xs text-amber-400"
                                  title="Mail channel unavailable — logged for retry"
                                >
                                  <XCircle className="size-3.5" />
                                  Failed
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                </>
              )
            ) : auditRows === null ? null : auditRows.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border/70 bg-muted/20 px-4 py-8 text-center">
                <Inbox className="mx-auto mb-2 h-8 w-8 text-muted-foreground/70" />
                <p className="text-sm font-medium text-foreground">
                  No deliveries yet
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Subscription requests, block/unblock notices and regenerated
                  pass codes will appear here as they are sent.
                </p>
              </div>
            ) : (
              <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] font-medium text-muted-foreground">
                  {auditRows.length} entr{auditRows.length === 1 ? "y" : "ies"} ·
                  newest first
                </p>
                <button
                  type="button"
                  onClick={() => handleExportAuditCsv("audit")}
                  title="Download the full delivery audit log as a CSV spreadsheet"
                  className="flex shrink-0 items-center gap-1.5 rounded-md border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-1.5 text-[10px] font-extrabold uppercase tracking-wider text-emerald-300 transition-colors hover:border-emerald-400/60 hover:bg-emerald-400/20"
                >
                  <Download className="size-3" />
                  Download CSV
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-border/60 text-[11px] uppercase tracking-wider text-muted-foreground">
                      <th className="py-2 pr-3 font-semibold">Time</th>
                      <th className="py-2 pr-3 font-semibold">Type</th>
                      <th className="py-2 pr-3 font-semibold">Recipient</th>
                      <th className="py-2 pr-3 font-semibold">Subject / Body</th>
                      <th className="py-2 font-semibold text-right">Delivery</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditRows.map((entry) => (
                      <tr
                        key={entry.id}
                        className="border-b border-border/40 align-top transition-colors hover:bg-muted/30"
                      >
                        <td className="whitespace-nowrap py-2.5 pr-3 text-xs text-muted-foreground">
                          {formatTs(entry.createdAt)}
                        </td>
                        <td className="py-2.5 pr-3">
                          <Badge
                            className={
                              auditKindStyles[entry.kind] ??
                              "border-border/60 bg-muted/40 text-muted-foreground"
                            }
                          >
                            {auditKindLabel(entry.kind)}
                          </Badge>
                        </td>
                        <td className="py-2.5 pr-3 text-xs text-foreground">
                          {entry.to}
                        </td>
                        <td className="max-w-[320px] py-2.5 pr-3">
                          <p className="text-xs font-medium text-foreground">
                            {entry.subject}
                          </p>
                          {entry.attachmentName && (
                            <p className="mt-0.5 flex items-center gap-1 text-[11px] text-emerald-400/90">
                              <Paperclip className="size-3" />
                              {entry.attachmentName}
                            </p>
                          )}
                          {/* Route reminders show their ticket + delay inline. */}
                          {entry.route && (
                            <p className="mt-0.5 text-[11px] font-bold text-amber-300/90">
                              {entry.route.brokerLabel} · {entry.route.direction}{" "}
                              {entry.route.pair} · ${entry.route.amount.toFixed(2)}{" "}
                              · reminded after {entry.route.delayMinutesUsed}m
                            </p>
                          )}
                          <p className="line-clamp-2 text-[11px] leading-4 text-muted-foreground">
                            {entry.body}
                          </p>
                        </td>
                        <td className="py-2.5 text-right">
                          {entry.delivered ? (
                            <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
                              <CheckCircle2 className="size-3.5" />
                              Delivered
                            </span>
                          ) : (
                            <span
                              className="inline-flex items-center gap-1 text-xs text-amber-400"
                              title="Mail channel unavailable — logged for retry"
                            >
                              <XCircle className="size-3.5" />
                              Failed
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              </>
            )}
          </>
        )}
      </CardContent>

      {/* Block / new pass code dialog */}
      <Dialog
        open={manageTarget !== null}
        onOpenChange={(open) => !open && closeManage()}
      >
        <DialogContent className="sm:max-w-md">
          {manageTarget?.action === "block" ? (
            <>
              <DialogHeader>
                <DialogTitle className="text-center text-xl">
                  Block {manageTarget.email}
                </DialogTitle>
                <DialogDescription className="text-center">
                  Their pass code stops unlocking the terminal immediately and
                  they are notified by email. Record why (optional) — it is
                  stored in the backend.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-2 px-6 pb-2">
                <Label htmlFor="block-reason">Reason (optional)</Label>
                <Textarea
                  id="block-reason"
                  placeholder="e.g. Suspected infringement of rules / account sharing"
                  className="min-h-20"
                  value={blockReason}
                  onChange={(e) => setBlockReason(e.target.value)}
                />
              </div>
              <DialogFooter className="gap-2 pt-1 sm:justify-between">
                <Button
                  type="button"
                  variant="outline"
                  onClick={closeManage}
                  disabled={consoleBusy !== null}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  onClick={handleBlock}
                  disabled={consoleBusy !== null}
                >
                  {consoleBusy === manageTarget.email ? (
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  ) : (
                    <Ban className="mr-1.5 h-4 w-4" />
                  )}
                  Block subscriber
                </Button>
              </DialogFooter>
            </>
          ) : manageTarget ? (
            newCodeResult ? (
              <>
                <DialogHeader>
                  <div className="mx-auto mb-2 flex size-12 items-center justify-center rounded-full bg-emerald-500/15">
                    <CheckCircle2 className="size-7 text-emerald-400" />
                  </div>
                  <DialogTitle className="text-center text-xl">
                    New pass code issued
                  </DialogTitle>
                  <DialogDescription className="text-center">
                    A fresh code was issued for {manageTarget.email}. The
                    previous code no longer works. It was emailed to the
                    subscriber and the terminal operator — and is valid for 72
                    hours.
                  </DialogDescription>
                </DialogHeader>
                <div className="px-6 pb-2 text-center">
                  <div className="relative mx-auto max-w-[220px]">
                    <Input
                      readOnly
                      value={newCodeResult}
                      onFocus={(e) => e.currentTarget.select()}
                      className="text-center font-mono text-2xl font-extrabold tracking-[0.35em]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!navigator.clipboard) return;
                        void navigator.clipboard
                          .writeText(newCodeResult)
                          .then(() => {
                            setCopied(true);
                            window.setTimeout(() => setCopied(false), 1600);
                          })
                          .catch(() => undefined);
                      }}
                      aria-label="Copy new pass code"
                      className="absolute -right-2 -top-2 rounded-full border border-border bg-background p-1.5 text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {copied ? (
                        <Check className="size-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="size-3.5" />
                      )}
                    </button>
                  </div>
                </div>
                <DialogFooter className="sm:justify-center">
                  <Button onClick={closeManage}>Done</Button>
                </DialogFooter>
              </>
            ) : (
              <>
                <DialogHeader>
                  <DialogTitle className="text-center text-xl">
                    New pass code for {manageTarget.email}
                  </DialogTitle>
                  <DialogDescription className="text-center">
                    A random 6-digit code will be generated, stored in the
                    backend and emailed to the subscriber. The current code is
                    invalidated the moment the new one is saved, and the new
                    code is valid for 72 hours.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter className="gap-2 pt-1 sm:justify-between">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={closeManage}
                    disabled={consoleBusy !== null}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    onClick={handleNewCode}
                    disabled={consoleBusy !== null}
                  >
                    {consoleBusy === manageTarget.email ? (
                      <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                    ) : (
                      <RefreshCw className="mr-1.5 h-4 w-4" />
                    )}
                    Generate new code
                  </Button>
                </DialogFooter>
              </>
            )
          ) : null}
        </DialogContent>
      </Dialog>
    </Card>
  );
}


/** Guest passcode management — view/mask/change/save the reusable one-time code. */
function GuestPasscodeSection() {
  const guestPasscode = useQuery(api.operator.getGuestPasscode);
  const changeGuestPasscode = useMutation(api.operator.changeGuestPasscode);
  const revealForConsole = useMutation(api.operator.revealGuestPasscodeForConsole);
  const [revealedCode, setRevealedCode] = useState<string | null>(null);
  const [showCode, setShowCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const handleReveal = async () => {
    setBusy(true);
    try {
      const res = await revealForConsole();
      setRevealedCode(res.code);
      setShowCode(true);
    } catch (e) {
      setNotice(null);
    } finally {
      setBusy(false);
    }
  };

  const handleChange = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await changeGuestPasscode();
      setRevealedCode(res.code);
      setShowCode(true);
      setNotice('New guest passcode generated — it is reusable until you change it again.');
    } catch (e) {
      // silently fail
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-lg border border-border/60 bg-muted/20 p-4">
      <div className="flex items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-amber-400">
          <KeyRound className="size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-foreground">
            Guest passcode
          </p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            The reusable one-time code the operator enters after the hidden
            passphrase to <b className="text-foreground">continue as guest</b>.
            Visible + changeable from this section. The code persists until
            changed here or reset via <b className="text-foreground">Forgot code</b> on the auth page.
          </p>
        </div>
      </div>

      <div className="mt-4 space-y-3">
        {guestPasscode?.exists ? (
          <div className="flex items-center gap-3">
            <div className="rounded-md border border-amber-400/30 bg-amber-400/10 px-3 py-2 font-mono text-sm font-bold tracking-wider text-foreground">
              {showCode && revealedCode ? revealedCode : guestPasscode.masked}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => { if (showCode) { setShowCode(false); setRevealedCode(null); } else void handleReveal(); }}
              disabled={busy}
            >
              {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : showCode ? <EyeOff className="mr-1 h-3.5 w-3.5" /> : <Eye className="mr-1 h-3.5 w-3.5" />}
              {showCode ? 'Hide' : 'Reveal'}
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">No guest passcode configured yet — it will be auto-generated on first use.</p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleChange()}
            disabled={busy}
          >
            {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1 h-3.5 w-3.5" />}
            Change passcode
          </Button>
        </div>

        {notice && (
          <p className="flex items-center gap-1 text-xs text-emerald-400">
            <CheckCircle2 className="size-3.5" />
            {notice}
          </p>
        )}
      </div>
    </div>
  );
}

