/**
 * 菠萝列表页通用展示组件：页头、搜索、分页、空状态、状态徽标。
 * 仅做展示与 URL 同步，不承载业务规则。
 */
import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { cn } from "~/utils/cn";
import { SHOW_DESCRIPTIVE_TEXT } from "~/utils/ui-visibility";

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-gray-900">{title}</h1>
        {SHOW_DESCRIPTIVE_TEXT && description ? (
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}

export function SearchForm({
  placeholder = "搜索…",
  defaultValue = "",
}: {
  placeholder?: string;
  defaultValue?: string;
}) {
  return (
    <form method="GET" className="relative w-full sm:max-w-sm">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        name="s"
        defaultValue={defaultValue}
        placeholder={placeholder}
        className="pl-8"
        aria-label={placeholder}
      />
    </form>
  );
}

export function Pagination({
  page,
  totalPages,
  totalItems,
  basePath,
}: {
  page: number;
  totalPages: number;
  totalItems: number;
  basePath: string;
}) {
  const [params] = useSearchParams();

  function hrefFor(target: number) {
    const next = new URLSearchParams(params);
    next.set("page", String(target));
    return `${basePath}?${next.toString()}`;
  }

  if (totalPages <= 1) {
    return (
      <p className="px-1 py-3 text-xs text-muted-foreground">
        共 {totalItems} 条记录
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2 border-t px-1 py-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-xs text-muted-foreground">
        共 {totalItems} 条记录 · 第 {page} / {totalPages} 页
      </p>
      <div className="flex items-center gap-2">
        <Button asChild variant="outline" size="sm" disabled={page <= 1}>
          <Link to={hrefFor(Math.max(1, page - 1))} aria-disabled={page <= 1}>
            <ChevronLeft className="mr-1 size-4" />
            上一页
          </Link>
        </Button>
        <Button asChild variant="outline" size="sm" disabled={page >= totalPages}>
          <Link to={hrefFor(Math.min(totalPages, page + 1))} aria-disabled={page >= totalPages}>
            下一页
            <ChevronRight className="ml-1 size-4" />
          </Link>
        </Button>
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  actionHref,
  actionLabel,
}: {
  title: string;
  description: string;
  actionHref?: string;
  actionLabel?: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
      <p className="text-base font-medium text-gray-900">{title}</p>
      <p className="max-w-md text-sm text-muted-foreground">{description}</p>
      {actionHref && actionLabel ? (
        <Button asChild className="mt-2">
          <Link to={actionHref}>{actionLabel}</Link>
        </Button>
      ) : null}
    </div>
  );
}

const TONES = {
  neutral: "bg-gray-100 text-gray-700",
  success: "bg-emerald-50 text-emerald-700",
  warning: "bg-amber-50 text-amber-700",
  danger: "bg-red-50 text-red-700",
  info: "bg-blue-50 text-blue-700",
  primary: "bg-orange-50 text-primary",
} as const;

export function StatusPill({
  children,
  tone = "neutral",
  className,
}: {
  children: ReactNode;
  tone?: keyof typeof TONES;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium",
        TONES[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

export const BOOKING_STATUS_LABELS: Record<string, { label: string; tone: keyof typeof TONES }> = {
  DRAFT: { label: "草稿", tone: "neutral" },
  RESERVED: { label: "已预约", tone: "info" },
  ONGOING: { label: "借用中", tone: "success" },
  OVERDUE: { label: "已超期", tone: "danger" },
  COMPLETE: { label: "已完成", tone: "neutral" },
  ARCHIVED: { label: "已归档", tone: "neutral" },
  CANCELLED: { label: "已取消", tone: "neutral" },
};

export const ASSET_STATUS_LABELS: Record<string, { label: string; tone: keyof typeof TONES }> = {
  AVAILABLE: { label: "可借出", tone: "success" },
  IN_CUSTODY: { label: "保管中", tone: "info" },
  CHECKED_OUT: { label: "已借出", tone: "warning" },
};
