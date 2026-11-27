import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api } from "@/convex/_generated/api";
import {
  SUPPORT_SUGGESTIONS,
  answerSupportQuery,
} from "@/lib/support-knowledge";
import { useAction } from "convex/react";
import { Bot, Loader2, MessageCircle, Send, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface ChatMessage {
  id: number;
  role: "user" | "agent";
  text: string;
  source?: "kb" | "ai";
}

let nextId = 1;

const WELCOME: ChatMessage = {
  id: nextId++,
  role: "agent",
  source: "kb",
  text: "Hi — I'm the BINARY AI support agent, trained on the entire terminal. Ask me about brokers, demo/live balances, trade modes, timeframes, the confidence gate, risk, sound, history, statistics or installing the app.",
};

/**
 * Support — the free in-app AI support agent. Every message is answered
 * instantly from the deterministic knowledge base (trained on the whole app,
 * zero cost); questions the KB can't match are handed to the live AI agent
 * (convex `supportAnswer`) which uses the configured AI gateway and falls
 * back to the KB when no gateway is configured.
 */
export function SupportDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const supportAnswer = useAction(api.support.supportAnswer);
  const [messages, setMessages] = useState<ChatMessage[]>([WELCOME]);
  const [draft, setDraft] = useState("");
  const [thinking, setThinking] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  // A fresh conversation each time the dialog opens — tracked as a state
  // transition during render (the rules forbid resetting state in an effect).
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setMessages([{ ...WELCOME, id: nextId++ }]);
      setThinking(false);
      setDraft("");
    }
  }

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, thinking]);

  const send = async (raw: string) => {
    const text = raw.trim();
    if (!text || thinking) return;
    const userMsg: ChatMessage = { id: nextId++, role: "user", text };
    setMessages((prev) => [...prev, userMsg]);
    setDraft("");
    const kb = answerSupportQuery(text);
    if (kb.matched) {
      setMessages((prev) => [
        ...prev,
        { id: nextId++, role: "agent", source: "kb", text: kb.answer },
      ]);
      return;
    }
    // Unmatched → ask the live AI agent (falls back to the KB on any error
    // or when no gateway is configured).
    setThinking(true);
    let aiAnswer: string | null = null;
    try {
      const res = await supportAnswer({ question: text });
      if (res.ok && typeof res.answer === "string" && res.answer.length > 0) {
        aiAnswer = res.answer;
      }
    } catch {
      // gateway unavailable / network — KB fallback below
    }
    setThinking(false);
    setMessages((prev) => [
      ...prev,
      {
        id: nextId++,
        role: "agent",
        source: aiAnswer ? "ai" : "kb",
        text: aiAnswer ?? kb.answer,
      },
    ]);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-0 p-0 sm:max-w-md">
        <DialogHeader className="border-b border-border/60 px-4 py-3 text-left">
          <DialogTitle className="flex items-center gap-2 text-sm">
            <span className="flex size-7 items-center justify-center rounded-lg bg-sky-500/10 text-sky-400">
              <Bot className="size-4" />
            </span>
            BINARY AI Support
            <span className="ml-auto rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 text-[8px] font-extrabold uppercase tracking-widest text-emerald-300">
              free agent
            </span>
          </DialogTitle>
          <DialogDescription className="text-[10px]">
            Trained on how the entire terminal works — ask anything.
          </DialogDescription>
        </DialogHeader>

        <div
          ref={scrollRef}
          data-testid="support-thread"
          className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-3"
        >
          {messages.map((m) => (
            <div
              key={m.id}
              className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
            >
              <div
                className={`max-w-[85%] rounded-xl border px-3 py-2 text-[11px] leading-4 ${
                  m.role === "user"
                    ? "border-sky-400/30 bg-sky-400/10 text-sky-100"
                    : "border-border/70 bg-card/80 text-foreground"
                }`}
              >
                {m.role === "agent" && (
                  <p className="mb-0.5 flex items-center gap-1 text-[8px] font-extrabold uppercase tracking-widest text-sky-400">
                    {m.source === "ai" ? (
                      <>
                        <Sparkles className="size-2.5" /> AI agent
                      </>
                    ) : (
                      <>
                        <MessageCircle className="size-2.5" /> Knowledge base
                      </>
                    )}
                  </p>
                )}
                <p className="whitespace-pre-wrap">{m.text}</p>
              </div>
            </div>
          ))}
          {thinking && (
            <div className="flex justify-start">
              <div className="flex items-center gap-1.5 rounded-xl border border-border/70 bg-card/80 px-3 py-2 text-[10px] font-bold text-muted-foreground">
                <Loader2 className="size-3 animate-spin text-sky-400" />
                BINARY AI is thinking…
              </div>
            </div>
          )}
        </div>

        {/* Quick suggestion chips — shown until the conversation starts */}
        {messages.length <= 1 && !thinking && (
          <div className="flex flex-wrap gap-1.5 border-t border-border/50 px-3 py-2">
            {SUPPORT_SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => void send(s)}
                className="rounded-full border border-border bg-card px-2.5 py-1 text-[10px] font-semibold text-muted-foreground transition-colors hover:border-sky-400/40 hover:bg-sky-400/10 hover:text-sky-300"
              >
                {s}
              </button>
            ))}
          </div>
        )}

        <form
          className="flex items-center gap-2 border-t border-border/60 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void send(draft);
          }}
        >
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Ask about brokers, balances, modes, risk…"
            aria-label="Ask the support agent"
            className="w-full min-w-0 rounded-lg border border-border bg-card px-3 py-2 text-[11px] outline-none focus:border-ring"
          />
          <button
            type="submit"
            disabled={!draft.trim() || thinking}
            title="Send"
            className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-sky-400/30 bg-sky-400/10 text-sky-300 transition-colors hover:bg-sky-400/20 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Send className="size-3.5" />
          </button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
