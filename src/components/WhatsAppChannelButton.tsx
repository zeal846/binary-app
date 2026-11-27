import { api } from "@/convex/_generated/api";
import { useQuery } from "convex/react";

/**
 * The WhatsApp logo at the top of EVERY page (operator + subscriber). The
 * channel link comes from the backend (`getWhatsAppLinks` — encrypted at
 * rest, operator-editable): clicking opens the primary channel link, and the
 * stored FALLBACK link is used when the primary is empty/invalid. If the
 * backend is unreachable the button still opens the well-known default.
 */
const DEFAULT_PRIMARY = "https://whatsapp.com/channel/0029VakUeVUChq6J9golbj0p";
const DEFAULT_FALLBACK =
  "https://web.whatsapp.com/channel/0029VakUeVUChq6J9golbj0p";

const isHttp = (u: string) => /^https?:\/\//i.test(u);

export function WhatsAppChannelButton({
  className = "",
}: {
  className?: string;
}) {
  const links = useQuery(api.operator.getWhatsAppLinks);
  const primary = links?.channelUrl && isHttp(links.channelUrl)
    ? links.channelUrl
    : DEFAULT_PRIMARY;
  const fallback = links?.channelUrlFallback && isHttp(links.channelUrlFallback)
    ? links.channelUrlFallback
    : DEFAULT_FALLBACK;
  // The backend stores the fallback as the alternative — if the primary link
  // ever fails/expires the operator swaps it in the console (or the fallback
  // is used automatically when the primary is cleared).
  const href = primary || fallback;

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Join the BINARY AI WhatsApp channel"
      title={`Join our WhatsApp channel${fallback !== href ? " · alternate link available" : ""}`}
      className={`group flex size-9 shrink-0 items-center justify-center rounded-full border border-emerald-400/30 bg-emerald-400/10 text-emerald-300 transition-all hover:border-emerald-400/60 hover:bg-emerald-400/20 hover:shadow-[0_0_18px_-4px] hover:shadow-emerald-400/50 active:scale-95 ${className}`}
    >
      <svg
        viewBox="0 0 24 24"
        className="size-4.5 fill-current transition-transform group-hover:scale-110"
        aria-hidden="true"
      >
        <path d="M12.04 2c-5.46 0-9.91 4.45-9.91 9.91 0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38a9.87 9.87 0 0 0 4.74 1.21c5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.82 9.82 0 0 0 12.04 2zm0 18.15c-1.48 0-2.93-.4-4.2-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.26 8.26 0 0 1-1.26-4.38c0-4.54 3.7-8.24 8.25-8.24 2.2 0 4.27.86 5.82 2.42a8.18 8.18 0 0 1 2.41 5.83c0 4.54-3.7 8.23-8.23 8.23zm4.52-6.16c-.25-.12-1.47-.72-1.69-.81-.23-.08-.39-.12-.56.13-.17.25-.64.8-.78.97-.14.17-.29.19-.54.06-.25-.12-1.05-.39-1.99-1.23-.74-.66-1.23-1.47-1.38-1.72-.14-.25-.02-.38.11-.51.11-.11.25-.29.37-.43.12-.14.17-.25.25-.41.08-.17.04-.31-.02-.43-.06-.12-.56-1.34-.76-1.84-.2-.48-.41-.42-.56-.43h-.48c-.17 0-.43.06-.66.31-.22.25-.86.85-.86 2.07 0 1.22.89 2.4 1.01 2.56.12.17 1.75 2.67 4.23 3.74.59.26 1.05.41 1.41.52.59.19 1.13.16 1.56.1.48-.07 1.47-.6 1.67-1.18.21-.58.21-1.07.15-1.18-.06-.1-.23-.16-.48-.28z" />
      </svg>
    </a>
  );
}
