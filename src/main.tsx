// Safety patch: React 19's logComponentRender passes non-cloneable objects (DOM
// nodes, functions, circular refs) to performance.measure(). This causes a
// DataCloneError that crashes the app. We monkey-patch performance.measure to
// silently swallow those specific errors without affecting real perf data.
(function patchPerformanceMeasure() {
  if (typeof Performance === "undefined") return;
  const nativeMeasure = Performance.prototype.measure;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Performance.prototype.measure = function (this: Performance, name: string, startMarkOrOptions?: string | PerformanceMeasureOptions, endMark?: string): PerformanceMeasure {
    try {
      return nativeMeasure.call(this, name, startMarkOrOptions, endMark);
    } catch (e: unknown) {
      if (e instanceof DOMException && e.name === "DataCloneError") {
        // Return a minimal PerformanceMeasure to satisfy the type contract
        return nativeMeasure.call(this, name);
      }
      throw e;
    }
  } as typeof Performance.prototype.measure;
})();

// Platform integration — load asynchronously so a package issue never crashes the app.
import("@vly-ai/integrations").catch(() => {});
import { Toaster } from "@/components/ui/sonner";
import { LauncherEntry } from "@/components/LauncherEntry";
import { RequireAuth } from "@/components/RequireAuth";
import { RequireGate } from "@/components/RequireGate";
import { VlyToolbar } from "../vly-toolbar-readonly.tsx";
import {
  initIntegrityGuard,
  stampAppRoot,
} from "@/lib/integrity-guard";
import {
  RootErrorBoundary,
  RouteLoading,
  RouteSyncer,
  ToolbarErrorBoundary,
} from "@/components/app-shell";
import { ConvexAuthProvider } from "@convex-dev/auth/react";
import { ConvexReactClient } from "convex/react";
import { ThemeProvider } from "next-themes";
import React, { StrictMode, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router";
import "./index.css";

// Lazy load route components for better code splitting
const Gate = lazy(() => import("./pages/Gate.tsx"));
const Landing = lazy(() => import("./pages/Landing.tsx"));
const AuthPage = lazy(() => import("./pages/Auth.tsx"));
const Dashboard = lazy(() => import("./pages/Dashboard.tsx"));
const Analytics = lazy(() => import("./pages/Analytics.tsx"));
const Download = lazy(() => import("./pages/Download.tsx"));
const NotFound = lazy(() => import("./pages/NotFound.tsx"));

// Safe Convex initialization — fall back to empty string if env var is missing
// so the app renders its error boundary instead of crashing the module loader.
const convexUrl = (import.meta.env.VITE_CONVEX_URL as string) || "";
const convex = new ConvexReactClient(convexUrl);

// Production integrity guard — stamps the genuine build marker on the app
// root and warns if a scraper/clone replaces the shell. No-op in dev.
initIntegrityGuard();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RootErrorBoundary>
      <ToolbarErrorBoundary>
        <VlyToolbar />
      </ToolbarErrorBoundary>
      <ConvexAuthProvider client={convex}>
        <ThemeProvider
          attribute="class"
          defaultTheme="dark"
          enableSystem={false}
          disableTransitionOnChange
        >
          <BrowserRouter>
            <LauncherEntry />
            <RouteSyncer />
            <Suspense fallback={<RouteLoading />}>
              <Routes>
                <Route path="/" element={<Gate />} />
                <Route
                  path="/landing"
                  element={
                    <RequireGate>
                      <Landing />
                    </RequireGate>
                  }
                />
                <Route
                  path="/auth"
                  element={<AuthPage redirectAfterAuth="/dashboard" />}
                />
                <Route
                  path="/dashboard"
                  element={
                    <RequireAuth>
                      <Dashboard />
                    </RequireAuth>
                  }
                />
                <Route
                  path="/analytics"
                  element={
                    <RequireAuth>
                      <Analytics />
                    </RequireAuth>
                  }
                />
                <Route path="/download" element={<Download />} />
                <Route path="*" element={<NotFound />} />
              </Routes>
            </Suspense>
          </BrowserRouter>
          <Toaster />
        </ThemeProvider>
      </ConvexAuthProvider>
    </RootErrorBoundary>
  </StrictMode>,
);

// Stamp the genuine-build marker after React has mounted its content.
stampAppRoot();
