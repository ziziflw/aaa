/**
 * 菠萝中文后台外壳：侧边导航 + 顶栏 + 工作空间切换 + 用户菜单。
 *
 * 只替换展示层；路由、loader/action、权限与会话仍由 Shelf 原实现负责。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router";
import {
  Building2,
  Check,
  ChevronDown,
  ChevronRight,
  LogOut,
  Menu,
  Search,
  Settings,
  ShieldCheck,
} from "lucide-react";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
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
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "~/components/ui/sheet";
import { cn } from "~/utils/cn";
import { useLegacyI18n } from "./legacy-i18n";
import {
  NAV_GROUPS,
  filterNavForRole,
  pageTitleForPath,
} from "./nav";
import type { PineappleRole } from "./role";
import { ROLE_LABELS, getPineappleRole } from "./role";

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
};

export type PineappleShellProps = {
  user: UserLite;
  organizations: OrganizationLite[];
  currentOrganization: OrganizationLite;
  currentOrganizationId: string;
  roles?: string[] | null;
  pendingApprovalCount?: number;
  children: React.ReactNode;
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
    <Link to="/home" className="flex items-center gap-2.5 px-2">
      <img
        src="/static/images/pineapple.svg"
        alt="菠萝"
        width={36}
        height={36}
        className="size-9 shrink-0 object-contain"
      />
      <span className="flex flex-col leading-tight">
        <span className="text-base font-semibold tracking-wide text-foreground">
          菠萝
        </span>
        <span className="text-[11px] text-muted-foreground">
          共享设备预约与借还
        </span>
      </span>
    </Link>
  );
}

function WorkspaceSwitcher({
  organizations,
  currentOrganization,
}: {
  organizations: OrganizationLite[];
  currentOrganization: OrganizationLite;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const orgInputRef = useRef<HTMLInputElement>(null);

  function switchOrganization(id: string) {
    if (!formRef.current || !orgInputRef.current) return;
    orgInputRef.current.value = id;
    formRef.current.submit();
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
            className="flex w-full items-center gap-2 rounded-lg border border-border bg-white px-2.5 py-2 text-left transition hover:bg-accent"
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-md bg-orange-50 text-primary">
              <Building2 className="size-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-foreground">
                {currentOrganization.name}
              </span>
              <span className="block text-[11px] text-muted-foreground">
                {currentOrganization.type === "PERSONAL"
                  ? "个人空间"
                  : "团队工作空间"}
              </span>
            </span>
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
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
    <nav className="flex-1 space-y-5 overflow-y-auto px-2 py-3" id="navigation">
      {groups.map((group) => (
        <div key={group.title}>
          <p className="px-2 pb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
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
                      "flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition",
                      active
                        ? "bg-orange-50 font-medium text-primary"
                        : "text-gray-600 hover:bg-gray-50 hover:text-gray-900"
                    )}
                  >
                    <item.icon className="size-4 shrink-0" />
                    <span className="flex-1 truncate">{item.title}</span>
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

function UserMenu({
  user,
  role,
  compact,
}: {
  user: UserLite;
  role: PineappleRole;
  compact?: boolean;
}) {
  const name =
    user.displayName ||
    [user.firstName, user.lastName].filter(Boolean).join(" ") ||
    user.email ||
    "用户";
  const initials = name.slice(0, 1).toUpperCase();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex items-center gap-2 rounded-lg text-left transition hover:bg-gray-50",
            compact ? "p-1" : "w-full border border-border p-2"
          )}
        >
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-orange-100 text-sm font-semibold text-primary">
            {initials}
          </span>
          {!compact ? (
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{name}</span>
              <span className="block truncate text-[11px] text-muted-foreground">
                {ROLE_LABELS[role]}
              </span>
            </span>
          ) : null}
          <ChevronDown className="size-4 text-muted-foreground" />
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
        <DropdownMenuItem asChild className="cursor-pointer text-red-600">
          <form method="POST" action="/logout" className="w-full">
            <input type="hidden" name="redirectTo" value="/login" />
            <button type="submit" className="flex w-full items-center">
              <LogOut className="mr-2 size-4" />
              退出登录
            </button>
          </form>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SidebarContent({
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
    <div className="flex h-full flex-col">
      <div className="px-4 pb-3 pt-5">
        <Brand />
      </div>
      <div className="px-3 pb-2">
        <WorkspaceSwitcher
          organizations={organizations}
          currentOrganization={currentOrganization}
        />
      </div>
      <Separator />
      <SidebarNav
        role={role}
        isPersonalWorkspace={currentOrganization.type === "PERSONAL"}
        pendingApprovalCount={pendingApprovalCount}
        onNavigate={onNavigate}
      />
      <div className="border-t p-3">
        <UserMenu user={user} role={role} />
      </div>
    </div>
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
  useLegacyI18n();
  const [mobileOpen, setMobileOpen] = useState(false);
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const title = pageTitleForPath(pathname);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  return (
    <div className="min-h-screen w-full min-w-0 flex-1 bg-gray-50 text-foreground">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r bg-white lg:block">
        <SidebarContent
          user={user}
          organizations={organizations}
          currentOrganization={currentOrganization}
          role={role}
          pendingApprovalCount={pendingApprovalCount}
        />
      </aside>

      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b bg-white/95 px-4 backdrop-blur md:px-6">
          <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" className="lg:hidden">
                <Menu className="size-5" />
                <span className="sr-only">打开菜单</span>
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-72 p-0">
              <SheetHeader className="sr-only">
                <SheetTitle>菠萝导航</SheetTitle>
              </SheetHeader>
              <SidebarContent
                user={user}
                organizations={organizations}
                currentOrganization={currentOrganization}
                role={role}
                pendingApprovalCount={pendingApprovalCount}
                onNavigate={() => setMobileOpen(false)}
              />
            </SheetContent>
          </Sheet>

          <div className="hidden items-center gap-1.5 text-sm text-muted-foreground md:flex">
            <Link to="/home" className="transition hover:text-foreground">
              菠萝
            </Link>
            <ChevronRight className="size-3.5" />
            <span className="font-medium text-foreground">{title}</span>
          </div>

          <div className="ml-auto flex items-center gap-2">
            <form
              className="relative hidden sm:block"
              onSubmit={(event) => {
                event.preventDefault();
                const value = query.trim();
                navigate(value ? `/assets?s=${encodeURIComponent(value)}` : "/assets");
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

        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto w-full min-w-0 p-4 md:p-6"
          key={pathname + search}
        >
          {children}
        </main>
      </div>
    </div>
  );
}
