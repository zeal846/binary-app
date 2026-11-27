// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// vi.hoisted guarantees the mock instances exist before the (hoisted)
// vi.mock factories run, so the component and the assertions observe the
// exact same function objects. The api refs are plain distinguishable objects
// because the real `api` is an opaque anyApi proxy.
const {
  authState,
  searchParamsRef,
  createAccountRef,
  setPasswordRef,
  isRegisteredRef,
  verifyGuestPassphraseRef,
  verifyGuestPassphraseMock,
  signInMock,
  createAccountMock,
  setPasswordMock,
  signOutMock,
  isRegisteredMock,
  navigateMock,
} = vi.hoisted(() => {
  // Mutable auth state so tests can simulate an already-authenticated user
  // arriving at /auth (the auto-redirect edge) and the forgot-password guard.
  const authState = { isLoading: false, isAuthenticated: false };
  // Mutable URL search params so tests can exercise the `returnTo` path.
  const searchParamsRef = { current: new URLSearchParams() };
  return {
    authState,
    searchParamsRef,
    createAccountRef: { functionName: "auth/register:createAccount" },
    setPasswordRef: { functionName: "auth/register:setPassword" },
    isRegisteredRef: { functionName: "auth/register:isRegistered" },
    verifyGuestPassphraseRef: { functionName: "operator:verifyGuestAccessPassphrase" },
    verifyGuestPassphraseMock: vi.fn().mockResolvedValue({ ok: true }),
    signInMock: vi.fn().mockResolvedValue({ signingIn: true }),
    createAccountMock: vi.fn().mockResolvedValue({ ok: true }),
    setPasswordMock: vi.fn().mockResolvedValue({ ok: true }),
    signOutMock: vi.fn().mockResolvedValue(undefined),
    isRegisteredMock: vi.fn().mockResolvedValue(true),
    navigateMock: vi.fn(),
  };
});

vi.mock("@/convex/_generated/api", () => ({
  api: {
    auth: {
      register: {
        createAccount: createAccountRef,
        setPassword: setPasswordRef,
        isRegistered: isRegisteredRef,
      },
    },
    // The WhatsApp channel button (rendered by the auth page) queries the
    // encrypted channel links — a distinct sentinel object so the mocked
    // useQuery can return [] and the button renders its graceful fallback.
    // The guest-code dialog (operator guest access) reads the same operator
    // namespace for its code request/verify calls.
    operator: {
      getWhatsAppLinks: { functionName: "operator:getWhatsAppLinks" },
      requestOperatorGuestCode: {
        functionName: "operator:requestOperatorGuestCode",
      },
      verifyOperatorGuestCode: {
        functionName: "operator:verifyOperatorGuestCode",
      },
      verifyGuestAccessPassphrase: verifyGuestPassphraseRef,
    },
  },
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    isLoading: authState.isLoading,
    isAuthenticated: authState.isAuthenticated,
    user: null,
    signIn: signInMock,
    signOut: signOutMock,
  }),
}));

vi.mock("convex/react", () => ({
  // The WhatsApp channel button (rendered by the auth page) reads the
  // encrypted channel links from Convex — return an empty list so the mock
  // renders the graceful fallback instead of crashing.
  useQuery: () => [],
  useAction: () => async () => ({ ok: true }),
  useMutation: (ref: unknown) =>
    ref === createAccountRef
      ? createAccountMock
      : ref === setPasswordRef
        ? setPasswordMock
        : ref === verifyGuestPassphraseRef
          ? verifyGuestPassphraseMock
          : setPasswordMock,
  useConvex: () => ({ query: isRegisteredMock }),
}));

vi.mock("react-router", () => ({
  useNavigate: () => navigateMock,
  useSearchParams: () => [searchParamsRef.current, vi.fn()],
}));

import AuthPage from "@/pages/Auth";

afterEach(() => {
  // Restore the mutable auth state + search params for the next test.
  authState.isLoading = false;
  authState.isAuthenticated = false;
  searchParamsRef.current = new URLSearchParams();
  sessionStorage.clear();
});

describe("Auth sign-up flow", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders the email + password login bars, the preferred email + password bars, the forgot-password link, and the inline Reset/Sign up buttons — with no guest access", () => {
    render(<AuthPage />);
    expect(
      screen.getByPlaceholderText("Registered email address"),
    ).toBeInTheDocument();
    // Second field under the login email — the valid password.
    expect(screen.getByPlaceholderText("Password")).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText("Preferred email address"),
    ).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText(/preferred password/i),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /forgot password/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /reset/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sign up/i })).toBeInTheDocument();
    // The auth page for a subscriber's access must NOT contain guest access.
    expect(
      screen.queryByRole("button", { name: /continue as guest/i }),
    ).not.toBeInTheDocument();
  });

  it("shows the password rules checklist and blocks a weak password", async () => {
    render(<AuthPage />);
    const password = screen.getByPlaceholderText(/preferred password/i);
    fireEvent.change(password, { target: { value: "short1" } });
    // Checklist appears with all four rules listed.
    expect(screen.getByText("8+ characters")).toBeInTheDocument();
    expect(screen.getByText("1 capital letter")).toBeInTheDocument();
    expect(screen.getByText("1 number")).toBeInTheDocument();
    expect(screen.getByText("1 special symbol")).toBeInTheDocument();

    fireEvent.change(
      screen.getByPlaceholderText("Preferred email address"),
      { target: { value: "trader@binary.ai" } },
    );
    fireEvent.click(screen.getByRole("button", { name: /sign up/i }));

    expect(
      screen.getByText(/password must be at least 8 characters/i),
    ).toBeInTheDocument();
    expect(createAccountMock).not.toHaveBeenCalled();
  });

  it("creates the account in the backend, completes the EmailOTP step, and shows the Congratulations popup, then returns to sign-in", async () => {
    render(<AuthPage />);
    fireEvent.change(
      screen.getByPlaceholderText("Preferred email address"),
      { target: { value: "trader@binary.ai" } },
    );
    fireEvent.change(screen.getByPlaceholderText(/preferred password/i), {
      target: { value: "GoldTrades1!" },
    });
    fireEvent.click(screen.getByRole("button", { name: /sign up/i }));

    // The account is created in the backend — the email becomes registered.
    await waitFor(() => {
      expect(createAccountMock).toHaveBeenCalledWith({
        email: "trader@binary.ai",
        password: "GoldTrades1!",
      });
    });

    // EmailOTP must follow "Sign up" for its completion — a verification
    // code is emailed to the address before the account is fully live.
    await waitFor(() => {
      expect(signInMock).toHaveBeenCalledWith("email-otp", {
        email: "trader@binary.ai",
      });
    });
    expect(await screen.findByText("Check your email")).toBeInTheDocument();

    // Verify the emailed code — this completes the sign-up OTP step.
    const otpInput = document.querySelector(
      "input[data-input-otp]",
    ) as HTMLInputElement | null;
    expect(otpInput).not.toBeNull();
    fireEvent.change(otpInput as HTMLInputElement, {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: /verify code/i }));

    // The popup shows the congratulations message.
    expect(
      await screen.findByText("Congratulations!!!"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/your account has been successfully created/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/go back and enter your registered email address/i),
    ).toBeInTheDocument();

    // Closing the popup returns to the sign-in card (no auto-navigation).
    fireEvent.click(screen.getByRole("button", { name: /go back to sign in/i }));
    await waitFor(() => {
      expect(
        screen.queryByText("Congratulations!!!"),
      ).not.toBeInTheDocument();
    });
    expect(
      screen.getByPlaceholderText("Preferred email address"),
    ).toHaveValue("");
    expect(screen.getByPlaceholderText(/preferred password/i)).toHaveValue("");
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("surfaces the backend rejection when the email is already registered", async () => {
    createAccountMock.mockRejectedValueOnce(
      new Error("This email is already registered. Sign in below instead."),
    );
    render(<AuthPage />);
    fireEvent.change(
      screen.getByPlaceholderText("Preferred email address"),
      { target: { value: "trader@binary.ai" } },
    );
    fireEvent.change(screen.getByPlaceholderText(/preferred password/i), {
      target: { value: "GoldTrades1!" },
    });
    fireEvent.click(screen.getByRole("button", { name: /sign up/i }));

    expect(
      await screen.findByText(/already registered/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Congratulations!!!"),
    ).not.toBeInTheDocument();
  });
});

describe("Auth sign-in (registered email + valid password → direct access)", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("grants direct access to the terminal for a registered email + valid password", async () => {
    isRegisteredMock.mockResolvedValue(true);
    render(<AuthPage />);

    fireEvent.change(
      screen.getByPlaceholderText("Registered email address"),
      { target: { value: "trader@binary.ai" } },
    );
    fireEvent.change(screen.getByPlaceholderText("Password"), {
      target: { value: "GoldTrades1!" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));

    await waitFor(() => {
      expect(signInMock).toHaveBeenCalledWith("direct-email", {
        email: "trader@binary.ai",
        password: "GoldTrades1!",
      });
    });
    // After direct-email validation, an OTP is sent and the view switches
    // to the OTP input — navigate is NOT called yet.
    await waitFor(() => {
      expect(signInMock).toHaveBeenCalledWith("email-otp", {
        email: "trader@binary.ai",
      });
    });
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("blocks an unregistered email or wrong password with a friendly error", async () => {
    signInMock.mockResolvedValueOnce({ signingIn: false });
    render(<AuthPage />);

    fireEvent.change(
      screen.getByPlaceholderText("Registered email address"),
      { target: { value: "nobody@binary.ai" } },
    );
    fireEvent.change(screen.getByPlaceholderText("Password"), {
      target: { value: "wrong-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));

    expect(
      await screen.findByText(/invalid email or password/i),
    ).toBeInTheDocument();
    expect(navigateMock).not.toHaveBeenCalled();
  });
});

describe("Auth forgot-password flow", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("verifies the email via OTP and lets the user set a new password", async () => {
    render(<AuthPage />);
    fireEvent.click(
      screen.getByRole("button", { name: /forgot password/i }),
    );

    // Forgot-email step: only registered emails get a reset code.
    expect(
      screen.getByText("Reset your password"),
    ).toBeInTheDocument();
    fireEvent.change(
      screen.getByPlaceholderText("Registered email address"),
      { target: { value: "trader@binary.ai" } },
    );
    fireEvent.click(screen.getByRole("button", { name: /send reset code/i }));

    await waitFor(() => {
      expect(isRegisteredMock).toHaveBeenCalledWith(isRegisteredRef, {
        email: "trader@binary.ai",
      });
      expect(signInMock).toHaveBeenCalledWith("email-otp", {
        email: "trader@binary.ai",
      });
    });
    expect(await screen.findByText("Check your email")).toBeInTheDocument();

    // Verify the OTP — ownership proven, no navigation yet.
    const otpInput = document.querySelector(
      "input[data-input-otp]",
    ) as HTMLInputElement | null;
    expect(otpInput).not.toBeNull();
    fireEvent.change(otpInput as HTMLInputElement, {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: /verify code/i }));

    await waitFor(() => {
      // The OTP verification passes the form's FormData (hidden email + code).
      expect(signInMock).toHaveBeenCalledWith("email-otp", expect.any(FormData));
      const formData = signInMock.mock.calls
        .map(([, arg]) => arg)
        .find((arg): arg is FormData => arg instanceof FormData);
      expect(formData?.get("email")).toBe("trader@binary.ai");
      expect(formData?.get("code")).toBe("123456");
    });
    expect(
      await screen.findByText("Set a new password"),
    ).toBeInTheDocument();
    expect(navigateMock).not.toHaveBeenCalled();

    // Weak new password is rejected.
    fireEvent.change(
      screen.getByPlaceholderText("New password (min 8 chars)"),
      { target: { value: "short1" } },
    );
    fireEvent.change(
      screen.getByPlaceholderText("Confirm new password"),
      { target: { value: "short1" } },
    );
    fireEvent.click(screen.getByRole("button", { name: /update password/i }));
    expect(
      screen.getByText(/password must be at least 8 characters/i),
    ).toBeInTheDocument();
    expect(setPasswordMock).not.toHaveBeenCalled();

    // Valid new password updates the stored hash, signs out, back to sign-in.
    fireEvent.change(
      screen.getByPlaceholderText("New password (min 8 chars)"),
      { target: { value: "NewGold1!Pass" } },
    );
    fireEvent.change(
      screen.getByPlaceholderText("Confirm new password"),
      { target: { value: "NewGold1!Pass" } },
    );
    fireEvent.click(screen.getByRole("button", { name: /update password/i }));

    await waitFor(() => {
      expect(setPasswordMock).toHaveBeenCalledWith({
        password: "NewGold1!Pass",
      });
      expect(signOutMock).toHaveBeenCalled();
    });
    expect(
      await screen.findByText(/password updated/i),
    ).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText("Registered email address"),
    ).toBeInTheDocument();
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("rejects a reset for an unregistered email", async () => {
    isRegisteredMock.mockResolvedValueOnce(false);
    render(<AuthPage />);
    fireEvent.click(
      screen.getByRole("button", { name: /forgot password/i }),
    );

    fireEvent.change(
      screen.getByPlaceholderText("Registered email address"),
      { target: { value: "nobody@binary.ai" } },
    );
    fireEvent.click(screen.getByRole("button", { name: /send reset code/i }));

    expect(
      await screen.findByText(/this email is not registered/i),
    ).toBeInTheDocument();
    expect(signInMock).not.toHaveBeenCalled();
  });
});

describe("Auth redirect edge", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("auto-redirects an already authenticated user away from /auth", async () => {
    authState.isAuthenticated = true;

    render(<AuthPage />);

    // The Auth effect fires once auth loading settles: signed-in users never
    // linger on the auth page.
    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith("/dashboard");
    });
  });

  it("honors the returnTo param when auto-redirecting", async () => {
    authState.isAuthenticated = true;
    searchParamsRef.current = new URLSearchParams("returnTo=%2Fanalytics");

    render(<AuthPage />);

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith("/analytics");
    });
  });

  it("ignores a cross-origin returnTo and falls back to the terminal", async () => {
    authState.isAuthenticated = true;
    searchParamsRef.current = new URLSearchParams(
      "returnTo=%2F%2Fevil.example%2Fphish",
    );

    render(<AuthPage />);

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith("/dashboard");
    });
  });

  it("respects the redirectAfterAuth prop as the fallback", async () => {
    authState.isAuthenticated = true;

    render(<AuthPage redirectAfterAuth="/dashboard" />);

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith("/dashboard");
    });
  });

  it("does NOT auto-redirect while the user is mid-forgot-password", async () => {
    render(<AuthPage />);
    fireEvent.click(
      screen.getByRole("button", { name: /forgot password/i }),
    );
    expect(screen.getByText("Reset your password")).toBeInTheDocument();

    // Auth state flips to authenticated during OTP verification — the forgot-
    // password flow must NOT yank the user to the terminal mid-password-change.
    authState.isAuthenticated = true;
    fireEvent.change(
      screen.getByPlaceholderText("Registered email address"),
      { target: { value: "trader@binary.ai" } },
    );
    fireEvent.click(screen.getByRole("button", { name: /send reset code/i }));
    expect(await screen.findByText("Check your email")).toBeInTheDocument();

    expect(navigateMock).not.toHaveBeenCalled();
    // The forgot-password view is still mounted.
    expect(screen.getByText("Check your email")).toBeInTheDocument();
  });
});

describe("Auth operator-only guest access", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    sessionStorage.clear();
  });

  it("hides Continue as guest without the operator marker, and shows it when the gate flagged the session", () => {
    // No marker → subscribers / visitors see no guest entry at all.
    render(<AuthPage />);
    expect(
      screen.queryByRole("button", { name: /continue as guest/i }),
    ).not.toBeInTheDocument();
    cleanup();

    // The gate page sets this marker only after a successful terminal-operator
    // unlock (email + passphrase) — the auth page then offers guest entry.
    sessionStorage.setItem("binary-ai-operator", "1");
    render(<AuthPage />);
    expect(
      screen.getByRole("button", { name: /continue as guest/i }),
    ).toBeInTheDocument();
  });

  it("opens the fresh-code popup first and signs in anonymously only after the code is verified", async () => {
    sessionStorage.setItem("binary-ai-operator", "1");
    searchParamsRef.current = new URLSearchParams("returnTo=/dashboard");
    render(<AuthPage />);

    // The guest button is disabled until the hidden passphrase is verified.
    const guestBtn = screen.getByRole("button", { name: /continue as guest/i });
    expect(guestBtn).toBeDisabled();

    // Enter and verify the hidden passphrase first.
    const passphraseInput = screen.getByPlaceholderText("Enter access passphrase");
    fireEvent.change(passphraseInput, { target: { value: (process.env.GUEST_PASSPHRASE ?? "") } });
    fireEvent.click(screen.getByRole("button", { name: /verify passphrase/i }));
    await waitFor(() => expect(verifyGuestPassphraseMock).toHaveBeenCalled());
    await waitFor(() => expect(guestBtn).not.toBeDisabled());

    // Now clicking "Continue as guest" opens the fresh-code popup FIRST — no
    // anonymous session is created until the emailed code is verified.
    fireEvent.click(guestBtn);
    expect(
      await screen.findByText("Enter your reusable passcode"),
    ).toBeInTheDocument();
    expect(signInMock).not.toHaveBeenCalled();

    // A fresh code is auto-emailed on open; enter it once the input enables.
    const codeInput = screen.getByPlaceholderText("Type the code above");
    await waitFor(() => expect(codeInput).toBeEnabled());
    fireEvent.change(codeInput, { target: { value: "123456" } });
    fireEvent.click(
      screen.getByRole("button", { name: /verify & continue/i }),
    );

    // Only a verified code allows the anonymous guest session into the terminal.
    await waitFor(() => {
      expect(signInMock).toHaveBeenCalledWith("anonymous");
      expect(navigateMock).toHaveBeenCalledWith("/dashboard");
    });
  });
});
