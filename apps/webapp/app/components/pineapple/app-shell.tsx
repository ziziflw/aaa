import {
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  LogOut,
  Search,
  Settings,
  ShieldCheck
} from "lucide-react";
import type { ReactNode } from "react";
import { useMemo, useRef, useState } from "react";
import {
  Link,
  NavLink,
  useLocation,
  useNavigate,
  useSubmit,
} from "react-router";
import { Badge } from "~/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { Input } from "~/components/ui/input";
import { Separator } from "~/components/ui/separator";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
  SidebarTrigger,
} from "~/components/ui/sidebar";
import { cn } from "~/utils/cn";
import { NAV_GROUPS, filterNavForRole, pageTitleForPath } from "./nav";
import type { PineappleRole } from "./role";
import { ROLE_LABELS, getPineappleRole, isManagerLike } from "./role";

type OrganizationLite = {
  id: string;
  name: string;
  type?: string | null;
};

type UserLite = {
  firstName?: string | null;
  lastName?: string | null;
  displayName?: string | null;
  email?: string | null;
  profilePicture?: string | null;
};

export type PineappleShellProps = {
  user: UserLite;
  organizations: OrganizationLite[];
  currentOrganization: OrganizationLite;
  currentOrganizationId: string;
  roles?: string[] | null;
  pendingApprovalCount?: number;
  children: ReactNode;
};

function useCurrentRole(roles?: string[] | null) {
  return useMemo(() => getPineappleRole(roles), [roles]);
}

function isItemActive(pathname: string, href: string) {
  if (href === "/assets") {
    return pathname === "/assets" || /^\/assets\/[^/]+$/.test(pathname);
  }
  if (href === "/bookings") {
    return pathname === "/bookings" || /^\/bookings\/[^/]+/.test(pathname);
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

function Brand() {
  return (
    <Link
      to="/assets"
      className="flex items-center px-2 py-1 group-data-[collapsible=icon]:hidden"
    >
      <span className="whitespace-nowrap text-sm font-semibold leading-snug tracking-wide text-foreground">
        共享设备系统
      </span>
    </Link>
  );
}

function WorkspaceSwitcher({
  organizations,
  currentOrganization,
  canSwitch,
}: {
  organizations: OrganizationLite[];
  currentOrganization: OrganizationLite;
  canSwitch: boolean;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const orgInputRef = useRef<HTMLInputElement>(null);

  function switchOrganization(id: string) {
    if (!formRef.current || !orgInputRef.current) return;
    orgInputRef.current.value = id;
    formRef.current.submit();
  }

  if (!canSwitch) {
    return (
      <div className="flex w-full items-center gap-2 rounded-lg border border-border bg-white px-2.5 py-2 text-left group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:gap-0 group-data-[collapsible=icon]:border-0 group-data-[collapsible=icon]:bg-transparent group-data-[collapsible=icon]:px-0 group-data-[collapsible=icon]:py-1">
        <span className="grid size-8 shrink-0 place-items-center rounded-md bg-orange-50 text-primary">
          <Building2 className="size-4" />
        </span>
        <span className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
          <span className="block truncate text-sm font-medium text-foreground">
            {currentOrganization.name}
          </span>
          <span className="block text-[11px] text-muted-foreground">
            {currentOrganization.type === "PERSONAL"
              ? "个人空间"
              : "团队工作空间"}
          </span>
        </span>
      </div>
    );
  }

  return (
    <>
      <form
        ref={formRef}
        method="POST"
        action="/api/user/change-current-organization"
        className="hidden"
      >
        <input type="hidden" name="organizationId" ref={orgInputRef} />
      </form>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-lg border border-border bg-white px-2.5 py-2 text-left transition group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:gap-0 group-data-[collapsible=icon]:border-0 group-data-[collapsible=icon]:bg-transparent group-data-[collapsible=icon]:px-0 group-data-[collapsible=icon]:py-1 hover:bg-accent"
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-md bg-orange-50 text-primary">
              <Building2 className="size-4" />
            </span>
            <span className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
              <span className="block truncate text-sm font-medium text-foreground">
                {currentOrganization.name}
              </span>
              <span className="block text-[11px] text-muted-foreground">
                {currentOrganization.type === "PERSONAL"
                  ? "个人空间"
                  : "团队工作空间"}
              </span>
            </span>
            <ChevronDown className="size-4 shrink-0 text-muted-foreground group-data-[collapsible=icon]:hidden" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuLabel>切换工作空间</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {organizations.map((org) => (
            <DropdownMenuItem
              key={org.id}
              className="cursor-pointer gap-2"
              onSelect={() => switchOrganization(org.id)}
            >
              <Building2 className="size-4 text-muted-foreground" />
              <span className="flex-1 truncate">{org.name}</span>
              {org.id === currentOrganization.id ? (
                <Check className="size-4 text-primary" />
              ) : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

function SidebarNav({
  role,
  isPersonalWorkspace,
  pendingApprovalCount,
  onNavigate,
}: {
  role: PineappleRole;
  isPersonalWorkspace: boolean;
  pendingApprovalCount: number;
  onNavigate?: () => void;
}) {
  const { pathname } = useLocation();
  const groups = filterNavForRole(NAV_GROUPS, role, isPersonalWorkspace);

  return (
    <nav
      className="flex-1 space-y-5 overflow-y-auto px-2 py-3 group-data-[collapsible=icon]:px-1"
      id="navigation"
    >
      {groups.map((group) => (
        <div key={group.title}>
          <p className="px-2 pb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground group-data-[collapsible=icon]:hidden">
            {group.title}
          </p>
          <ul className="space-y-0.5">
            {group.items.map((item) => {
              const active = isItemActive(pathname, item.href);
              const showBadge =
                item.href === "/bookings" && pendingApprovalCount > 0;
              return (
                <li key={item.href}>
                  <NavLink
                    to={item.href}
                    onClick={onNavigate}
                    className={cn(
                      "flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0",
                      active
                        ? "bg-orange-50 font-medium text-primary"
                        : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"
                    )}
                  >
                    <item.icon className="size-4 shrink-0" />
                    <span className="flex-1 truncate group-data-[collapsible=icon]:hidden">
                      {item.title}
                    </span>
                    {showBadge ? (
                      <Badge className="h-5 min-w-5 rounded-full bg-primary px-1.5 text-[10px] text-white">
                        {pendingApprovalCount}
                      </Badge>
                    ) : null}
                  </NavLink>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function UserAvatar({ user, name }: { user: UserLite; name: string }) {
  const [failed, setFailed] = useState(false);
  if (user.profilePicture && !failed) {
    return (
      <img
        src={user.profilePicture}
        alt={name}
        onError={() => setFailed(true)}
        className="size-8 shrink-0 rounded-full object-cover"
      />
    );
  }
  return (
    <span className="grid size-8 shrink-0 place-items-center rounded-full bg-orange-100 text-sm font-semibold text-primary">
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

function UserMenu({
  user,
  role,
  compact,
}: {
  user: UserLite;
  role: PineappleRole;
  compact?: boolean;
}) {
  const submit = useSubmit();
  const name =
    user.displayName ||
    [user.firstName, user.lastName].filter(Boolean).join(" ") ||
    user.email ||
    "用户";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex items-center gap-2 rounded-lg text-left transition hover:bg-gray-50",
            compact
              ? "p-1"
              : "w-full border border-border p-2 group-data-[collapsible=icon]:border-0 group-data-[collapsible=icon]:p-1"
          )}
        >
          <UserAvatar user={user} name={name} />
          {!compact ? (
            <span className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
              <span className="block truncate text-sm font-medium">{name}</span>
              <span className="block truncate text-[11px] text-muted-foreground">
                {ROLE_LABELS[role]}
              </span>
            </span>
          ) : null}
          <ChevronDown className="size-4 text-muted-foreground group-data-[collapsible=icon]:hidden" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>
          <span className="block truncate">{name}</span>
          <span className="block truncate text-xs font-normal text-muted-foreground">
            {user.email}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild className="cursor-pointer">
          <Link to="/account-details">
            <Settings className="mr-2 size-4" />
            账户设置
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="cursor-pointer text-red-600"
          onSelect={() =>
            submit(
              { redirectTo: "/login" },
              { method: "post", action: "/logout" }
            )
          }
        >
          <LogOut className="mr-2 size-4" />
          退出登录
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SidebarBody({
  user,
  organizations,
  currentOrganization,
  role,
  pendingApprovalCount,
  onNavigate,
}: {
  user: UserLite;
  organizations: OrganizationLite[];
  currentOrganization: OrganizationLite;
  role: PineappleRole;
  pendingApprovalCount: number;
  onNavigate?: () => void;
}) {
  return (
    <>
      <SidebarHeader className="px-3 pb-2 pt-3 group-data-[collapsible=icon]:px-1">
        <Brand />
      </SidebarHeader>
      <div className="px-3 pb-2 group-data-[collapsible=icon]:px-1">
        <WorkspaceSwitcher
          organizations={organizations}
          currentOrganization={currentOrganization}
          canSwitch={isManagerLike(role)}
        />
      </div>
      <Separator />
      <SidebarContent>
        <SidebarNav
          role={role}
          isPersonalWorkspace={currentOrganization.type === "PERSONAL"}
          pendingApprovalCount={pendingApprovalCount}
          onNavigate={onNavigate}
        />
      </SidebarContent>
      <SidebarFooter className="border-t p-3 group-data-[collapsible=icon]:p-1">
        <UserMenu user={user} role={role} />
      </SidebarFooter>
    </>
  );
}

export function PineappleShell({
  user,
  organizations,
  currentOrganization,
  roles,
  pendingApprovalCount = 0,
  children,
}: PineappleShellProps) {
  const role = useCurrentRole(roles);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const title = pageTitleForPath(pathname);
  const isAssetSubpage = pathname.startsWith("/assets/");

  return (
    <>
      <Sidebar collapsible="icon" className="border-r bg-white">
        <SidebarBody
          user={user}
          organizations={organizations}
          currentOrganization={currentOrganization}
          role={role}
          pendingApprovalCount={pendingApprovalCount}
        />
      </Sidebar>

      <SidebarInset
        id="main-content"
        tabIndex={-1}
        className="min-w-0 bg-gray-50"
      >
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b bg-white/95 px-4 backdrop-blur md:px-6">
          <SidebarTrigger className="-ml-1" />
          <div className="hidden items-center gap-1.5 text-sm text-muted-foreground md:flex">
            <Link to="/assets" className="transition hover:text-foreground">
              共享设备系统
            </Link>
            <ChevronRight className="size-3.5" />
            {isAssetSubpage ? (
              <>
                <Link
                  to="/assets"
                  className="transition hover:text-foreground"
                >
                  设备列表
                </Link>
                <ChevronRight className="size-3.5" />
              </>
            ) : null}
            <span className="font-medium text-foreground">{title}</span>
          </div>

          <div className="ml-auto flex items-center gap-2">
            <form
              className="relative hidden sm:block"
              onSubmit={(event) => {
                event.preventDefault();
                const value = query.trim();
                void navigate(
                  value ? `/assets?s=${encodeURIComponent(value)}` : "/assets"
                );
              }}
            >
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索设备…"
                className="h-9 w-52 pl-8"
                aria-label="搜索设备"
              />
            </form>

            <Badge
              variant="outline"
              className="hidden items-center gap-1 border-orange-200 bg-orange-50 text-primary md:flex"
            >
              <ShieldCheck className="size-3.5" />
              {ROLE_LABELS[role]}
            </Badge>

            <UserMenu user={user} role={role} compact />
          </div>
        </header>

        <div
          className="mx-auto w-full min-w-0 p-4 md:p-6"
          key={pathname}
        >
          {children}
        </div>
      </SidebarInset>
    </>
  );
}
