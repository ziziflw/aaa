# 菠萝前端复用记录

## 主要来源

### satnaing/shadcn-admin v1.1.0（Tailwind 3 兼容期）

- 仓库：https://github.com/satnaing/shadcn-admin
- 版本/commit：`v1.1.0` / `fd9b76167268fe9d81c139c765d8ec99f48b7dac`（2026-11 拉取 tarball 核对）
- 依赖特征：React ^19.0.0、Tailwind ^3.4.16、Vite ^6.0.9
- 原始路径（节选）：
  - `src/components/ui/button.tsx`
  - `src/components/ui/card.tsx`
  - `src/components/ui/table.tsx`
  - `src/components/ui/dialog.tsx`、`sheet.tsx`、`dropdown-menu.tsx`、`select.tsx`、`command.tsx`
  - `src/components/ui/input.tsx`、`label.tsx`、`textarea.tsx`、`badge.tsx`、`tabs.tsx`、`tooltip.tsx`、`avatar.tsx`、`checkbox.tsx`、`scroll-area.tsx`、`separator.tsx`、`skeleton.tsx`、`popover.tsx`、`alert.tsx`
- 移植后路径：`apps/webapp/app/components/ui/`（21 个文件）
- 复用方式：源码复制后改写导入
  - `@/lib/utils` → `~/utils/cn`
  - `@/components/ui/*` → `~/components/ui/*`
  - 删除 `"use client"` 指令
- 业务适配：无（纯展示组件）；新增 `apps/webapp/app/utils/cn.ts`
- 依赖调整：新增 `clsx`、`@radix-ui/react-slot`、`@radix-ui/react-dialog`、`@radix-ui/react-visually-hidden`、`@radix-ui/react-avatar`、`@radix-ui/react-checkbox`、`@radix-ui/react-label`、`@radix-ui/react-scroll-area`，版本与 v1.1.0 对齐
- 未复制：`sidebar.tsx`、`form.tsx`、`toast.tsx`、`toaster.tsx`、`calendar.tsx`

### 布局与导航

- 参考 `src/components/layout/{app-sidebar,nav-group,team-switcher,nav-user}.tsx` 的结构与交互模式。
- 未原样复制（原文件依赖 TanStack Router 与 shadcn Sidebar context）；在 `apps/webapp/app/components/pineapple/app-shell.tsx` 中以 React Router 的 `Link/NavLink/useLocation` 重写。
- 复用部分：视觉分组、折叠/移动端 Sheet 模式、工作空间切换下拉、用户菜单。

### 中文参考

- https://github.com/donhauser001/shadcn-admin-zh（v2.2.1，Tailwind 4）
- 仅参考中文命名与信息层级，未复制代码（其 Tailwind 4 类与本工程 Tailwind 3 不兼容）。

### 评估未采用

- https://github.com/coji/shadcn-admin-react-router v1.1.0：React Router 7 但 Tailwind 4，未采用。
- shadcn/ui 官方最新版：Tailwind 4 / `radix-ui` 统一包，不采用；组件通过 v1.1.0 间接复用。

## 主题适配

- `apps/webapp/tailwind.config.ts` 增加 `background/foreground/card/popover/secondary/accent/destructive/border/input/muted-foreground` 等 token，`primary.foreground`。
- `apps/webapp/app/styles/global.css` 增加 `:root` HSL 变量，保留 Shelf 原有 `primary` 橙色品牌色。
