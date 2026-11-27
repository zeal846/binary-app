/**
 * Trade-status helpers shared by the UI, the analytics and the backend.
 *
 * A trade has exactly one of four states:
 *   - `open`  — running, no outcome yet
 *   - `win`   — genuine, server-verified win
 *   - `loss`  — genuine, server-verified loss
 *   - `void`  — closed WITHOUT a server-verifiable outcome; the stake was
 *               refunded in full, so it is neither a win nor a loss and must
 *               never be counted in win rate, P&L, streaks or agent accuracy.
 */
export type TradeStatusLike = "open" | "win" | "loss" | "void";

/** True only for trades with a real market outcome (excludes open + void). */
export function hasMarketOutcome(status: TradeStatusLike | undefined): boolean {
  return status === "win" || status === "loss";
}
