// Freebuff Sites worker for this Vite/React SPA.
// The platform provides env.ASSETS bound to the deployed build output, and
// SPA routing is handled by the deployment's `spa: true` asset configuration.
// `_redirects` is never part of the build output: Cloudflare's Workers
// static-asset upload rejects it (error 100324). The Cloudflare Pages deploy
// step writes it into dist/ itself, and Netlify/Vercel/Render declare their
// own SPA fallback config.
//
// `/api/gz/*` proxies the public GainzAlgo UDF candle feed same-origin (the
// upstream feed has no CORS headers). Only the read-only history endpoint is
// exposed. Vite's dev/preview proxy serves the same path locally.

const GAINZ_UDF_BASE = "https://gainzalgo.com/api/charts/udf/";
const GAINZ_PROXY_PATHS = new Set(["history"]);

async function proxyGainz(request, url) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(JSON.stringify({ s: "error", errmsg: "Method not allowed." }), {
      status: 405,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }
  const name = url.pathname.slice("/api/gz/".length);
  if (!GAINZ_PROXY_PATHS.has(name)) {
    return new Response(JSON.stringify({ s: "error", errmsg: "Not found." }), {
      status: 404,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  }
  const target = new URL(GAINZ_UDF_BASE + name);
  url.searchParams.forEach((value, key) => {
    target.searchParams.set(key, value);
  });
  try {
    const upstream = await fetch(target.toString(), {
      method: request.method,
      headers: {
        Accept: "application/json",
        "User-Agent": "ai-trade-bot-terminal/1.0",
      },
    });
    const body = await upstream.arrayBuffer();
    return new Response(body, {
      status: upstream.status,
      headers: {
        "content-type":
          upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  } catch {
    return new Response(
      JSON.stringify({ s: "error", errmsg: "The GainzAlgo feed is unreachable." }),
      {
        status: 502,
        headers: { "content-type": "application/json; charset=utf-8" },
      },
    );
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/gz/")) {
      return proxyGainz(request, url);
    }
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response("ASSETS binding not configured", { status: 500 });
  },
};
