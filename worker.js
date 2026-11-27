// Freebuff Sites worker for this Vite/React SPA.
// The platform provides env.ASSETS bound to the deployed build output, and
// SPA routing is handled by the deployment's `spa: true` asset configuration.
// `_redirects` is never part of the build output: Cloudflare's Workers
// static-asset upload rejects it (error 100324). The Cloudflare Pages deploy
// step writes it into dist/ itself, and Netlify/Vercel/Render declare their
// own SPA fallback config.

export default {
  async fetch(request, env) {
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response("ASSETS binding not configured", { status: 500 });
  },
};