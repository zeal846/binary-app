import { query } from "./_generated/server";
import { getCurrentUser } from "./users";

/** Recent signal audit rows (agent votes per analysis cycle). */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return [];
    return await ctx.db
      .query("signals")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .order("desc")
      .take(100);
  },
});
