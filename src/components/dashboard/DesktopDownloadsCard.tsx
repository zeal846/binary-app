import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useAction, useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import {
  Ban,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Mail,
  PackageOpen,
  Pencil,
  RefreshCw,
  Send,
  ShieldAlert,
  Terminal,
  TimerOff,
  Trash2,
  Unlock,
} from "lucide-react";

const OS_LABEL: Record<string, string> = {
  linux: "LINUX",
  macos: "MACOS",
  windows: "WINDOWS",
};

const OS_COLOR: Record<string, string> = {
  linux: "border-emerald-400/40 bg-emerald-400/10 text-emerald-300",
  macos: "border-sky-400/40 bg-sky-400/10 text-sky-300",
  windows: "border-amber-400/40 bg-amber-400/10 text-amber-300",
};

const FLOW_LABEL: Record<string, string> = {
  subscriber: "SUBSCRIBER",
  operator: "OPERATOR",
  guest: "GUEST",
};

const FLOW_COLOR: Record<string, string> = {
  subscriber: "border-violet-400/40 bg-violet-400/10 text-violet-300",
  operator: "border-emerald-400/40 bg-emerald-400/10 text-emerald-300",
  guest: "border-sky-400/40 bg-sky-400/10 text-sky-300",
};

type Row = {
  id: Id<"downloads">;
  os: "linux" | "macos" | "windows";
  email: string | null;
  /** Which flow issued this launcher — subscriber / operator / guest. */
  flow: "subscriber" | "operator" | "guest" | null;
  status: "issued" | "activated" | "blocked" | "expired";
  issuedAt: number;
  activatedAt: number | null;
  blockedAt: number | null;
  expiresAt: number | null;
  expiredAt: number | null;
  changeVisibleUntil: number | null;
  passwordChangedAt: number | null;
  operatorNotified: boolean;
  downloadUrl: string | null;
};

/** Per-row CHANGE flow: "code" = entering the emailed code, "edit" = the
 *  10-second window where the password is visible + editable. */
type ChangeState = {
  step: "code" | "edit";
  code: string;
  password: string;
  visibleUntil: number;
};

const fmtDate = (ts: number) =>
  new Date(ts).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

/** "2d 4h"-style remaining window for an issued (unused) password. */
const fmtRemaining = (expiresAt: number) => {
  const ms = Math.max(0, expiresAt - Date.now());
  const totalHours = Math.floor(ms / (60 * 60 * 1000));
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  const mins = Math.floor((ms % (60 * 60 * 1000)) / (60 * 1000));
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${Math.max(0, Math.ceil(ms / 1000))}s`;
};

export function DesktopDownloadsCard() {
  const rows = useQuery(api.downloads.list, {}) ?? [];
  const reveal = useMutation(api.downloads.revealPassword);
  const block = useMutation(api.downloads.blockDownload);
  const unblock = useMutation(api.downloads.unblockDownload);
  const deleteDownload = useAction(api.downloads.deleteDownload);
  const sendPassword = useAction(api.downloads.sendDownloadPassword);
  const requestChangeCode = useAction(api.downloads.requestDownloadChangeCode);
  const verifyChangeCode = useMutation(api.downloads.verifyDownloadChangeCode);
  const applyChange = useAction(api.downloads.applyDownloadChange);
  const updatePassword = useAction(api.downloads.updateDownloadPassword);

  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Record<string, boolean>>({});
  const [change, setChange] = useState<Record<string, ChangeState>>({});
  // Ticks only while a 10-second change window is open — drives the countdown
  // and auto-hides the password the instant the window elapses.
  // Wall clock for the countdowns. It is advanced by the same interval that
  // drives the change-window tick, so no clock is ever read during render.
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const hasOpenWindow = Object.values(change).some((c) => c.step === "edit");
    if (!hasOpenWindow) return;
    const id = window.setInterval(() => {
      const at = Date.now();
      setNowMs(at);
      // Auto-close every change window whose 10 seconds elapsed — the password
      // hides again and no email is sent unless it was applied in time.
      const expired = Object.entries(change)
        .filter(([, c]) => c.step === "edit" && at > c.visibleUntil)
        .map(([key]) => key);
      if (expired.length === 0) return;
      setChange((prev) => {
        const next = { ...prev };
        for (const key of expired) delete next[key];
        return next;
      });
      toast("Change window closed — the password is hidden again.");
    }, 250);
    return () => window.clearInterval(id);
  }, [change]);

  const clearChange = (id: string) =>
    setChange((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });

  const handleReveal = async (row: Row) => {
    if (revealed[row.id]) {
      setRevealed((prev) => {
        const next = { ...prev };
        delete next[row.id];
        return next;
      });
      return;
    }
    setLoading(row.id);
    try {
      const res = await reveal({ downloadId: row.id });
      setRevealed((prev) => ({ ...prev, [row.id]: res.password }));
      toast.success(`${res.osLabel} activation password revealed — only you can see it.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not reveal the password.");
    } finally {
      setLoading(null);
    }
  };

  const copyPassword = async (row: Row) => {
    const pw = revealed[row.id];
    if (!pw) return;
    try {
      await navigator.clipboard.writeText(pw);
      toast.success("Activation password copied.");
    } catch {
      toast.error("Clipboard blocked — copy the password manually.");
    }
  };

  const handleBlock = async (row: Row) => {
    setLoading(row.id);
    try {
      await block({ downloadId: row.id });
      clearChange(row.id);
      toast.success("Blocked — this activation password can no longer activate.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not block this download.");
    } finally {
      setLoading(null);
    }
  };

  const handleUnblock = async (row: Row) => {
    setLoading(row.id);
    try {
      await unblock({ downloadId: row.id });
      toast.success("Unblocked — this activation password works again.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not unblock this download.");
    } finally {
      setLoading(null);
    }
  };

  const handleDelete = async (row: Row) => {
    setLoading(row.id);
    try {
      await deleteDownload({ downloadId: row.id });
      clearChange(row.id);
      setRevealed((prev) => {
        const next = { ...prev };
        delete next[row.id];
        return next;
      });
      setConfirmDelete((prev) => {
        const next = { ...prev };
        delete next[row.id];
        return next;
      });
      toast.success("Download deleted — its activation password can never be used again.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not delete this download.");
    } finally {
      setLoading(null);
    }
  };

  const handleSend = async (row: Row) => {
    setLoading(row.id);
    try {
      await sendPassword({ downloadId: row.id });
      toast.success("Activation password re-sent to your email.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not re-send the password.");
    } finally {
      setLoading(null);
    }
  };

  const handleUpdate = async (row: Row) => {
    setLoading(row.id);
    try {
      await updatePassword({ downloadId: row.id });
      clearChange(row.id);
      toast.success("New activation password generated and emailed to you — the old one no longer works.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update the password.");
    } finally {
      setLoading(null);
    }
  };

  const handleStartChange = async (row: Row) => {
    setLoading(row.id);
    try {
      await requestChangeCode({ downloadId: row.id });
      setChange((prev) => ({
        ...prev,
        [row.id]: { step: "code", code: "", password: "", visibleUntil: 0 },
      }));
      toast.success("Change code sent to your email — it expires in 5 minutes.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not send the change code.");
    } finally {
      setLoading(null);
    }
  };

  const handleVerifyChangeCode = async (row: Row) => {
    const c = change[row.id];
    if (!c || c.step !== "code") return;
    setLoading(row.id);
    try {
      const res = await verifyChangeCode({ downloadId: row.id, code: c.code.trim() });
      setChange((prev) => ({
        ...prev,
        [row.id]: {
          step: "edit",
          code: c.code,
          password: res.password,
          visibleUntil: res.visibleUntil,
        },
      }));
      toast.success("Code verified — the password is visible + editable for 10 seconds.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Invalid change code.");
    } finally {
      setLoading(null);
    }
  };

  const handleApplyChange = async (row: Row) => {
    const c = change[row.id];
    if (!c || c.step !== "edit") return;
    setLoading(row.id);
    try {
      const res = await applyChange({ downloadId: row.id, newPassword: c.password });
      clearChange(row.id);
      if (res.changed) {
        toast.success("Password changed — the new password has been emailed to you.");
      } else {
        toast("Nothing was changed — no email was sent, the window is closed.");
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not apply the change.");
    } finally {
      setLoading(null);
    }
  };

  const remainingSecs = (visibleUntil: number) =>
    Math.max(0, Math.ceil((visibleUntil - nowMs) / 1000));

  return (
    <Card className="border-border/70 bg-card/60">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <PackageOpen className="size-4 text-amber-400" /> Desktop downloads
        </CardTitle>
        <CardDescription className="text-xs">
          Launchers issued for Linux / macOS / Windows. Each activation password
          is generated per download, emailed to you automatically, and stored
          AES-256-GCM encrypted. A password that is <b>never used within 72
          hours auto-expires</b>; once used it stays active and re-usable for
          re-runs. From here you can block / unblock / delete / send / change /
          update each one — near its operating system.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border/70 px-4 py-6 text-center">
            <Terminal className="mx-auto size-5 text-muted-foreground" />
            <p className="mt-2 text-xs text-muted-foreground">
              No downloads yet — anyone requesting a desktop launcher from
              <span className="mx-1 font-mono text-foreground">/download</span>
              lands here with its activation password.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {rows.map((row) => {
              const pw = revealed[row.id];
              const c = change[row.id];
              const confirmDel = confirmDelete[row.id];
              return (
                <div
                  key={row.id}
                  className="rounded-lg border border-border/60 bg-background/60 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[9px] font-extrabold tracking-wider ${OS_COLOR[row.os] ?? "border-border bg-card text-muted-foreground"}`}
                      >
                        {OS_LABEL[row.os] ?? row.os.toUpperCase()}
                      </span>
                      {row.flow != null && (
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[9px] font-extrabold tracking-wider ${FLOW_COLOR[row.flow] ?? "border-border bg-card text-muted-foreground"}`}
                          title={
                            row.flow === "subscriber"
                              ? "Requested by a registered subscriber — activated with an emailed password"
                              : row.flow === "operator"
                                ? "Issued from the operator's desktop-apps window (any email, no activation password)"
                                : "Issued as a guest launcher — no email, no activation password"
                          }
                        >
                          {FLOW_LABEL[row.flow] ?? row.flow.toUpperCase()}
                        </span>
                      )}
                      <span className="text-[11px] font-semibold text-muted-foreground">
                        {fmtDate(row.issuedAt)}
                      </span>
                      {row.status === "blocked" ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-rose-400/40 bg-rose-400/10 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-rose-300">
                          <Ban className="size-3" /> blocked
                        </span>
                      ) : row.status === "expired" ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-orange-400/40 bg-orange-400/10 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-orange-300">
                          <TimerOff className="size-3" /> expired
                        </span>
                      ) : row.activatedAt != null ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-400/10 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-emerald-300">
                          <CheckCircle2 className="size-3" /> activated
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/40 bg-amber-400/10 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-amber-300">
                          <KeyRound className="size-3" /> issued
                        </span>
                      )}
                      {row.operatorNotified ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-400/10 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-emerald-300">
                          <Mail className="size-3" /> password emailed
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full border border-rose-400/40 bg-rose-400/10 px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wider text-rose-300">
                          <Mail className="size-3" /> email failed
                        </span>
                      )}
                      {row.passwordChangedAt != null && (
                        <span className="text-[10px] text-muted-foreground">
                          changed {fmtDate(row.passwordChangedAt)}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {row.downloadUrl && (
                        <Button asChild size="sm" variant="outline" className="h-7 gap-1 rounded-md px-2 text-[11px]">
                          <a href={row.downloadUrl} target="_blank" rel="noreferrer">
                            <Download className="size-3" /> launcher
                          </a>
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 gap-1 rounded-md px-2 text-[11px]"
                        disabled={loading === row.id || c !== undefined}
                        onClick={() => void handleSend(row)}
                        title="Re-email the current activation password to the operator"
                      >
                        <Send className="size-3" /> send
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 gap-1 rounded-md px-2 text-[11px]"
                        disabled={loading === row.id || c !== undefined || row.status === "blocked"}
                        onClick={() => void handleUpdate(row)}
                        title="Generate a brand-new random password and email it instantly"
                      >
                        <RefreshCw className="size-3" /> update
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 gap-1 rounded-md px-2 text-[11px]"
                        disabled={loading === row.id || c !== undefined || row.status === "blocked"}
                        onClick={() => void handleStartChange(row)}
                        title="Email a code — verified, it makes the password visible + editable for 10 seconds"
                      >
                        <Pencil className="size-3" /> change
                      </Button>
                      {row.status === "blocked" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 gap-1 rounded-md px-2 text-[11px] text-emerald-300"
                          disabled={loading === row.id}
                          onClick={() => void handleUnblock(row)}
                          title="Restore this activation password"
                        >
                          <Unlock className="size-3" /> unblock
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 gap-1 rounded-md px-2 text-[11px] text-rose-300"
                          disabled={loading === row.id || c !== undefined}
                          onClick={() => void handleBlock(row)}
                          title="Block — this password can never activate again until unblocked"
                        >
                          <Ban className="size-3" /> block
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 gap-1 rounded-md px-2 text-[11px] text-rose-300"
                        disabled={loading === row.id}
                        onClick={() => {
                          if (confirmDel) {
                            void handleDelete(row);
                          } else {
                            setConfirmDelete((prev) => ({ ...prev, [row.id]: true }));
                            window.setTimeout(() => {
                              setConfirmDelete((prev) => {
                                const next = { ...prev };
                                delete next[row.id];
                                return next;
                              });
                            }, 3000);
                          }
                        }}
                        title="Permanently delete this download + its password"
                      >
                        {confirmDel ? (
                          <>
                            <ShieldAlert className="size-3" /> confirm?
                          </>
                        ) : (
                          <>
                            <Trash2 className="size-3" /> delete
                          </>
                        )}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 gap-1 rounded-md px-2 text-[11px]"
                        disabled={loading === row.id || c !== undefined}
                        onClick={() => void handleReveal(row)}
                        title="Reveal the stored password (recovery path)"
                      >
                        {pw ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
                        {pw ? "hide" : "reveal"}
                      </Button>
                    </div>
                  </div>
                  {row.email && (
                    <p className="mt-1.5 truncate text-[10px] text-muted-foreground">
                      requester: {row.email}
                    </p>
                  )}
                  {row.blockedAt != null && (
                    <p className="mt-1.5 flex items-center gap-1 text-[10px] text-rose-300/80">
                      <Ban className="size-3" /> blocked {fmtDate(row.blockedAt)} — the launcher gets
                      “invalid password” until you unblock it.
                    </p>
                  )}
                  {row.status === "expired" ? (
                    <p className="mt-1.5 flex items-center gap-1 text-[10px] text-orange-300/80">
                      <TimerOff className="size-3" />{" "}
                      {row.expiredAt != null ? `expired ${fmtDate(row.expiredAt)}` : "expired"}{" "}
                      — never activated within the 72-hour window, so it can no longer
                      activate. <b>Update</b> generates a fresh password instantly.
                    </p>
                  ) : row.activatedAt != null ? (
                    <p className="mt-1.5 flex items-center gap-1 text-[10px] text-emerald-300/80">
                      <CheckCircle2 className="size-3" /> activated {fmtDate(row.activatedAt)}{" "}
                      — this key is now <b>active for re-runs</b> (no expiry); the launcher
                      opens the app and steps through Landing page → Sign-in → Terminal.
                    </p>
                  ) : row.expiresAt != null ? (
                    <p className="mt-1.5 flex items-center gap-1 text-[10px] text-amber-300/80">
                      <KeyRound className="size-3" /> activation window closes in{" "}
                      <b className="font-mono">{fmtRemaining(row.expiresAt)}</b> — an unused
                      key auto-expires 72h after issue.
                    </p>
                  ) : null}
                  {pw && c === undefined && (
                    <div className="mt-2 flex items-center gap-2 rounded-md border border-amber-400/30 bg-amber-400/10 px-2.5 py-1.5">
                      <code className="min-w-0 flex-1 break-all font-mono text-[11px] font-bold tracking-wide text-amber-200">
                        {pw}
                      </code>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 shrink-0 gap-1 rounded-md px-1.5 text-[10px]"
                        onClick={() => void copyPassword(row)}
                      >
                        <Copy className="size-3" /> copy
                      </Button>
                    </div>
                  )}
                  {c && c.step === "code" && (
                    <div className="mt-2 rounded-md border border-sky-400/30 bg-sky-400/10 px-2.5 py-2">
                      <p className="flex items-center gap-1 text-[10px] font-semibold text-sky-300">
                        <Mail className="size-3" /> Enter the change code we emailed to you (valid 5
                        minutes):
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <Input
                          className="h-8 w-40 bg-background font-mono text-sm tracking-[0.2em]"
                          placeholder="· · · · · ·"
                          maxLength={6}
                          value={c.code}
                          onChange={(e) =>
                            setChange((prev) => ({
                              ...prev,
                              [row.id]: { ...c, code: e.target.value.replace(/\D/g, "").slice(0, 6) },
                            }))
                          }
                        />
                        <Button
                          size="sm"
                          className="h-8 gap-1 rounded-md px-2 text-[11px]"
                          disabled={loading === row.id || c.code.length !== 6}
                          onClick={() => void handleVerifyChangeCode(row)}
                        >
                          {loading === row.id ? "Verifying…" : "Verify code"}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8 gap-1 rounded-md px-2 text-[11px]"
                          disabled={loading === row.id}
                          onClick={() => clearChange(row.id)}
                        >
                          cancel
                        </Button>
                      </div>
                    </div>
                  )}
                  {c && c.step === "edit" && (
                    <div className="mt-2 rounded-md border border-amber-400/30 bg-amber-400/10 px-2.5 py-2">
                      <p className="flex items-center gap-1 text-[10px] font-semibold text-amber-300">
                        <Pencil className="size-3" />
                        Edit the password — window closes in{" "}
                        <span className="font-mono text-amber-200">
                          {remainingSecs(c.visibleUntil)}s
                        </span>
                        . When it elapses the password hides again.
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <Input
                          className="h-8 min-w-0 flex-1 bg-background font-mono text-[11px]"
                          value={c.password}
                          onChange={(e) =>
                            setChange((prev) => ({
                              ...prev,
                              [row.id]: { ...c, password: e.target.value },
                            }))
                          }
                          maxLength={64}
                        />
                        <Button
                          size="sm"
                          className="h-8 gap-1 rounded-md px-2 text-[11px]"
                          disabled={loading === row.id || !c.password.trim()}
                          onClick={() => void handleApplyChange(row)}
                          title="Apply — if changed, the new password is emailed to you automatically"
                        >
                          {loading === row.id ? "Applying…" : "Apply"}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8 gap-1 rounded-md px-2 text-[11px]"
                          disabled={loading === row.id}
                          onClick={() => clearChange(row.id)}
                        >
                          cancel
                        </Button>
                      </div>
                      <p className="mt-1.5 text-[10px] leading-4 text-amber-200/70">
                        If you change it, the new password is emailed to you automatically. If you
                        don&apos;t change anything, no email is sent.
                      </p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
