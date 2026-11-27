import { v } from "convex/values";
import { action, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import type { QueryCtx } from "./_generated/server";
import { verifyOperatorCredentials } from "./operator";
import { buildSyncTree } from "../lib/github-sync";

/**
 * GitHub sync — the operator's "GitHub sync" account-menu action.
 *
 * Pushes the source tree the browser collected (the same tree the download
 * export zips) to a GitHub repository as ONE commit, using the Git Data API:
 *
 *   1. resolve the target branch (GITHUB_BRANCH, else the repo default)
 *   2. base tree of the branch head
 *   3. create a tree with inline blob contents (creates + updates)
 *   4. create a commit on top of the current head
 *   5. fast-forward the branch ref (force: false — a racing push surfaces as
 *      a clear retry error instead of destroying anyone's work)
 *
 * Operator-gated server-side with the same email + passphrase verification
 * every operator-only function uses (the account menu collects them in its
 * dialog, exactly like the Terminal Operator Console). Configuration comes
 * from the project keys — GITHUB_TOKEN (repo write scope) and GITHUB_REPO
 * (owner/name); the token itself never leaves the backend.
 */

/** Same local requireOperator wrapper the other operator modules use. */
async function requireOperator(
  ctx: QueryCtx,
  email: string,
  passphrase: string,
): Promise<void> {
  const ok = await verifyOperatorCredentials(ctx, email, passphrase);
  if (!ok) {
    throw new Error(
      "Unauthorized — valid terminal operator email + passphrase required.",
    );
  }
}

/** Operator re-verification from inside the action (via an internal query). */
export const _requireOperator = internalQuery({
  args: { email: v.string(), passphrase: v.string() },
  handler: async (ctx, { email, passphrase }) => {
    await requireOperator(ctx, email, passphrase);
    return true;
  },
});

interface GithubApiError {
  status: number;
  message: string;
}

async function gh(
  url: string,
  token: string,
  init?: RequestInit,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; error: GithubApiError }> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "BinaryAI-OperatorSync",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
    },
    signal: AbortSignal.timeout(25_000),
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    // Non-JSON error body — status alone carries the meaning below.
  }
  if (!res.ok) {
    const message =
      typeof data.message === "string"
        ? data.message
        : `GitHub responded ${res.status}`;
    return { ok: false, error: { status: res.status, message } };
  }
  return { ok: true, data };
}

export const syncSourceToGitHub = action({
  args: {
    operatorEmail: v.string(),
    operatorPassphrase: v.string(),
    files: v.array(v.object({ path: v.string(), content: v.string() })),
    commitMessage: v.optional(v.string()),
  },
  handler: async (ctx, { operatorEmail, operatorPassphrase, files, commitMessage }) => {
    // 1) Server-side operator gate — anonymous calls never reach GitHub.
    try {
      await ctx.runQuery(internal.githubSync._requireOperator, {
        email: operatorEmail,
        passphrase: operatorPassphrase,
      });
    } catch {
      return {
        ok: false,
        error: "Unauthorized — valid terminal operator email + passphrase required.",
      } as const;
    }

    // 2) Validate the payload with the same pure rules the tests pin.
    const built = buildSyncTree(files);
    if (!built.ok) return { ok: false, error: built.error } as const;

    // 3) Configuration from the project keys (never echoed to the client).
    const token = process.env.GITHUB_TOKEN;
    const repo = process.env.GITHUB_REPO;
    if (!token || !repo) {
      return {
        ok: false,
        error:
          "GitHub sync is not configured — set GITHUB_TOKEN (repo write scope) and GITHUB_REPO (owner/name) in the project keys.",
      } as const;
    }
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo)) {
      return {
        ok: false,
        error: "GITHUB_REPO must be in the owner/name form.",
      } as const;
    }

    // 4) Resolve the branch — explicit key wins, else the repo default.
    let branch = process.env.GITHUB_BRANCH?.trim() || null;
    if (!branch) {
      const repoRes = await gh(`https://api.github.com/repos/${repo}`, token);
      if (!repoRes.ok) {
        return {
          ok: false,
          error: `GitHub repo lookup failed (${repoRes.error.status}) — ${repoRes.error.message}`,
        } as const;
      }
      const def = repoRes.data.default_branch;
      branch = typeof def === "string" && def ? def : "main";
    }

    // 5) Current head + its base tree.
    const refRes = await gh(
      `https://api.github.com/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`,
      token,
    );
    if (!refRes.ok) {
      return {
        ok: false,
        error:
          refRes.error.status === 404
            ? `Branch "${branch}" not found in ${repo} — set GITHUB_BRANCH to an existing branch.`
            : `Branch lookup failed (${refRes.error.status}) — ${refRes.error.message}`,
      } as const;
    }
    const head = (refRes.data.object as { sha?: string } | undefined)?.sha;
    if (!head) {
      return { ok: false, error: "Branch head could not be resolved." } as const;
    }
    const commitRes = await gh(
      `https://api.github.com/repos/${repo}/git/commits/${head}`,
      token,
    );
    if (!commitRes.ok) {
      return {
        ok: false,
        error: `Head commit lookup failed (${commitRes.error.status}) — ${commitRes.error.message}`,
      } as const;
    }
    const baseTree = (commitRes.data.tree as { sha?: string } | undefined)?.sha;
    if (!baseTree) {
      return { ok: false, error: "Base tree could not be resolved." } as const;
    }

    // 6) One tree (inline blobs) → one commit → fast-forward the ref.
    const treeRes = await gh(`https://api.github.com/repos/${repo}/git/trees`, token, {
      method: "POST",
      body: JSON.stringify({ base_tree: baseTree, tree: built.tree }),
    });
    if (!treeRes.ok) {
      return {
        ok: false,
        error: `Tree creation failed (${treeRes.error.status}) — ${treeRes.error.message}`,
      } as const;
    }
    const treeSha = treeRes.data.sha;
    if (typeof treeSha !== "string") {
      return { ok: false, error: "Tree creation returned no sha." } as const;
    }

    const newCommitRes = await gh(`https://api.github.com/repos/${repo}/git/commits`, token, {
      method: "POST",
      body: JSON.stringify({
        message: (commitMessage ?? "").trim() || "Sync from Binary AI operator console",
        tree: treeSha,
        parents: [head],
      }),
    });
    if (!newCommitRes.ok) {
      return {
        ok: false,
        error: `Commit creation failed (${newCommitRes.error.status}) — ${newCommitRes.error.message}`,
      } as const;
    }
    const commitSha = newCommitRes.data.sha;
    if (typeof commitSha !== "string") {
      return { ok: false, error: "Commit creation returned no sha." } as const;
    }

    const refUpdate = await gh(
      `https://api.github.com/repos/${repo}/git/refs/heads/${encodeURIComponent(branch)}`,
      token,
      {
        method: "PATCH",
        body: JSON.stringify({ sha: commitSha, force: false }),
      },
    );
    if (!refUpdate.ok) {
      return {
        ok: false,
        error:
          refUpdate.error.status === 422
            ? "The remote branch moved during the sync — nothing was overwritten. Retry to sync onto the new head."
            : `Branch update failed (${refUpdate.error.status}) — ${refUpdate.error.message}`,
      } as const;
    }

    return {
      ok: true,
      repo,
      branch,
      commitSha,
      files: built.tree.length,
      commitUrl: `https://github.com/${repo}/commit/${commitSha}`,
    } as const;
  },
});
