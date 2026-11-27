// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// vi.hoisted guarantees the mock instances exist before the (hoisted)
// vi.mock factories run, so the component and the assertions observe the
// exact same function objects. The api refs are plain distinguishable objects
// because the real `api` is an opaque anyApi proxy.
const {
  ensureOperatorRef,
  validateOperatorRef,
  requestPassCodeRef,
  revealPassphraseRef,
  changePassphraseRef,
  verifySecondPassphraseRef,
  validateSubscriberRef,
  getSubscriberRef,
  submitSubscriptionRef,
  generateUploadUrlRef,
  submitSendPasscodeRef,
  sendSubscriberOtpRef,
  verifySubscriberOtpRef,
  narrationGetRef,
  ensureOperatorMock,
  validateOperatorMock,
  requestPassCodeMock,
  revealPassphraseMock,
  changePassphraseMock,
  verifySecondPassphraseMock,
  validateSubscriberMock,
  submitSubscriptionMock,
  generateUploadUrlMock,
  submitSendPasscodeMock,
  sendSubscriberOtpMock,
  verifySubscriberOtpMock,
  narrationGetMock,
  navigateMock,
} = vi.hoisted(() => ({
  ensureOperatorRef: { functionName: "operator:ensureOperator" },
  validateOperatorRef: { functionName: "operator:validateOperator" },
  requestPassCodeRef: { functionName: "operator:requestOperatorPassCode" },
  revealPassphraseRef: { functionName: "operator:revealOperatorPassphrase" },
  changePassphraseRef: { functionName: "operator:changeOperatorPassphrase" },
  verifySecondPassphraseRef: {
    functionName: "operator:verifyOperatorSecondPassphrase",
  },
  validateSubscriberRef: { functionName: "subscriptions:validateSubscriber" },
  getSubscriberRef: { functionName: "subscriptions:getSubscriber" },
  submitSubscriptionRef: { functionName: "subscriptions:submitSubscription" },
  generateUploadUrlRef: { functionName: "subscriptions:generateUploadUrl" },
  submitSendPasscodeRef: { functionName: "subscriptions:submitSendPasscode" },
  sendSubscriberOtpRef: { functionName: "subscriptions:sendSubscriberOtp" },
  verifySubscriberOtpRef: { functionName: "subscriptions:verifySubscriberOtp" },
  narrationGetRef: { functionName: "narration:getHowToNarration" },
  ensureOperatorMock: vi.fn().mockResolvedValue({ seeded: true }),
  validateOperatorMock: vi.fn().mockResolvedValue({ ok: false }),
  requestPassCodeMock: vi.fn().mockResolvedValue({ sent: true }),
  revealPassphraseMock: vi
    .fn()
    .mockResolvedValue({ passphrase: "Gizzard8-Unchanged-Lumber-Refurnish-Copartner" }),
  changePassphraseMock: vi.fn().mockResolvedValue({ ok: true }),
  verifySecondPassphraseMock: vi.fn().mockResolvedValue({ ok: true }),
  validateSubscriberMock: vi.fn().mockResolvedValue({ ok: false }),
  // The public action NEVER returns the plaintext code — only whether one
  // was issued for the email (the code is hidden + cryptographically secured).
  submitSubscriptionMock: vi
    .fn()
    .mockResolvedValue({ ok: true, passCodeIssued: true }),
  // Payment-receipt upload flow ("Send a passcode" — no code until confirm).
  generateUploadUrlMock: vi
    .fn()
    .mockResolvedValue("https://example.com/api/upload/storage-abc123"),
  submitSendPasscodeMock: vi
    .fn()
    .mockResolvedValue({ ok: true, passCode: null, delivered: false }),
  // No Cartesia key in tests → the how-to video falls back to the browser
  // TTS/timer path (the action is still requested with the six step bodies).
  sendSubscriberOtpMock: vi.fn().mockResolvedValue({ ok: true }),
  verifySubscriberOtpMock: vi.fn().mockResolvedValue({ ok: true }),
  narrationGetMock: vi.fn().mockResolvedValue({ available: false }),
  navigateMock: vi.fn(),
}));

vi.mock("@/convex/_generated/api", () => ({
  api: {
    operator: {
      ensureOperator: ensureOperatorRef,
      validateOperator: validateOperatorRef,
      requestOperatorPassCode: requestPassCodeRef,
      revealOperatorPassphrase: revealPassphraseRef,
      changeOperatorPassphrase: changePassphraseRef,
      verifyOperatorSecondPassphrase: verifySecondPassphraseRef,
    },
    subscriptions: {
      validateSubscriber: validateSubscriberRef,
      getSubscriber: getSubscriberRef,
      submitSubscription: submitSubscriptionRef,
      generateUploadUrl: generateUploadUrlRef,
      sendSubscriberOtp: sendSubscriberOtpRef,
      verifySubscriberOtp: verifySubscriberOtpRef,
    },
    // File-backed action lives in its own module → own api namespace.
    sendPasscode: {
      submitSendPasscode: submitSendPasscodeRef,
    },
    // Cartesia how-to narration (human-voice track for the gate video).
    narration: {
      getHowToNarration: narrationGetRef,
    },
  },
}));

vi.mock("convex/react", () => ({
  useMutation: (ref: unknown) => {
    switch (ref) {
      case ensureOperatorRef:
        return ensureOperatorMock;
      case validateOperatorRef:
        return validateOperatorMock;
      case revealPassphraseRef:
        return revealPassphraseMock;
      case changePassphraseRef:
        return changePassphraseMock;
      case verifySecondPassphraseRef:
        return verifySecondPassphraseMock;
      case validateSubscriberRef:
        return validateSubscriberMock;
      case generateUploadUrlRef:
        return generateUploadUrlMock;
      case sendSubscriberOtpRef:
        return sendSubscriberOtpMock;
      case verifySubscriberOtpRef:
        return verifySubscriberOtpMock;
      default:
        return vi.fn();
    }
  },
  // Mail-sending functions run as Convex ACTIONS on the client.
  useAction: (ref: unknown) => {
    switch (ref) {
      case requestPassCodeRef:
        return requestPassCodeMock;
      case submitSubscriptionRef:
        return submitSubscriptionMock;
      case submitSendPasscodeRef:
        return submitSendPasscodeMock;
      case narrationGetRef:
        return narrationGetMock;
      default:
        return vi.fn();
    }
  },
  // The "Send a passcode" payment path live-checks whether the entered email
  // is REGISTERED (only registered emails may pay; other issues accept any).
  useQuery: (ref: unknown, ...args: unknown[]) => {
    if (ref === getSubscriberRef) {
      const email = (args[0] as { email?: string } | undefined)?.email ?? "";
      return email === "jane@example.com"
        ? {
            subscribed: true,
            subscribedAt: Date.now(),
            status: "active",
            expiresAt: Date.now() + 72 * 60 * 60 * 1000,
            expired: false,
          }
        : {
            subscribed: false,
            subscribedAt: null,
            status: null,
            expiresAt: null,
            expired: false,
          };
    }
    return undefined;
  },
}));

vi.mock("react-router", () => ({
  useNavigate: () => navigateMock,
}));

import Gate from "@/pages/Gate";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("Gate page shell", () => {
  it("plays the how-to video WITH audio narration: mute control present and playback advances even without speech synthesis", () => {
    vi.useFakeTimers();
    try {
      render(<Gate />);

      // The player bar has a narration mute toggle (audio is ON by default).
      const mute = screen.getByTestId("howto-mute");
      expect(mute).toHaveAttribute("aria-label", "Mute narration");
      expect(mute).toHaveAttribute("aria-pressed", "true");
      fireEvent.click(mute);
      expect(mute).toHaveAttribute("aria-label", "Unmute narration");
      expect(mute).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(mute); // narration back on

      // The Cartesia track is requested with the six step bodies + voice
      // (cache-first backend; no key → fallback below).
      expect(narrationGetMock).toHaveBeenCalledWith({
        steps: expect.arrayContaining([expect.stringContaining("SUBSCRIBE NOW")]),
        voiceId: "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4",
      });
      const narrationArgs = narrationGetMock.mock.calls[0]?.[0];
      expect(narrationArgs?.steps).toHaveLength(6);

      // jsdom has no speechSynthesis — the player must still run: the timer
      // alone drives advancement (silent fallback, never a stall).
      fireEvent.click(screen.getByTestId("howto-toggle")); // play
      expect(screen.getByTestId("howto-step-indicator")).toHaveTextContent("1 / 6");
      act(() => {
        vi.advanceTimersByTime(4200); // step 1's full duration
      });
      expect(screen.getByTestId("howto-step-indicator")).toHaveTextContent("2 / 6");

      // Pausing freezes the timeline (no drift while paused).
      fireEvent.click(screen.getByTestId("howto-toggle")); // pause
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(screen.getByTestId("howto-step-indicator")).toHaveTextContent("2 / 6");
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders the thumbnail + SUBSCRIBE NOW button, the terminal operator dashboard and the subscriber dashboard, and seeds the operator", () => {
    render(<Gate />);

    // The uploaded thumbnail with the live SUBSCRIBE NOW button + wordmark.
    const thumbnail = screen.getByTestId("gate-thumbnail");
    expect(
      within(thumbnail).getByRole("button", { name: /open subscribe form/i }),
    ).toBeInTheDocument();
    expect(within(thumbnail).getByText("ONLINE")).toBeInTheDocument();
    expect(within(thumbnail).getByText("BINARY")).toBeInTheDocument();
    expect(within(thumbnail).getByText("TRADING")).toBeInTheDocument();

    // Terminal operator dashboard — email + passphrase fields.
    expect(screen.getByText("Terminal Operator")).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText("Terminal operator email"),
    ).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText("Terminal operator passphrase"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /unlock terminal/i }),
    ).toBeInTheDocument();

    // Subscriber dashboard — subscribing email + pass code fields.
    expect(screen.getByText("Subscriber")).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText("Email used for subscribing"),
    ).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText("Your unique pass code"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /unlock landing/i }),
    ).toBeInTheDocument();

    // The operator row is seeded on mount (idempotent backend mutation).
    expect(ensureOperatorMock).toHaveBeenCalled();
  });

  it("replaces the terminal operator console with the humanistic how-to video", () => {
    render(<Gate />);

    // The explainer player (humanistic avatar + controls) is on the gate page
    // in place of the Terminal Operator Console — which only appears on the
    // terminal page of the terminal operator, never here.
    expect(screen.getByTestId("howto-video")).toBeInTheDocument();
    expect(screen.getByTestId("howto-avatar")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("howto-video")).getByText(
        "How to subscribe & gain access",
      ),
    ).toBeInTheDocument();
    // Paused, the player shows BOTH a center play overlay and a control-bar
    // play button — at least one must exist.
    expect(
      screen.getAllByRole("button", { name: /play the how-to video/i }).length,
    ).toBeGreaterThan(0);
    expect(screen.getByTestId("howto-step-indicator")).toHaveTextContent("1 / 6");

    // The terminal operator console does NOT appear on the gate page.
    // (CardTitle renders a div, so the console is queried by its title text.)
    expect(
      screen.queryByText("Terminal Operator Console"),
    ).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Operator email")).not.toBeInTheDocument();
  });
});

describe("Gate terminal operator unlock", () => {
  it("rejects the wrong email/passphrase with an error and no navigation", async () => {
    validateOperatorMock.mockResolvedValueOnce({ ok: false });
    render(<Gate />);

    fireEvent.change(screen.getByPlaceholderText("Terminal operator email"), {
      target: { value: "shcstechy@gmail.com" },
    });
    fireEvent.change(
      screen.getByPlaceholderText("Terminal operator passphrase"),
      { target: { value: "wrong-passphrase" } },
    );
    fireEvent.click(screen.getByRole("button", { name: /unlock terminal/i }));

    expect(await screen.findByText(/invalid terminal operator email or passphrase/i))
      .toBeInTheDocument();
    expect(validateOperatorMock).toHaveBeenCalledWith({
      email: "shcstechy@gmail.com",
      passphrase: "wrong-passphrase",
    });
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("unlocks the landing page with the correct email + passphrase", async () => {
    validateOperatorMock.mockResolvedValueOnce({ ok: true });
    render(<Gate />);

    fireEvent.change(screen.getByPlaceholderText("Terminal operator email"), {
      target: { value: "shcstechy@gmail.com" },
    });
    fireEvent.change(
      screen.getByPlaceholderText("Terminal operator passphrase"),
      { target: { value: "Gizzard8-Unchanged-Lumber-Refurnish-Copartner" } },
    );
    fireEvent.click(screen.getByRole("button", { name: /unlock terminal/i }));

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith("/landing");
    });
    // The operator-verified flag lets the auth page offer "Continue as guest".
    expect(sessionStorage.getItem("binary-ai-operator")).toBe("1");
  });
});

describe("Gate subscriber unlock", () => {
  it("rejects a wrong email/pass-code pair and unlocks with the right one", async () => {
    validateSubscriberMock
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: true });
    // A prior operator session in this browser — a subscriber unlock must
    // clear the flag so the auth page never offers guest access to them.
    sessionStorage.setItem("binary-ai-operator", "1");
    render(<Gate />);

    const email = screen.getByPlaceholderText("Email used for subscribing");
    const code = screen.getByPlaceholderText("Your unique pass code");
    const unlock = screen.getByRole("button", { name: /unlock landing/i });

    // Wrong pair → friendly error.
    fireEvent.change(email, { target: { value: "jane@example.com" } });
    fireEvent.change(code, { target: { value: "000000" } });
    fireEvent.click(unlock);
    expect(
      await screen.findByText(/no matching subscription/i),
    ).toBeInTheDocument();
    expect(navigateMock).not.toHaveBeenCalled();

    // Correct pair → OTP step (not direct navigation).
    fireEvent.change(code, { target: { value: "483920" } });
    fireEvent.click(unlock);
    await waitFor(() => {
      expect(validateSubscriberMock).toHaveBeenLastCalledWith({
        email: "jane@example.com",
        code: "483920",
      });
      // After passcode validation, the OTP phase activates.
      expect(sendSubscriberOtpMock).toHaveBeenCalledWith({
        email: "jane@example.com",
      });
    });
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("shows the blocked message when the operator froze the pass code", async () => {
    validateSubscriberMock.mockResolvedValueOnce({ ok: false, blocked: true });
    render(<Gate />);

    fireEvent.change(screen.getByPlaceholderText("Email used for subscribing"), {
      target: { value: "jane@example.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("Your unique pass code"), {
      target: { value: "483920" },
    });
    fireEvent.click(screen.getByRole("button", { name: /unlock landing/i }));

    expect(
      await screen.findByText(/has been blocked by the terminal operator/i),
    ).toBeInTheDocument();
    expect(navigateMock).not.toHaveBeenCalled();
  });
});

describe("Gate subscribe popup (thumbnail)", () => {
  // Fills every field EXCEPT the subject (the dropdown stays unselected).
  const fillFields = () => {
    fireEvent.change(screen.getByPlaceholderText("Your full name"), {
      target: { value: "Jane Doe" },
    });
    fireEvent.change(screen.getByPlaceholderText("name@example.com"), {
      target: { value: "jane@example.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("City / country"), {
      target: { value: "Lagos" },
    });
    fireEvent.change(
      screen.getByPlaceholderText(/tell us about your subscription interest/i),
      { target: { value: "Please send access details." } },
    );
  };

  it("opens from SUBSCRIBE NOW with the subject dropdown, and keeps Submit disabled until everything is filled", async () => {
    render(<Gate />);
    fireEvent.click(screen.getByRole("button", { name: /open subscribe form/i }));
    expect(
      await screen.findByRole("heading", { name: /subscribe to the binary ai terminal/i }),
    ).toBeInTheDocument();

    // The subject line is a dropdown with exactly the three field names.
    const subject = screen.getByTestId("sub-subject");
    expect(subject.tagName).toBe("SELECT");
    expect(
      Array.from(subject.querySelectorAll("option")).map((o) => o.value),
    ).toEqual(["", "Request a passcode", "Send a passcode", "Other issues"]);

    // Submit stays disabled while any field is empty (including the subject).
    const submit = screen.getByRole("button", { name: /^submit$/i });
    expect(submit).toBeDisabled();
    fillFields();
    expect(submit).toBeDisabled(); // subject still unselected

    // Location has an auto-detect helper next to the input.
    expect(
      screen.getByRole("button", { name: /auto-detect/i }),
    ).toBeInTheDocument();

    fireEvent.change(subject, { target: { value: "Request a passcode" } });
    expect(submit).toBeEnabled();
  });

  it("collects all five fields and keeps the issued pass code hidden (request flow)", async () => {
    submitSubscriptionMock.mockResolvedValueOnce({ ok: true, passCodeIssued: true });
    render(<Gate />);

    fireEvent.click(screen.getByRole("button", { name: /open subscribe form/i }));
    expect(
      await screen.findByRole("heading", { name: /subscribe to the binary ai terminal/i }),
    ).toBeInTheDocument();
    fillFields();
    fireEvent.change(screen.getByTestId("sub-subject"), {
      target: { value: "Request a passcode" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^submit$/i }));

    await waitFor(() => {
      expect(submitSubscriptionMock).toHaveBeenCalledWith({
        fullName: "Jane Doe",
        email: "jane@example.com",
        location: "Lagos",
        subject: "Request a passcode",
        message: "Please send access details.",
      });
    });

    // Success panel: subscription received — the unique pass code is HIDDEN:
    // masked, never displayed, and there is no copy control anywhere.
    expect(
      await screen.findByText("Subscription received!"),
    ).toBeInTheDocument();
    expect(screen.getByText("••••••")).toBeInTheDocument();
    expect(screen.getByLabelText("Pass code hidden until payment is confirmed")).toBeInTheDocument();
    expect(screen.queryByLabelText("Copy pass code")).not.toBeInTheDocument();
    expect(screen.queryByText("483920")).not.toBeInTheDocument();
    expect(
      screen.getByText(/use this email \+ pass code/i),
    ).toBeInTheDocument();
  });

  it("keeps Submit disabled for 'Send a passcode' until a payment file is attached, then uploads + awaits confirmation", async () => {
    // The storage upload POST is a real fetch — keep the test hermetic.
    // Convex's one-time upload URL answers with { storageId } in the body.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ storageId: "storage-abc123" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    render(<Gate />);
    fireEvent.click(screen.getByRole("button", { name: /open subscribe form/i }));
    await screen.findByRole("heading", { name: /subscribe to the binary ai terminal/i });

    fillFields(); // jane@example.com is a REGISTERED email (backend hint)
    fireEvent.change(screen.getByTestId("sub-subject"), {
      target: { value: "Send a passcode" },
    });
    const submit = screen.getByRole("button", { name: /^submit$/i });
    expect(submit).toBeDisabled(); // file required
    expect(
      screen.getByText(/submit button stays disabled/i),
    ).toBeInTheDocument();

    // Attach a payment receipt (PNG) through the hidden file input.
    const file = new File(["receipt-bytes"], "receipt.png", {
      type: "image/png",
    });
    fireEvent.change(screen.getByTestId("subscribe-file"), {
      target: { files: [file] },
    });
    expect(submit).toBeEnabled(); // registered email + receipt + fields
    expect(screen.getByText(/receipt\.png/i)).toBeInTheDocument();

    fireEvent.click(submit);

    // The receipt is uploaded to Convex storage and handed to the action.
    await waitFor(() => {
      expect(generateUploadUrlMock).toHaveBeenCalled();
      expect(submitSendPasscodeMock).toHaveBeenCalledWith({
        fullName: "Jane Doe",
        email: "jane@example.com",
        location: "Lagos",
        message: "Please send access details.",
        attachmentStorageId: "storage-abc123",
        attachmentName: "receipt.png",
        attachmentType: "image/png",
      });
    });

    // No code is issued at this point — the success panel says the pass code
    // is only emailed after the operator confirms the payment in the backend.
    expect(
      await screen.findByText("Payment receipt received!"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/confirms your payment/i),
    ).toBeInTheDocument();
    expect(screen.queryByDisplayValue(/\d{6}/)).not.toBeInTheDocument();
  });

  it("blocks the 'Send a passcode' submit for an UNREGISTERED email even with a receipt", async () => {
    render(<Gate />);
    fireEvent.click(screen.getByRole("button", { name: /open subscribe form/i }));
    await screen.findByRole("heading", { name: /subscribe to the binary ai terminal/i });

    fillFields();
    // Switch to an email that is NOT in the backend subscriber registry.
    fireEvent.change(screen.getByPlaceholderText("name@example.com"), {
      target: { value: "stranger@example.com" },
    });
    fireEvent.change(screen.getByTestId("sub-subject"), {
      target: { value: "Send a passcode" },
    });
    const file = new File(["receipt-bytes"], "receipt.png", {
      type: "image/png",
    });
    fireEvent.change(screen.getByTestId("subscribe-file"), {
      target: { files: [file] },
    });

    const submit = screen.getByRole("button", { name: /^submit$/i });
    expect(submit).toBeDisabled(); // unregistered email → no payment path
    expect(
      screen.getByText(/not registered yet/i),
    ).toBeInTheDocument();
    expect(submitSendPasscodeMock).not.toHaveBeenCalled();
  });

  it("'Other issues' accepts BOTH registered and unregistered emails", async () => {
    submitSubscriptionMock.mockResolvedValueOnce({
      ok: true,
      passCodeIssued: false,
    });
    render(<Gate />);
    fireEvent.click(screen.getByRole("button", { name: /open subscribe form/i }));
    await screen.findByRole("heading", { name: /subscribe to the binary ai terminal/i });

    // Unregistered email — the Other-issues submit is still active.
    fillFields();
    fireEvent.change(screen.getByPlaceholderText("name@example.com"), {
      target: { value: "stranger@example.com" },
    });
    fireEvent.change(screen.getByTestId("sub-subject"), {
      target: { value: "Other issues" },
    });
    const submit = screen.getByRole("button", { name: /^submit$/i });
    expect(submit).toBeEnabled();
    expect(
      screen.queryByText(/not registered yet/i),
    ).not.toBeInTheDocument();

    fireEvent.click(submit);
    await waitFor(() => {
      expect(submitSubscriptionMock).toHaveBeenCalledWith({
        fullName: "Jane Doe",
        email: "stranger@example.com",
        location: "Lagos",
        subject: "Other issues",
        message: "Please send access details.",
      });
    });
    expect(
      await screen.findByText("Message sent to the terminal operator"),
    ).toBeInTheDocument();
  });

  it("forwards 'Other issues' to the operator with no pass code", async () => {
    submitSubscriptionMock.mockResolvedValueOnce({
      ok: true,
      passCodeIssued: false,
    });
    render(<Gate />);
    fireEvent.click(screen.getByRole("button", { name: /open subscribe form/i }));
    await screen.findByRole("heading", { name: /subscribe to the binary ai terminal/i });

    fillFields();
    fireEvent.change(screen.getByTestId("sub-subject"), {
      target: { value: "Other issues" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^submit$/i }));

    await waitFor(() => {
      expect(submitSubscriptionMock).toHaveBeenCalledWith({
        fullName: "Jane Doe",
        email: "jane@example.com",
        location: "Lagos",
        subject: "Other issues",
        message: "Please send access details.",
      });
    });
    expect(
      await screen.findByText("Message sent to the terminal operator"),
    ).toBeInTheDocument();
    expect(screen.queryByDisplayValue(/\d{6}/)).not.toBeInTheDocument();
  });

  it("closes the popup with the Close button", async () => {
    render(<Gate />);
    fireEvent.click(screen.getByRole("button", { name: /open subscribe form/i }));
    expect(
      await screen.findByRole("heading", { name: /subscribe to the binary ai terminal/i }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("subscribe-close"));
    await waitFor(() => {
      expect(
        screen.queryByRole("heading", { name: /subscribe to the binary ai terminal/i }),
      ).not.toBeInTheDocument();
    });
  });

  it("surfaces the backend rejection for an already-subscribed email", async () => {
    submitSubscriptionMock.mockRejectedValueOnce(
      new Error("This email is already subscribed. Use its pass code in the Subscriber dashboard below."),
    );
    render(<Gate />);
    fireEvent.click(screen.getByRole("button", { name: /open subscribe form/i }));
    await screen.findByRole("heading", { name: /subscribe to the binary ai terminal/i });

    fillFields();
    fireEvent.change(screen.getByTestId("sub-subject"), {
      target: { value: "Request a passcode" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^submit$/i }));

    expect(
      await screen.findByText(/already subscribed/i),
    ).toBeInTheDocument();
  });
});

describe("Gate forgot-passphrase (dynamic pass code)", () => {
  it("emails a pass code, verifies it, then reveals the passphrase after the second passphrase", async () => {
    render(<Gate />);

    fireEvent.click(
      screen.getByRole("button", { name: /forgot passphrase/i }),
    );
    expect(
      screen.getByRole("button", { name: /email me a pass code/i }),
    ).toBeInTheDocument();

    // Request the code — it is emailed to the stored operator email.
    fireEvent.click(screen.getByRole("button", { name: /email me a pass code/i }));
    await waitFor(() => {
      expect(requestPassCodeMock).toHaveBeenCalled();
    });
    expect(
      await screen.findByText(/a dynamic pass code was sent to the terminal operator email/i),
    ).toBeInTheDocument();

    // Step 1 — verify the emailed code (the backend decrypts with it).
    fireEvent.change(screen.getByPlaceholderText("6-digit pass code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: /verify code/i }));
    await waitFor(() => {
      expect(revealPassphraseMock).toHaveBeenCalledWith({ code: "123456" });
    });

    // Step 2 — the second default passphrase unlocks the actual reveal.
    fireEvent.change(
      await screen.findByPlaceholderText("Enter the second default passphrase"),
      { target: { value: "SecondGate!Pass42" } },
    );
    fireEvent.click(screen.getByRole("button", { name: /reveal passphrase/i }));
    await waitFor(() => {
      expect(verifySecondPassphraseMock).toHaveBeenCalledWith({
        passphrase: "SecondGate!Pass42",
      });
    });
    expect(
      await screen.findByDisplayValue("Gizzard8-Unchanged-Lumber-Refurnish-Copartner"),
    ).toBeInTheDocument();
  });

  it("changes the passphrase once the code AND the second passphrase verify", async () => {
    render(<Gate />);

    fireEvent.click(
      screen.getByRole("button", { name: /forgot passphrase/i }),
    );

    // Step 1 — verify the emailed code.
    fireEvent.change(screen.getByPlaceholderText("6-digit pass code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: /verify code/i }));
    await waitFor(() => {
      expect(revealPassphraseMock).toHaveBeenCalledWith({ code: "123456" });
    });

    // Step 2 — second default passphrase, then choose CHANGE.
    fireEvent.change(
      await screen.findByPlaceholderText("Enter the second default passphrase"),
      { target: { value: "SecondGate!Pass42" } },
    );
    fireEvent.click(screen.getByRole("button", { name: /change passphrase/i }));
    await waitFor(() => {
      expect(verifySecondPassphraseMock).toHaveBeenCalledWith({
        passphrase: "SecondGate!Pass42",
      });
    });

    // Step 3 — mismatched confirm is rejected before the backend call.
    fireEvent.change(
      screen.getByPlaceholderText(/new passphrase \(min 8 chars\)/i),
      { target: { value: "BrandNewOperator9!" } },
    );
    fireEvent.change(screen.getByPlaceholderText(/confirm new passphrase/i), {
      target: { value: "DifferentPass!" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save new passphrase/i }));
    expect(
      await screen.findByText(/passphrases do not match/i),
    ).toBeInTheDocument();
    expect(changePassphraseMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText(/confirm new passphrase/i), {
      target: { value: "BrandNewOperator9!" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save new passphrase/i }));
    await waitFor(() => {
      expect(changePassphraseMock).toHaveBeenCalledWith({
        code: "123456",
        newPassphrase: "BrandNewOperator9!",
      });
    });
    // Success lands back on step 1 where the status line renders.
    expect(
      await screen.findByText(/passphrase updated/i),
    ).toBeInTheDocument();
  });

  it("shows the backend error for an invalid pass code", async () => {
    revealPassphraseMock.mockRejectedValueOnce(
      new Error("Invalid or expired pass code."),
    );
    render(<Gate />);

    fireEvent.click(
      screen.getByRole("button", { name: /forgot passphrase/i }),
    );
    fireEvent.change(screen.getByPlaceholderText("6-digit pass code"), {
      target: { value: "000000" },
    });
    fireEvent.click(screen.getByRole("button", { name: /verify code/i }));

    expect(
      await screen.findByText(/invalid or expired pass code/i),
    ).toBeInTheDocument();
  });
});

describe("Gate subscriber unlock — expiry", () => {
  it("shows the expired message when the 72-hour validity window elapsed", async () => {
    validateSubscriberMock.mockResolvedValueOnce({ ok: false, expired: true });
    render(<Gate />);

    fireEvent.change(screen.getByPlaceholderText("Email used for subscribing"), {
      target: { value: "jane@example.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("Your unique pass code"), {
      target: { value: "483920" },
    });
    fireEvent.click(screen.getByRole("button", { name: /unlock landing/i }));

    expect(
      await screen.findByText(/has expired.*72 hours/i),
    ).toBeInTheDocument();
    expect(navigateMock).not.toHaveBeenCalled();
  });
});
