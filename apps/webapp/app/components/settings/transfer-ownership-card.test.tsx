import type {
  AnchorHTMLAttributes,
  FormHTMLAttributes,
  PropsWithChildren,
} from "react";
import { OrganizationRoles } from "@prisma/client";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createLayoutLoaderData, OWNER_EMAIL } from "@factories";
import { TooltipProvider } from "../shared/tooltip";

// ── Mocks ──────────────────────────────────────────────

const mockUseRouteLoaderData = vi.fn();
const mockUseActionData = vi.fn();
const mockUseNavigation = vi.fn(() => ({ state: "idle" as const }));

// why: isolate component from react-router hooks that depend on a running router
vi.mock("react-router", async () => {
  const actual = (await vi.importActual("react-router")) as Record<
    string,
    unknown
  >;
  return {
    ...actual,
    useRouteLoaderData: (...args: unknown[]) => mockUseRouteLoaderData(...args),
    useActionData: () => mockUseActionData(),
    useNavigation: () => mockUseNavigation(),
    Form: ({
      children,
      ...props
    }: PropsWithChildren<FormHTMLAttributes<HTMLFormElement>>) => (
      <form {...props}>{children}</form>
    ),
    Link: ({
      to,
      children,
      ...rest
    }: PropsWithChildren<
      AnchorHTMLAttributes<HTMLAnchorElement> & { to?: unknown }
    >) => (
      <a {...rest} href={typeof to === "string" ? to : undefined}>
        {children}
      </a>
    ),
  };
});

// ── Component under test ──
// Dynamic import must come AFTER the vi.mock() calls above so the mocks are
// in place before transfer-ownership-card.tsx (and its transitive deps) load.

const { default: TransferOwnershipCard } = await import(
  "./transfer-ownership-card"
);

// ── Test data ──────────────────────────────────────────

const admin = {
  id: "admin-1",
  firstName: "Julia",
  lastName: "Mink",
  displayName: null,
  email: "julia@example.com",
};

const noSubscription = {
  hasActiveSubscription: false,
  subscriptions: [],
  tierId: null,
};

function renderCard({
  layoutData = createLayoutLoaderData(),
  admins = [admin],
  isPersonalWorkspace = false,
}: {
  layoutData?: ReturnType<typeof createLayoutLoaderData>;
  admins?: (typeof admin)[];
  isPersonalWorkspace?: boolean;
} = {}) {
  mockUseRouteLoaderData.mockReturnValue(layoutData);

  return render(
    <TooltipProvider>
      <TransferOwnershipCard
        admins={admins}
        ownerSubscriptionInfo={noSubscription}
        ownerOtherTeamWorkspacesCount={0}
        premiumIsEnabled={false}
        isPersonalWorkspace={isPersonalWorkspace}
      />
    </TooltipProvider>
  );
}

// ── Tests ──────────────────────────────────────────────

describe("TransferOwnershipCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseActionData.mockReturnValue(undefined);
    mockUseNavigation.mockReturnValue({ state: "idle" as const });
  });

  it("shows the transfer flow to the workspace owner", () => {
    renderCard({
      layoutData: createLayoutLoaderData({ roles: [OrganizationRoles.OWNER] }),
    });

    expect(
      screen.getByRole("button", { name: /转移所有权|转移工作空间所有权/ })
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /了解更多/ })).toHaveAttribute(
      "href",
      expect.stringContaining("transfer-workspace-ownership")
    );
  });

  it("tells non-owner members who can transfer instead of rendering nothing", () => {
    renderCard({
      layoutData: createLayoutLoaderData({ roles: [OrganizationRoles.ADMIN] }),
    });

    const explainer = screen.getByText(/只有工作空间所有者/, {
      selector: "p",
    });
    expect(explainer).toHaveTextContent(OWNER_EMAIL);
    // No transfer button for non-owners
    expect(
      screen.queryByRole("button", { name: /转移所有权|转移工作空间所有权/ })
    ).not.toBeInTheDocument();
  });

  it("still shows the transfer flow to Shelf admins who are not the owner", () => {
    renderCard({
      layoutData: createLayoutLoaderData({
        roles: [OrganizationRoles.ADMIN],
        isShelfAdmin: true,
      }),
    });

    expect(
      screen.getByRole("button", { name: /转移所有权|转移工作空间所有权/ })
    ).toBeInTheDocument();
  });

  it("explains the account-email alternative for personal workspaces", () => {
    renderCard({
      layoutData: createLayoutLoaderData({ roles: [OrganizationRoles.OWNER] }),
      isPersonalWorkspace: true,
    });

    expect(
      screen.getByText(/个人工作空间不能转移/, {
        selector: "p",
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /go to account settings/i })
    ).toHaveAttribute("href", "/account-details/general");
    expect(
      screen.queryByRole("button", { name: /转移所有权|转移工作空间所有权/ })
    ).not.toBeInTheDocument();
  });

  it("renders an inert transfer button when the workspace has no admins", async () => {
    const user = userEvent.setup();
    renderCard({
      layoutData: createLayoutLoaderData({ roles: [OrganizationRoles.OWNER] }),
      admins: [],
    });

    // why: disabled-with-reason buttons render without the `disabled`
    // attribute (HoverCard wrapper prevents the click instead), so we assert
    // the behavior — clicking must not open the transfer dialog.
    const button = screen.getByRole("button", { name: /转移所有权|转移工作空间所有权/ });
    await user.click(button);
    expect(screen.queryByText(/select new owner/i)).not.toBeInTheDocument();
  });
});
