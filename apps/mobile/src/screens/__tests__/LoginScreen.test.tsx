import { Alert } from "react-native";
import { render, fireEvent, waitFor, act } from "@testing-library/react-native";
import { LoginScreen } from "../LoginScreen";
import { TwoFactorRequiredError } from "../../api/client";

jest.setTimeout(30000);

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: any) => children,
}));

jest.mock("../../auth/AuthContext", () => ({
  useAuth: jest.fn(),
}));

import { useAuth } from "../../auth/AuthContext";
const mockUseAuth = useAuth as jest.Mock;

let alertSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  mockUseAuth.mockReturnValue({ login: jest.fn() });
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
});

afterEach(() => {
  alertSpy?.mockRestore();
});

describe("LoginScreen — validation", () => {
  it("shows an error when email is empty and form is submitted", async () => {
    const { getByText } = await render(<LoginScreen />);
    await act(async () => {
      fireEvent.press(getByText("Sign In"));
    });
    await waitFor(() => expect(getByText(/Email is required/)).toBeTruthy());
  });

  it("shows an error for an invalid email format", async () => {
    const { getByText, getByPlaceholderText } = await render(<LoginScreen />);
    await act(async () => {
      fireEvent.changeText(getByPlaceholderText("name@company.com"), "not-an-email");
    });
    await act(async () => {
      fireEvent.press(getByText("Sign In"));
    });
    await waitFor(() => expect(getByText(/Invalid email address/)).toBeTruthy());
  });

  it("shows an error when password is empty", async () => {
    const { getByText, getByPlaceholderText } = await render(<LoginScreen />);
    await act(async () => {
      fireEvent.changeText(getByPlaceholderText("name@company.com"), "admin@jokas.local");
    });
    await act(async () => {
      fireEvent.press(getByText("Sign In"));
    });
    await waitFor(() => expect(getByText(/Password is required/)).toBeTruthy());
  });

  it("shows an error when password is too short", async () => {
    const { getByText, getByPlaceholderText } = await render(<LoginScreen />);
    await act(async () => {
      fireEvent.changeText(getByPlaceholderText("name@company.com"), "admin@jokas.local");
    });
    await act(async () => {
      fireEvent.changeText(getByPlaceholderText("••••••••"), "abc");
    });
    await act(async () => {
      fireEvent.press(getByText("Sign In"));
    });
    await waitFor(() => expect(getByText(/Password too short/)).toBeTruthy());
  });
});

describe("LoginScreen — two-factor code", () => {
  async function signInUntilCodeStep(loginFn: jest.Mock, twoFactorFn: jest.Mock) {
    mockUseAuth.mockReturnValue({ login: loginFn, loginTwoFactor: twoFactorFn });
    const screen = await render(<LoginScreen />);
    await act(async () => {
      fireEvent.changeText(screen.getByPlaceholderText("name@company.com"), "admin@jokas.local");
    });
    await act(async () => {
      fireEvent.changeText(screen.getByPlaceholderText("••••••••"), "Password1");
    });
    await act(async () => {
      fireEvent.press(screen.getByText("Sign In"));
    });
    return screen;
  }

  it("asks for the code when the account needs one, then signs in with it", async () => {
    const loginFn = jest.fn().mockRejectedValueOnce(new TwoFactorRequiredError("chal-1"));
    const twoFactorFn = jest.fn().mockResolvedValueOnce(undefined);
    const screen = await signInUntilCodeStep(loginFn, twoFactorFn);
    await waitFor(() => expect(screen.getByPlaceholderText("6-digit code")).toBeTruthy());
    expect(alertSpy).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.changeText(screen.getByPlaceholderText("6-digit code"), "123456");
    });
    await act(async () => {
      fireEvent.press(screen.getByText("Verify"));
    });
    await waitFor(() => expect(twoFactorFn).toHaveBeenCalledWith("chal-1", "123456"));
  });

  it("shows an alert when the code is wrong and stays on the code step", async () => {
    const loginFn = jest.fn().mockRejectedValueOnce(new TwoFactorRequiredError("chal-2"));
    const twoFactorFn = jest.fn().mockRejectedValueOnce(new Error("That code did not work"));
    const screen = await signInUntilCodeStep(loginFn, twoFactorFn);
    await waitFor(() => expect(screen.getByPlaceholderText("6-digit code")).toBeTruthy());
    await act(async () => {
      fireEvent.changeText(screen.getByPlaceholderText("6-digit code"), "000000");
    });
    await act(async () => {
      fireEvent.press(screen.getByText("Verify"));
    });
    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith("Sign-in failed", "That code did not work"));
    expect(screen.getByPlaceholderText("6-digit code")).toBeTruthy();
  });
});

describe("LoginScreen — submission", () => {
  it("calls login with trimmed, lowercased email on valid input", async () => {
    const loginFn = jest.fn().mockResolvedValueOnce(undefined);
    mockUseAuth.mockReturnValue({ login: loginFn });

    const { getByText, getByPlaceholderText } = await render(<LoginScreen />);
    await act(async () => {
      fireEvent.changeText(getByPlaceholderText("name@company.com"), "  Admin@Jokas.LOCAL  ");
    });
    await act(async () => {
      fireEvent.changeText(getByPlaceholderText("••••••••"), "Password1");
    });
    await act(async () => {
      fireEvent.press(getByText("Sign In"));
    });

    await waitFor(() => expect(loginFn).toHaveBeenCalledWith("admin@jokas.local", "Password1"));
  });

  it("shows an Alert when login throws an error", async () => {
    const loginFn = jest.fn().mockRejectedValueOnce(new Error("Invalid credentials"));
    mockUseAuth.mockReturnValue({ login: loginFn });

    const { getByText, getByPlaceholderText } = await render(<LoginScreen />);
    await act(async () => {
      fireEvent.changeText(getByPlaceholderText("name@company.com"), "admin@jokas.local");
    });
    await act(async () => {
      fireEvent.changeText(getByPlaceholderText("••••••••"), "WrongPassword");
    });
    await act(async () => {
      fireEvent.press(getByText("Sign In"));
    });

    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith("Sign-in failed", "Invalid credentials")
    );
  });
});
