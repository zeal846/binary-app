// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BROKERS } from "@/convex/lib/constants";
import { BrokerConnectDialog } from "@/components/brokers/BrokerConnectDialog";

// Controllable catalog: each test sets the rows it wants before rendering.
const catalogState = vi.hoisted(() => ({ rows: [] as unknown[] }));

// The dialog is backed by Convex — catalog comes from a query, the rest are no-ops.
vi.mock("convex/react", () => ({
  useQuery: () => catalogState.rows,
  useMutation: () => async () => {},
  useAction: () => async () => ({ ok: true, encrypted: false }),
  useConvex: () => ({}),
}));

// Funding sweep: keep the real isUsableLink helper, stub the session hook.
vi.mock("@/hooks/use-broker-funding", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/use-broker-funding")>();
  return {
    ...actual,
    useBrokerFunding: () => ({
      validation: null,
      status: "idle",
      resolveDeposit: () => "https://broker.example/deposit",
      resolveWithdraw: () => "https://broker.example/withdraw",
      refresh: vi.fn(),
    }),
  };
});

/** Build catalog rows exactly like api.brokers.catalog returns them. */
function catalogRows(statusMap: Record<string, "connected" | "disconnected">) {
  return BROKERS.map((b) => ({
    id: b.id,
    label: b.label,
    domain: b.domain,
    portalUrl: b.portalUrl,
    depositUrl: b.depositUrl,
    withdrawUrl: b.withdrawUrl,
    status: statusMap[b.id] ?? "disconnected",
    username: null,
    connectedAt: null,
    health: null,
    lastCheckedAt: null,
  }));
}

describe("BrokerConnectDialog sync-from-broker hint", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    catalogState.rows = [];
  });

  it("shows the sync hint in the connect panel and opens the broker cabinet", () => {
    catalogState.rows = catalogRows({});
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);

    render(<BrokerConnectDialog open onOpenChange={vi.fn()} />);

    const pocket = BROKERS.find((b) => b.id === "pocketoption")!;
    // Expand the Pocket Option sign-in panel.
    fireEvent.click(screen.getAllByRole("button", { name: /connect/i })[0]);

    // The connect panel carries the sync hint…
    expect(screen.getByText("Sync balance from broker")).toBeInTheDocument();

    // …and its action opens that broker's cabinet for balance matching.
    fireEvent.click(
      screen.getByRole("button", {
        name: new RegExp(`open ${pocket.label} cabinet`, "i"),
      }),
    );
    expect(openSpy).toHaveBeenCalledWith(
      pocket.portalUrl,
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("shows the compact sync strip for a connected broker and opens its cabinet", () => {
    catalogState.rows = catalogRows({ quotex: "connected" });
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);

    render(<BrokerConnectDialog open onOpenChange={vi.fn()} />);

    const quotex = BROKERS.find((b) => b.id === "quotex")!;
    // Connected broker gets the one-line sync strip.
    const strip = screen.getByText(/sync from broker — open cabinet/i);
    expect(strip).toBeInTheDocument();

    fireEvent.click(strip);
    expect(openSpy).toHaveBeenCalledWith(
      quotex.portalUrl,
      "_blank",
      "noopener,noreferrer",
    );
  });
});
