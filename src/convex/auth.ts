// THIS FILE IS READ ONLY. Do not touch this file unless you are correctly adding a new auth provider in accordance to the vly auth documentation

import { convexAuth } from "@convex-dev/auth/server";
import { Anonymous } from "@convex-dev/auth/providers/Anonymous";
import { ConvexCredentials } from "@convex-dev/auth/providers/ConvexCredentials";
import { emailOtp } from "./auth/emailOtp";
import { verifyPassword } from "./auth/register";
import { internal } from "./_generated/api";

/**
 * Direct-email provider: email + password from the login box, verified
 * SERVER-SIDE against the registered account before a session is issued.
 * The `authorize` hook resolves the email against the `users` table via an
 * internal query and verifies the typed password against the stored PBKDF2
 * hash — registered emails with the correct password sign straight into the
 * terminal (no OTP step); anything else returns `null` and the sign-in fails.
 * Registration (sign-up) stores the email + hashed password in the backend,
 * and forgot-password still verifies email ownership via OTP before allowing
 * a password change.
 */
const directEmail = ConvexCredentials({
  id: "direct-email",
  authorize: async ({ email, password }, ctx) => {
    if (
      typeof email !== "string" ||
      typeof password !== "string" ||
      email.trim().length === 0 ||
      password.length === 0
    ) {
      return null;
    }
    const user = await ctx.runQuery(
      internal.auth.register._getUserByEmail,
      { email: email.trim().toLowerCase() },
    );
    if (user === null || !user.passwordHash) return null;
    // A sign-up email blocked by the terminal operator can never sign in.
    if (user.accountBlocked === true) return null;
    const valid = await verifyPassword(password, user.passwordHash);
    return valid ? { userId: user._id } : null;
  },
});

export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
  providers: [emailOtp, Anonymous, directEmail],
});
