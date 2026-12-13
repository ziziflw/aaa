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

### 认证页面

- 来源：`satnaing/shadcn-admin v1.1.0` 的 `src/features/auth/auth-layout.tsx`、`sign-in/index.tsx`
- 版本/commit：`v1.1.0` / `fd9b76167268fe9d81c139c765d8ec99f48b7dac`
- 移植位置：
  - `apps/webapp/app/routes/_auth+/_auth.tsx`（认证外壳）
  - `apps/webapp/app/routes/_auth+/login.tsx`（默认组件重写）
- 复用方式：复用居中卡片布局、标题层级、表单间距与 shadcn Card；改用 React Router `Form`、Shelf 的 zorm 校验、loader/action、Supabase Auth，未引入 react-hook-form/TanStack Router。
- 业务适配：保留 `signInWithEmail`、OTP、SSO 提示、`redirectTo`、错误与退出提示；中文文案；Noto 菠萝图标。
- 未直接复制：模板的 GitHub/Facebook 按钮、演示账号、静态提交逻辑。

### 品牌图标

- 来源：Google Noto Emoji `2D/svg/emoji_u1f34d.svg`
- 仓库：https://github.com/googlefonts/noto-emoji
- 本地路径：`apps/webapp/public/static/images/pineapple.svg`
- 使用位置：认证页 Logo、后台侧栏/移动端、favicon、manifest。
- 修改：未改 SVG 内容，仅以 `object-contain` 保持比例。

### DataTable 基础设施

- 来源：`satnaing/shadcn-admin` v1.1.0（`fd9b76167268fe9d81c139c765d8ec99f48b7dac`）
- 原始路径：
  - `src/features/tasks/components/data-table.tsx`
  - `data-table-pagination.tsx`
  - `data-table-column-header.tsx`
  - `data-table-faceted-filter.tsx`
  - `data-table-view-options.tsx`
- 移植路径：`apps/webapp/app/components/pineapple/data-table/`
- 修改：导入路径改为 `~/components/ui`、`~/utils/cn`；`DataTable` 移除任务专用 Toolbar，改为可选 `toolbar` 插槽；新增 `showPagination` 以保留服务端分页。
- 已接入：
  - `routes/_layout+/assets._index.tsx`（设备字段列）
  - `routes/_layout+/settings.team.users.tsx`（成员/保管数量/角色/状态/操作列）
  - `routes/_layout+/categories.tsx`（分类名称/描述/设备数/操作列）
  - `routes/_layout+/locations._index.tsx`（位置/上级/子位置/设备/套件/操作列）
- 验证：`tsc -b --force` EXIT=0；`/assets` 2 行、`/settings/team/users` 4 行真实数据，无 pageerror。
- 团队成员页同步完成源码级中文：页头、说明、邀请按钮、角色、邀请状态、设置标签。

## 运行时翻译按页禁用

`legacy-i18n.ts` 增加 `enabled` 参数；以下已完成源码中文的页面不再安装 MutationObserver：

- `/assets`
- `/settings/team/users`
- `/account-details/general`
- `/account-details/calendars`
- `/account-details/notifications`

其余未迁移页面暂保留，后续逐页移除。

### ContentSection 页面容器

- 来源：`satnaing/shadcn-admin` v1.1.0 `src/features/settings/components/content-section.tsx`
- 移植：`apps/webapp/app/components/pineapple/layout/content-section.tsx`
- 适配：导入改为 `~/components/ui/*`；children 改 `ReactNode`；内容最大宽度由 `xl` 放宽到 `3xl`
- 已用于：`account-details.general.tsx`、`settings.general.tsx`、`assets.new.tsx`、`assets.$assetId_.edit.tsx`
- 设备详情页外壳：`assets.$assetId.tsx` 使用菠萝详情头（图片/标题/状态/操作），移除旧 Shelf `Header`
- 预约详情页外壳：`bookings.$bookingId.tsx` 使用新详情头（标题/状态/时间/添加日历/上下条），移除旧 Shelf `Header`；表单绝对操作栏不再与头部重叠
- 预约详情概览：`/bookings/:id/overview` 已关闭运行时翻译；关闭后实测仅剩条码值，无系统英文
- 共享空值与分页：`EmptyTableValue`、预约/列表分页改为中文；相关测试已同步
- 设备新增/编辑：`/assets/new`、`/assets/:id/edit` 已关闭运行时翻译；关闭后仅剩币种代码 `USD`（业务数据），无系统英文
- 工作空间预约设置：`/settings/bookings` 已关闭运行时翻译；关闭后扫描无系统英文
- 个人资产/借用页：`/me/assets`、`/me/bookings` 已关闭运行时翻译；Tab、筛选、表头、计数均已中文
- 资产型号/自定义字段：`/settings/asset-models`、`/settings/custom-fields` 已关闭运行时翻译；按钮、表头、空状态均已中文
- 设备/预约动态：活动事件在渲染层通过 `translate-system-note.ts` 中文化，`/assets/:id/activity`、`/bookings/:id/activity` 已关闭运行时翻译；历史 Markdoc 数据未改写
- 设备详情全部标签：概览、动态、预约、提醒均已关闭运行时翻译；关闭后仅剩设备/预约数据
- 预约列表、预约日历、统计报表入口：`/bookings`、`/calendar`、`/reports` 已关闭运行时翻译；关闭后无系统英文（日历工具栏按钮已中文化）
- 套件列表、团队邀请、非注册成员：`/kits`、`/settings/team/invites`、`/settings/team/nrm` 已关闭运行时翻译；按钮、表头、状态、空状态均已中文
- 报表子页：全部 12 个报表已关闭运行时翻译；共享导出/分页/空状态/时间范围/活动类型已中文，报表组件与模块测试 214 项通过
- 盘点列表、工作空间邮件设置：`/audits`、`/settings/emails` 已关闭运行时翻译；表头、空状态、邮件页脚表单与邮件预览均已中文
- 资产导入：`/assets/import` 已关闭运行时翻译；上传、列映射、目标字段、数量跟踪选择、预览网格、确认对话框、进度与错误表均已中文，导入相关测试 314 项通过
- 全站收口：运行时 `legacy-i18n` 已删除；49 个主页面按真实渲染扫描无系统英文；资产/预约/套件/盘点操作菜单、删除确认、PDF 与通知对话框已中文化
- 设备型号与自定义字段：`/settings/asset-models`、`/settings/custom-fields` 及其新建/编辑页已关闭运行时翻译；列表、计数、状态、默认字段值、保存提示均已中文，相关测试 182 项通过
- 盘点详情：`/audits/:id/overview|activity|scan` 已关闭运行时翻译；自定义头部、统计、盘点信息、发现、设备列表、扫描页、完成盘点对话框均已中文，审计测试 590 项通过
- 套件详情：`/kits/:id/assets|overview|bookings` 已关闭运行时翻译；自定义头部、操作/预约/扫码、概览字段、设备空状态、二维码与扫描卡片均已中文
- 批量更新：`/assets/import-update` 已关闭运行时翻译；说明、上传、分析汇总、变更预览、失败/跳过/警告与结果页均已中文，差异测试 135 项通过
- 资产弹窗：更新位置、分配保管、从设备创建预约已关闭运行时翻译；全局无障碍跳转链接（跳转到主要内容/导航）已中文化
- 深层新增/详情页：`/kits/new`、`/bookings/new`、`/locations`、`/settings/team/nrm/add-member`、`/settings/team/nrm/import-members`、`/settings/team/users/:id`、`/settings/asset-models/new`、`/settings/custom-fields/new`、`/categories/new`、`/locations/new` 已关闭运行时翻译；表单标签、按钮与成员详情/备注已中文（通知、显式借还、计数、标签、自动归档、时间限制、工作时间、PDF 模板均已中文）
- 设备详情概览：`/assets/:id/overview` 已关闭运行时翻译；实测仅剩 Skip links、工作空间名、设备名
- 共享状态标签：`packages/labels/index.js` 的资产/套件/预约状态已中文化
- 验证：`tsc`、ESLint 通过；两页仅剩 Skip links 等非系统文案

## 主题适配

- `apps/webapp/tailwind.config.ts` 增加 `background/foreground/card/popover/secondary/accent/destructive/border/input/muted-foreground` 等 token，`primary.foreground`。
- `apps/webapp/app/styles/global.css` 增加 `:root` HSL 变量，保留 Shelf 原有 `primary` 橙色品牌色。

## 币种（CNY）

- 当前 7 个工作空间均已设为 `CNY`，新建工作空间表单默认人民币
- 设备价值、型号默认价值、预约总价值、套件总价值、工作台总价值、报表、PDF 总价值、自定义字段“金额”均按工作空间币种显示
- 币种切换只改变显示单位，不自动做汇率换算；存量金额需在切换前按汇率折算
- 订阅套餐的 USD 定价属于 Shelf SaaS 计费，不属于工作空间资产金额

## 二维码与扫码借还（已恢复）

- 开启 `VITE_ENABLE_QR=true`；侧边栏恢复“扫码借还”，设备详情恢复二维码卡片，`/qr/:qrId` 正常跳转设备
- 预约详情恢复“借出 / 归还”入口：扫码借出、扫码归还、部分借出/归还、借还进度
- 归还与借出抽屉、过期/提前借出确认、归还确认、历史借还列（借出时间/借出人/归还时间/归还人）均已中文
- 设备动态、预约动态、设备预约标签页分别承载设备使用记录与历史借还记录
- 新增位置、新建设备页统一为居中宽表单；位置页标题固定为“新增位置”，顶部操作不再覆盖表单
