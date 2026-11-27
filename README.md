## Deploy (free tiers)

The app is a plain Vite SPA + Convex backend — the same repo deploys on any
static host with zero lock-in. One-click deploy buttons (replace the
repository URL with yours after pushing):

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2F<you>%2F<repo>&env=VITE_CONVEX_URL)
[![Deploy to Netlify](https://www.netlify.com/img/deploy/button.svg)](https://app.netlify.com/start/deploy?repository=https%3A%2F%2Fgithub.com%2F<you>%2F<repo>)

- **Vercel** — `vercel.json` already sets the Vite build + SPA rewrite.
- **Netlify** — `netlify.toml` already sets the build + SPA redirect.
- **Cloudflare Pages** — the deploy workflow writes `_redirects` into `dist`
  before uploading, providing the SPA fallback.
- **Render** — build `bun run build`, publish `dist`, add a catch-all rewrite
  to `/index.html` in the dashboard.

In every case add `VITE_CONVEX_URL` as an env var on the host. The backend
(Convex functions, activation endpoint, mail, Telegram, desktop-download
passwords) runs entirely in your Convex deployment — the static host only
serves the web app.

## Overview

This project uses the following tech stack:
- Vite
- Typescript
- React Router v7 (all imports from `react-router` instead of `react-router-dom`)
- React 19 (for frontend components)
- Tailwind v4 (for styling)
- Shadcn UI (for UI components library)
- Lucide Icons (for icons)
- Convex (for backend & database)
- Convex Auth (for authentication)
- Framer Motion (for animations)
- Three js (for 3d models)

All relevant files live in the 'src' directory.

Use bun for the package manager.

## Setup

This project is set up already and running on a cloud environment, as well as a convex development in the sandbox.

## Environment Variables

The project is set up with project specific CONVEX_DEPLOYMENT and VITE_CONVEX_URL environment variables on the client side.

The convex server has a separate set of environment variables that are accessible by the convex backend.

Currently, these variables include auth-specific keys: JWKS, JWT_PRIVATE_KEY, and SITE_URL.

**Security:** every secret lives in the project's Keys/API-keys tab or the
Convex dashboard — never in the repo. `.gitignore` keeps `.env*`, generated
Convex types, builds and OS junk out of git. The public repo ships with zero
keys, zero passwords and zero deployment URLs committed.

## Desktop downloads (Linux / macOS / Windows)

The app is downloadable as a desktop launcher for all three operating systems
from the public `/download` page. The Windows launcher is a **PowerShell**
script (double-click `desktop/run-windows.bat` for a policy-free run). Every
request:

0. **requires the subscriber email** stored in the backend from the
   access-gate subscribe flow — the ONLY email the backend recognizes for
   the desktop-download lifecycle (generating / blocking / unblocking /
   deleting / changing / updating / sending an activation password); any
   other email is refused server-side,
1. generates a **different random activation password**,
2. stores it **AES-256-GCM encrypted** in the backend (`downloads` table —
   never plaintext, never returned to the downloader),
3. emails it **automatically to the terminal operator**, and
4. stores a self-contained launcher script in Convex storage with the real
   app + site URLs baked in.

The launcher prompts for the operator-issued password once and activates via
`POST /activate` (`src/convex/http.ts` → `src/convex/downloads.ts`). The
operator console (Terminal Operator → Desktop downloads) shows the live list
with delivery status and a reveal path if an email ever fails. The commit-safe
GitHub editions live in [`desktop/`](desktop/) — they ask for the URL and
password at runtime, so no secret is ever embedded.

**Password lifecycle (per download, per OS):**

- Every NEW password (issue / update / change / unblock of an unused key)
  starts its own **72-hour activation window** (`downloads.expiresAt`).
- A password that is **never used to activate within 72 hours auto-expires**
  (tagged `expired` — lazily on the activation path and by an hourly cron in
  `src/convex/schedules.ts`). Expired keys can no longer activate; the
  operator is emailed + Telegram-notified once per expiry, and the console
  shows the remaining window per row.
- A password that is **used even once** becomes `activated` and stays
  **active for re-use / re-runs** of the desktop app — it never expires.
- Blocking kills the key (and any outstanding launcher token); unblocking an
  unused key re-opens a fresh 72-hour window.

**Desktop app flow:** every successful activation mints a one-time launcher
deep-link token (15 min, stored sha-256 hashed). The launcher opens
`appUrl?launcher=<token>`, the app redeems it (`src/convex/launcher.ts`) and
unlocks the gate, so the desktop app runs exactly like the browser version,
step by step: **Landing page → Sign-in → Terminal**. First-time activations
notify the operator by email + Telegram (the app channel) — re-runs stay
quiet to avoid spam.

## Anti-clone / source protection

A cloned or scraped page cannot reproduce the product — the valuable parts
never ship to the browser:

- **Backend stays server-side.** Every function that matters (broker routing,
  balances, AI consensus, activation, encryption, mail + Telegram, download
  passwords) runs inside your Convex deployment. The web bundle only contains
  the UI calling the Convex HTTP API — a "clone this site" tool gets an empty
  shell with no logic, no secrets and no backend to call.
- **Secrets never leave the server.** API keys, the operator passphrase and
  activation passwords live in the Convex env / AES-256-GCM encrypted backend
  rows — never in `VITE_*` vars, the bundle or the repo.
- **`index.html` carries `noindex, nofollow`**, so search engines and cache
  scrapers are told not to index or follow the app.
- **Minified bundle, no source maps** (Vite defaults), plus a runtime
  integrity guard (`src/lib/integrity-guard.ts`) that stamps the genuine
  build marker on `#root` and warns if a scraper replaces the app shell.
- The git repo is intentionally buildable and deployable on any free-tier
  host (Vercel / Netlify / Render / Cloudflare Pages) — that stays true; it
  simply contains no runtime secrets to steal.

## CLI

A dependency-free Node CLI (`cli/binary-ai.mjs`) talks to the same HTTP routes
the overlay uses — `status`, `signals`, `trades` (via your Balance Bridge
token) and `activate`. See [`cli/README.md`](cli/README.md).

## Publishing on Vercel (or any static host)

1. Push the repo to GitHub, import it in Vercel.
2. Framework preset **Vite**; build `bun run build`; output `dist` (already
   set in [`vercel.json`](vercel.json), which also adds the SPA rewrite so
   `/dashboard`, `/auth` and `/download` resolve on refresh).
3. Add the env vars the host needs: `VITE_CONVEX_URL` (and
   `CONVEX_DEPLOYMENT` if you self-host the CLI/SST side) — all server-side
   keys stay in the Convex dashboard, not on the host.

After deploying, the `/download` page resolves the activation service URL
from the same Convex deployment automatically.

### Other free-tier hosts (Netlify / Render / Cloudflare Pages)

The app is a plain Vite SPA + Convex backend, so the same repo deploys on
any static host — no Vercel lock-in:

- **Netlify** — import the GitHub repo; build command `bun run build`, publish
  directory `dist`; add the SPA rewrite with a `netlify.toml`:

  ```toml
  [build]
    command = "bun run build"
    publish = "dist"

  [[redirects]]
    from = "/*"
    to = "/index.html"
    status = 200
  ```

- **Render** (static site) — point it at the repo, build `bun run build`,
  publish `dist`, and add a catch-all rewrite to `/index.html` (SPA fallback)
  in the Render dashboard → Redirects/Rewrites.

- **Cloudflare Pages** — build `bun run build`, output `dist`. The deploy
  workflow writes the SPA `_redirects` file (`/* /index.html 200`) into `dist`
  before uploading; it is not part of the default build output because
  Cloudflare's Workers static-asset upload rejects it.

In every case add `VITE_CONVEX_URL` as an env var on the host. The backend
(Convex functions, activation endpoint, mail, Telegram, desktop-download
passwords) runs entirely in your Convex deployment — the static host only
serves the web app.

### Automated deploys from GitHub (Vercel / Netlify / Cloudflare / Render)

[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) builds the SPA
once and publishes it to every host whose credentials are configured. It runs
after **CI** passes on `main`/`master`, or manually from **Actions → Deploy →
Run workflow**. A host whose secrets are absent is skipped, so the repo never
breaks because one provider is not set up, and nothing is committed — the
values live in **Settings → Secrets and variables → Actions**.

| Host | Secrets | Where to get them |
| --- | --- | --- |
| **Vercel** | `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | Vercel → Account Settings → Tokens; the org/project ids are in `.vercel/project.json` after `vercel link` |
| **Netlify** | `NETLIFY_AUTH_TOKEN`, `NETLIFY_SITE_ID` | Netlify → User settings → Applications → Personal access tokens; site → Site configuration → Site ID |
| **Cloudflare Pages** | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_PAGES_PROJECT` | Cloudflare profile → API Tokens (Pages: Edit); account id on the dashboard overview; project name from Workers & Pages |
| **Render** | `RENDER_DEPLOY_HOOK_URL` | Render dashboard → the static site → Settings → Deploy Hook |

The build also needs `VITE_CONVEX_URL`; add it as a repository **variable** (or
secret) with that name. The job fails early with a clear message when it is
missing instead of publishing a bundle that cannot reach the backend.


# Using Authentication (Important!)

You must follow these conventions when using authentication.

## Auth is already set up.

All convex authentication functions are already set up. The auth currently uses email OTP and anonymous users, but can support more.

The email OTP configuration is defined in `src/convex/auth/emailOtp.ts`. DO NOT MODIFY THIS FILE.

Also, DO NOT MODIFY THESE AUTH FILES: `src/convex/auth.config.ts` and `src/convex/auth.ts`.

## Using Convex Auth on the backend

On the `src/convex/users.ts` file, you can use the `getCurrentUser` function to get the current user's data.

## Using Convex Auth on the frontend

The `/auth` page is already set up to use auth. Navigate to `/auth` for all log in / sign up sequences.

You MUST use this hook to get user data. Never do this yourself without the hook:
```typescript
import { useAuth } from "@/hooks/use-auth";

const { isLoading, isAuthenticated, user, signIn, signOut } = useAuth();
```

## Protected Routes

The starter `/dashboard` route is protected with `RequireAuth`, which sends
signed-out users to `/auth?returnTo=<current route>`. Extend that page for the
product's authenticated experience, and reuse `RequireAuth` when adding another
protected route.

## Auth Page

The auth page is defined in `src/pages/Auth.tsx`. Send sign-in and sign-up actions
to `/auth`.

## Authorization

You can perform authorization checks on the frontend and backend.

On the frontend, you can use the `useAuth` hook to get the current user's data and authentication state.

You should also be protecting queries, mutations, and actions at the base level, checking for authorization securely.

## Adding a redirect after auth

The `/auth` route in `src/main.tsx` redirects to `/dashboard` by default. If the
product's main authenticated route is different, update `redirectAfterAuth` to
that route. A validated same-origin `returnTo` query parameter takes priority so
users can resume the protected page they originally requested. Never leave an
authenticated product redirecting back to the public landing page.

## Complete authenticated products

When the requested product implies accounts, a workspace, a dashboard, or other
signed-in functionality, the task is not complete with only a landing page and
auth form. Build the main authenticated experience, protect its route, and verify
that signing in reaches it.

# Frontend Conventions

You will be using the Vite frontend with React 19, Tailwind v4, and Shadcn UI.

Generally, pages should be in the `src/pages` folder, and components should be in the `src/components` folder.

Shadcn primitives are located in the `src/components/ui` folder and should be used by default.

## Page routing

Your page component should go under the `src/pages` folder.

When adding a page, update the react router configuration in `src/main.tsx` to include the new route you just added.

## Shad CN conventions

Follow these conventions when using Shad CN components, which you should use by default.
- Remember to use "cursor-pointer" to make the element clickable
- For title text, use the "tracking-tight font-bold" class to make the text more readable
- Always make apps MOBILE RESPONSIVE. This is important
- AVOID NESTED CARDS. Try and not to nest cards, borders, components, etc. Nested cards add clutter and make the app look messy.
- AVOID SHADOWS. Avoid adding any shadows to components. stick with a thin border without the shadow.
- Avoid skeletons; instead, use the loader2 component to show a spinning loading state when loading data.


## Landing Pages

You must always create good-looking designer-level styles to your application. 
- Make it well animated and fit a certain "theme", ie neo brutalist, retro, neumorphism, glass morphism, etc

Use known images and emojis from online.

If the user is logged in already, show the get started button to say "Dashboard" or "Profile" instead to take them there.

## Responsiveness and formatting

Make sure pages are wrapped in a container to prevent the width stretching out on wide screens. Always make sure they are centered aligned and not off-center.

Always make sure that your designs are mobile responsive. Verify the formatting to ensure it has correct max and min widths as well as mobile responsiveness.

- Always create sidebars for protected dashboard pages and navigate between pages
- Always create navbars for landing pages
- On these bars, the created logo should be clickable and redirect to the index page

## Animating with Framer Motion

You must add animations to components using Framer Motion. It is already installed and configured in the project.

To use it, import the `motion` component from `framer-motion` and use it to wrap the component you want to animate.


### Other Items to animate
- Fade in and Fade Out
- Slide in and Slide Out animations
- Rendering animations
- Button clicks and UI elements

Animate for all components, including on landing page and app pages.

## Three JS Graphics

Your app comes with three js by default. You can use it to create 3D graphics for landing pages, games, etc.


## Colors

You can override colors in: `src/index.css`

This uses the oklch color format for tailwind v4.

Always use these color variable names.

Make sure all ui components are set up to be mobile responsive and compatible with both light and dark mode.

Set theme using `dark` or `light` variables at the parent className.

## Styling and Theming

When changing the theme, always change the underlying theme of the shad cn components app-wide under `src/components/ui` and the colors in the index.css file.

Avoid hardcoding in colors unless necessary for a use case, and properly implement themes through the underlying shad cn ui components.

When styling, ensure buttons and clickable items have pointer-click on them (don't by default).

Always follow a set theme style and ensure it is tuned to the user's liking.

## Toasts

You should always use toasts to display results to the user, such as confirmations, results, errors, etc.

Use the shad cn Sonner component as the toaster. For example:

```
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
export function SonnerDemo() {
  return (
    <Button
      variant="outline"
      onClick={() =>
        toast("Event has been created", {
          description: "Sunday, December 03, 2023 at 9:00 AM",
          action: {
            label: "Undo",
            onClick: () => console.log("Undo"),
          },
        })
      }
    >
      Show Toast
    </Button>
  )
}
```

Remember to import { toast } from "sonner". Usage: `toast("Event has been created.")`

## Dialogs

Always ensure your larger dialogs have a scroll in its content to ensure that its content fits the screen size. Make sure that the content is not cut off from the screen.

Ideally, instead of using a new page, use a Dialog instead. 

# Using the Convex backend

You will be implementing the convex backend. Follow your knowledge of convex and the documentation to implement the backend.

## The Convex Schema

You must correctly follow the convex schema implementation.

The schema is defined in `src/convex/schema.ts`.

Do not include the `_id` and `_creationTime` fields in your queries (it is included by default for each table).
Do not index `_creationTime` as it is indexed for you. Never have duplicate indexes.


## Convex Actions: Using CRUD operations

When running anything that involves external connections, you must use a convex action with "use node" at the top of the file.

You cannot have queries or mutations in the same file as a "use node" action file. Thus, you must use pre-built queries and mutations in other files.

You can also use the pre-installed internal crud functions for the database:

```ts
// in convex/users.ts
import { crud } from "convex-helpers/server/crud";
import schema from "./schema.ts";

export const { create, read, update, destroy } = crud(schema, "users");

// in some file, in an action:
const user = await ctx.runQuery(internal.users.read, { id: userId });

await ctx.runMutation(internal.users.update, {
  id: userId,
  patch: {
    status: "inactive",
  },
});
```


## Common Convex Mistakes To Avoid

When using convex, make sure:
- Document IDs are referenced as `_id` field, not `id`.
- Document ID types are referenced as `Id<"TableName">`, not `string`.
- Document object types are referenced as `Doc<"TableName">`.
- Keep schemaValidation to false in the schema file.
- You must correctly type your code so that it passes the type checker.
- You must handle null / undefined cases of your convex queries for both frontend and backend, or else it will throw an error that your data could be null or undefined.
- Always use the `@/folder` path, with `@/convex/folder/file.ts` syntax for importing convex files.
- This includes importing generated files like `@/convex/_generated/server`, `@/convex/_generated/api`
- Remember to import functions like useQuery, useMutation, useAction, etc. from `convex/react`
- NEVER have return type validators.
