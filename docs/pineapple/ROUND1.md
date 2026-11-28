# 菠萝 第一轮实施记录

## 任务编号

| 编号 | 内容 | 状态 |
| --- | --- | --- |
| P0-01 | 基线核验、开发分支 `feat/pineapple-admin` | 完成 |
| P1-01 | 中文后台外壳（侧边栏、顶栏、面包屑、工作空间/用户菜单） | 完成 |
| P1-02 | 中文总览仪表盘（真实 KPI/预约/状态分布） | 完成 |
| P1-03 | 角色菜单分级（Owner/Admin/Manager/Base） | 完成（菜单层，服务端权限仍为准） |
| P2-01 | 设备列表（真实 loader、搜索、状态筛选、分页） | 完成 |
| P2-02 | 设备分类（列表、搜索、分页、编辑入口） | 完成 |
| P2-03 | 存放位置（列表、搜索、分页、编辑入口） | 完成 |
| P3-01 | 预约列表（真实 loader、状态筛选、搜索、分页） | 完成 |
| P7-01 | 认证页面：shadcn 认证外壳、菠萝品牌、中文登录 | 完成（登录/注册/OTP；忘记密码仍为旧表单壳） |
| P7-02 | Noto 菠萝 SVG 品牌、favicon、浏览器标题 | 完成 |
| P7-03 | 旧页面重复 Header/面包屑移除，统一由新外壳提供 | 完成 |
| P7-04 | 旧业务组件显示层中文映射（预约详情/新建预约/扫码/团队/报表/设备详情） | 完成（显示层，非组件重写） |
| P6-01 | 生产构建与运行（Windows） | 完成（cross-env 修复） |

## 已实际验证

- 登录页：无 Shelf 标志/背景图，浏览器标题“登录 | 菠萝”，favicon 为 `pineapple.svg`。
- 错误密码：停留在登录页；正确密码：进入 `/assets`。
- 退出：`POST /logout` 200；随后访问 `/assets` 跳转 `/login?redirectTo=/assets`。
- 注册页、OTP 页：中文文案，仍使用 Shelf 原有注册/验证码 action。
- 预约列表：中文表格，旧 “Bookings > Bookings” 重复面包屑已移除。
- 生产构建 `pnpm webapp:build` 成功，生产服务 `pnpm webapp:start` 返回 200。

## 显示层中文映射说明

`apps/webapp/app/components/pineapple/legacy-i18n.ts` 在 DOM 层替换旧组件的
可见文本、placeholder、title 与 aria-label，不改组件逻辑、数据库枚举或接口
字段。它用于让尚未逐页重写的 Shelf 业务组件在过渡期呈现中文，**不等于**
已完成这些页面的组件级重构；后续仍应以真正的 shadcn 页面替换。

已验证页面：预约详情、新建预约、扫码借还、团队成员、报表、设备详情。

## 布局宽度修复（本轮）

**根因**：`SidebarProvider` 生成 `display:flex` 的 `group/sidebar-wrapper`；PineappleShell 根节点作为 flex item 没有 `flex-1`，被压缩为内容宽度。1920 视口下 `#main-content` 实测仅 582px。

**修复**：
- `app-shell.tsx` 根节点增加 `w-full min-w-0 flex-1`。
- 移除 `main` 的 `max-w-[1440px]`，改为全宽 `p-4 md:p-6`。

**实测**（Playwright，无横向滚动）：

| 视口 | main 宽度 | 设备表宽度 |
| --- | --- | --- |
| 1280 | 1024 | 974 |
| 1366 | 1110 | 1060 |
| 1920 | 1664 | 1614 |
| 2560 | 2304 | 2254 |

## 日历与品牌

- FullCalendar 注册 `zh-cn` locale，星期/按钮已中文。
- 侧栏品牌改为 Noto `pineapple.svg`；favicon、认证页一致。
- **仍存**：日历自定义标题“2026 November”仍为英文（月份兜底逻辑未生效，待查）；“Search by booking”占位符未翻译；团队/设置页仍有长英文说明句。

## 遗留专项整改（本轮）

### 预约日历

- 根因：自定义标题 `TitleContainer` 的兜底走了 Shelf 的 locale-free 日期格式化；且 `datesSet` 未刷新标题。
- 修复：`calendar.tsx` 内用 `Intl.DateTimeFormat("zh-CN", { timeZone })` 直接生成标题，`datesSet` 调用 `updateTitle`；`search-form.tsx` 的 `Search by ${singular}` 兜底改为中文并映射 loader 英文标签。
- 结果：标题“2026年11月”、星期/按钮中文、搜索占位符“搜索预约”，无英文月份。

### Sidebar

- 直接复制 shadcn-admin v1.1.0 `src/components/ui/sidebar.tsx`（commit `fd9b761`）到 `app/components/ui/sidebar.tsx`，仅改写导入路径、移除 `"use client"`。
- `_layout.tsx` 改用同一 `SidebarProvider`；`app-shell.tsx` 使用 `Sidebar collapsible="icon"`、`SidebarInset`、`SidebarTrigger`。
- 实测 1920 视口：展开 main 1664px，折叠 1872px，再次展开 1664px；组标题/导航文字在 icon 模式隐藏。

### 未完成

- 未引入 i18next；英文残留仍靠显示层字典，团队/设置长说明句未全部覆盖。
- 日历前后月份切换未做自动化验证（标题逻辑已接 `datesSet`）。
- 四角色真实登录、TS2321、Lefthook 未在本轮解决。

## 页面巡检修复（本轮）

### /me/assets 运行异常

- **根因**：`asset-index-pagination.tsx` 仍从旧 Shelf `components/layout/sidebar/sidebar` 引入 `useSidebar`；布局切换到 shadcn `ui/sidebar` 的 Provider 后抛 `useSidebar must be used within a SidebarProvider`，导致所有使用资产分页的页面（含 `/me/assets`）进入全局错误边界。
- **修复**：改为 `~/components/ui/sidebar`。
- **验证**：`/me/assets` 200、无 pageerror、显示“我的设备”，空状态正常。

### 错误页

- 404 页面 `routes/$.tsx` 改为中文 + 菠萝 SVG：页面不存在 / 返回首页。
- `ErrorContent` 的标题、默认消息、返回首页、重新加载、报告问题改为中文；`Not allowed` → 没有权限，`Not found` → 页面不存在。
- 验证：随机不存在 URL 显示“页面不存在 / 你访问的页面可能已移动、删除，或链接地址有误 / 返回首页”。

### 新增设备页

- 显示层词典补充：未命名设备、基本信息、管理方式、单件管理、按数量管理、设备编号、图片上传说明、选择文件、未选择文件、设备型号等。
- 验证：`/assets/new` 中 `Basic fields / Tracking method / Individually tracked / Untitled Asset` 均为中文。

### 仍未完成

- 尚未完成全量页面清单与四角色自动化巡检；Admin/Manager 账号未建。
- 团队/设置长说明句、其他深层弹窗仍有英文。
- 四角色权限、25 项功能闭环、TS2321、Lefthook 仍未解决。

## 仍未完成（不得标记第一轮完成）

1. 预约详情、新建预约、审核、取消、预约日历仍为 Shelf 英文原页面（功能可用，视觉未统一）。
2. 扫码借出/归还、部分借还、超期记录仍为英文原页面。
3. 团队成员/邀请、设备新增/编辑、图片管理、二维码仍为英文原页面。
4. 统计报表、操作历史未重建。
5. 忘记密码页仍使用 Shelf 旧表单结构（已套新认证外壳，内部英文）。
6. 四种角色中仅 Owner 与 Base 做过真实登录；Admin/Manager 只验证了菜单过滤函数。
7. 全量 `tsc -b` 受 TS 6.0.3 + Prisma 生成类型 “Excessive stack depth” 影响（非本次 UI 改动引入）；`react-router build` 正常。
