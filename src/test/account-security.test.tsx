// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route } from "@/routes/_authenticated/app.security";

const mocks = vi.hoisted(() => ({
  provider: "email",
  signIn: vi.fn(),
  updateUser: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
  useRouteContext: () => ({ user: { id: "fixture" } }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    isSuccess: true,
    data: {
      id: "fixture",
      email: "fixture@example.invalid",
      app_metadata: { provider: mocks.provider },
      identities: [{ provider: mocks.provider }],
    },
  }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { signInWithPassword: mocks.signIn, updateUser: mocks.updateUser } },
}));

const Security = Route.options.component!;
function fill() {
  fireEvent.change(screen.getByLabelText("Current password", { exact: true }), {
    target: { value: "Fixture-old!1" },
  });
  fireEvent.change(screen.getByLabelText("New password", { exact: true }), {
    target: { value: "Fixture-new!2" },
  });
  fireEvent.change(screen.getByLabelText("Confirm new password", { exact: true }), {
    target: { value: "Fixture-new!2" },
  });
}
describe("Authenticated account security", () => {
  beforeEach(() => {
    mocks.provider = "email";
    vi.resetAllMocks();
    mocks.signIn.mockResolvedValue({ data: { user: { id: "fixture" } }, error: null });
    mocks.updateUser.mockResolvedValue({ data: { user: { id: "fixture" } }, error: null });
  });
  afterEach(cleanup);
  it("shows inline confirmation only after the provider accepts the update", async () => {
    render(<Security />);
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(screen.getByRole("button", { name: "Please wait…" })).toBeDisabled();
    await screen.findByText("Your password has been changed.");
    expect(mocks.signIn).toHaveBeenCalledTimes(1);
    expect(mocks.updateUser).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByLabelText("Current password", { exact: true })).toHaveValue(""),
    );
  });
  it("shows a provider rejection without claiming success", async () => {
    mocks.updateUser.mockResolvedValue({ data: { user: null }, error: { code: "weak_password" } });
    render(<Security />);
    fill();
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    await screen.findByText(/new password does not meet the account security policy/);
    expect(screen.queryByText("Your password has been changed.")).toBeNull();
  });
  it("gives immediate feedback when fields are not completed", () => {
    render(<Security />);
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(screen.getByText(/Enter your current password/)).toBeVisible();
    expect(mocks.updateUser).not.toHaveBeenCalled();
  });
  it("offers provider guidance instead of a local password form for OAuth-only accounts", () => {
    mocks.provider = "google";
    render(<Security />);
    expect(screen.queryByLabelText("Current password", { exact: true })).toBeNull();
    expect(screen.getByText(/external sign-in provider/)).toBeVisible();
  });
});
