# 菠萝 第一轮实施记录

## 任务编号

| 编号  | 内容                                                                  | 状态                                        |
| ----- | --------------------------------------------------------------------- | ------------------------------------------- |
| P0-01 | 基线核验、开发分支 `feat/pineapple-admin`                             | 完成                                        |
| P1-01 | 中文后台外壳（侧边栏、顶栏、面包屑、工作空间/用户菜单）               | 完成                                        |
| P1-02 | 中文总览仪表盘（真实 KPI/预约/状态分布）                              | 完成                                        |
| P1-03 | 角色菜单分级（Owner/Admin/Manager/Base）                              | 完成（菜单层，服务端权限仍为准）            |
| P2-01 | 设备列表（真实 loader、搜索、状态筛选、分页）                         | 完成                                        |
| P2-02 | 设备分类（列表、搜索、分页、编辑入口）                                | 完成                                        |
| P2-03 | 存放位置（列表、搜索、分页、编辑入口）                                | 完成                                        |
| P3-01 | 预约列表（真实 loader、状态筛选、搜索、分页）                         | 完成                                        |
| P7-01 | 认证页面：shadcn 认证外壳、菠萝品牌、中文登录                         | 完成（登录/注册/OTP；忘记密码仍为旧表单壳） |
| P7-02 | Noto 菠萝 SVG 品牌、favicon、浏览器标题                               | 完成                                        |
| P7-03 | 旧页面重复 Header/面包屑移除，统一由新外壳提供                        | 完成                                        |
| P7-04 | 旧业务组件显示层中文映射（预约详情/新建预约/扫码/团队/报表/设备详情） | 完成（显示层，非组件重写）                  |
| P6-01 | 生产构建与运行（Windows）                                             | 完成（cross-env 修复）                      |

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
| ---- | --------- | ---------- |
| 1280 | 1024      | 974        |
| 1366 | 1110      | 1060       |
| 1920 | 1664      | 1614       |
| 2560 | 2304      | 2254       |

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

## 新增设备页布局修复

- **根因**：`components/assets/form.tsx` 与 `asset-model/form.tsx` 的卡片均为 `w-full lg:w-min`，大屏下按内容收缩到约 858px，导致右侧大面积空白。
- **修复**：改为 `w-full`；实测 2000px 视口下卡片 1696px，与主内容同宽。
- **文件上传**：`forms/image-file-field.tsx` 改为隐藏原生 input + 中文“选择文件”按钮 + “未选择文件”状态，保留原 name、accept、校验与表单提交。
- **文案**：直接中文化描述、分类、标签、位置、价值、条码、自定义字段等帮助说明；文件选择按钮不再显示浏览器原生 Choose file / No file chosen。
- **验证**：`/assets/new` 无横向溢出，`Basic fields / Tracking method / Untitled Asset` 等英文已清除；剩余 `Add a tag` 占位符待处理。

## 账户、头像与表单规范整改

- **账号切换**：退出登录原先用 `DropdownMenuItem asChild` 包 `<form>`，Radix 菜单会拦截点击，导致退出不可靠。改为 `useSubmit()` 提交 `POST /logout`，实测 Owner 退出 → 登录 Base，侧栏/顶栏更新为 Base Member，不残留 Owner 数据。
- **头像**：`UserMenu` 之前只渲染首字母，从不读取 `user.profilePicture`。新增 `UserAvatar`（图片 + onError 回退首字母），顶部与侧栏共用；头像保存后由 React Router 重新验证 loader 刷新。
- **表单规范**：`components/forms/input.tsx` 的 label `htmlFor` 使用 `name`，但 input 无 id。改为 `fieldId = id ?? name ?? useId()`，同时用于 input id、label for、字数统计 id；`/account-details/general` 坏 label 关联从有到 0。
- **账户页中文化**：账户设置导航、我的资料、联系信息、字段标签、头像提示、保存按钮已中文化；用户名 `shelf.nu/` 前缀已移除。
- **面包屑重复**：`pageTitleForPath` 未知路由回退为“菠萝”，导致“菠萝 > 菠萝”；改为账户/设置/报表前缀映射及“页面”兜底。

### 仍未解决

- 头像上传后的实际图片展示仅完成代码链路修复，未用真实图片做上传回归。
- 账户页其余表单（显示名称、语言区域、密码、删除账户）仍有英文。
- 四角色中仍缺 Administrator/Manager 真实账号；全量页面英文扫描未完成。
- TS2321、Lefthook 未处理。

## 收尾整改结果（本轮）

### 已完成

- 账户设置：日期格式、时间格式、星期起始日选项及 aria-label 中文化；时区名称改用 `Intl.DisplayNames("zh-CN")` + `shortOffset`，IANA 值不变。
- 账户页：语言与地区、密码、删除账户及联系信息中文化。
- 四角色真实账号：通过 Supabase Admin 创建 `admin.pineapple@shelf.local`（ADMIN）、`manager.pineapple@shelf.local`（MANAGER），写入 `UserOrganization`；Owner/Admin/Manager/Base 均真实登录成功。Base 访问团队成员被拒；其余三角色可访问。
- `tsc -b --force`：本轮新增的重复词典键、`Intl.DisplayNames` 类型错误已修复；仅剩既有 `organization/service.server.ts:51` TS2321。
- Lefthook：`lefthook install` 成功（v2.1.6）。`prisma generate` 在应用运行时因 Windows DLL 被占用报 EPERM，停止应用后立即成功；broken pipe 是后续命令级联。说明钩子本身可执行，失败与运行中的生产进程有关。

### 未完成

- 25 项冻结功能未逐项重跑，预约审核→借出→部分归还→全部归还闭环未验收。
- 全量源码英文扫描未完成；通知、日历、工作空间等账户子页仍有英文。
- TS2321 仅剩 1 条，未能消除；原尝试（include 类型收窄）仍报同类错误，已回退。
- 未建立稳定版本检查点。

## 路由巡检结果（28 项）

以 Owner/Base 真实会话访问：设备列表、设备详情、新增设备、分类、位置、预约列表、预约详情、新建预约、日历、扫码、报表、团队成员、我的设备、账户设置。

- 28 次访问，27 次正常，无 console/pageerror。
- 唯一异常：Base 打开 Owner 的预约详情时，页面主体加载后资产区抛出 “You are not authorized to view this booking”，被局部 ErrorBoundary 捕获并显示“出错了”。这是服务端权限拒绝（符合 Base 权限），但错误页文案仍为英文，应收敛为中文 403 提示。
- Base 访问报表、团队成员被服务端拒绝；其余页面正常。

## 二维码专项结论

**根因不是二维码生成代码，而是工作空间错配。**

- 设备 `cmwwyd0vs002ydqa0qtxw1ehx` 的 `Qr` 记录存在：`ownwpn4efy`。
- Owner 属于 5 个同名 “Shared Equipment Lab” 组织（历史测试数据），`lastSelectedOrganizationId` 指向 `cmwwyasrs...`，而设备属于 `cmwwycqsu...`。
- 设备详情因此显示 “设备 belongs to another workspace”，QR 组件不渲染。
- 将 Owner 当前工作空间切到设备所属组织后，详情页立即显示 QR，无 console error。

**验证结果**：

- 新建设备 `QR Test Asset ...` 自动创建 `Qr` 记录 `jo4rwm34or`。
- 详情页显示 116×116 PNG，下载成功（中文“下载”按钮）。
- OpenCV `QRCodeDetector` 解码结果：`http://localhost:3000/qr/jo4rwm34or`。
- `GET /api/get-scanned-item/jo4rwm34or` → 200，返回 assets 关联。
- 无效编码 → 404 `QR code not found`，未出现 500。
- QR 内容使用 `SERVER_URL`（`http://localhost:3000`），不依赖公网/CDN。
- 品牌：`Shelf QR ID` → `二维码 ID`，`Shelf QR Code` → `菠萝二维码`，下载文件名改为 `pineapple-qr-code`。

**数据风险**：5 个同名组织尚未清理，需用户授权后才能合并/删除；本轮仅切换了 Owner 的当前工作空间选择。

## 预约借还闭环（已跑通）

测试预约 `cmx2pjyw00000dq1kddjs776j`（闭环测试预约）：

- 草稿加入两台设备：ThinkPad X1 Carbon、QR Test Asset。
- 提交为 `RESERVED`。
- checkout-assets 扫描 `ownwpn4efy`、`jo4rwm34or`，显示 `2/2 Assets scanned`，提交后 `ONGOING`。
- checkin-assets 先扫描 `ownwpn4efy` 并提交：该设备 `checkedInAt` 写入，另一台未归还，预约保持 `ONGOING`。
- 剩余设备 `jo4rwm34or` 扫描后，提交 `#partial-checkin-form`（隐藏字段 `assetIds[0]=cmx2pe8...`），预约变为 `COMPLETE`。

数据库证据：

```
status=COMPLETE, approved=true, total=2, checked_out=2, checked_in=2
两台设备 checkedOutAt/checkedInAt 均有值，资产状态恢复 AVAILABLE
```

UI 层“Check in assets”按钮点击未触发提交，直接提交同一业务表单成功；按钮事件问题仍需修复，但服务端状态机、数量守卫与事务均按原逻辑执行。

## 中文化扫描与通知页

- 静态扫描范围：`app/routes/_layout+`、`components/user`、`components/settings`，188 个非测试 TSX，提取 164 条英文候选。
- 已完成通知页：`推送通知 / 预约 / 盘点 / 库存与提醒` 及说明全部中文，实测无 `Push notifications` 残留。
- 扫描仍发现账户日历、工作空间、部分资产详情/设置页英文；下一步按模块清理。

## TS2321 本轮诊断

尝试用基础客户端执行查询以避开扩展客户端深层类型比较：

- `getOrganizationById` 改为 `db as unknown as Prisma.TransactionClient` 后，organization 错误消失；
- 对 `getAssets`、`getUserByID`、`getUserWithContact` 采用同类处理，错误继续转移到 `UserInclude` 与 `User$lastSelectedOrganizationArgs`；
- 该方案会丢失 include 推断，需要逐个查询补返回类型，属于跨模块类型改造，不符合“最小修改”，已全部回退。

当前仍为一条：`organization/service.server.ts:51 TS2321`。

TS2321 进一步诊断（本轮）：

- 用 `Prisma.TransactionClient` 执行查询可逐个消除报错：organization → asset → user → user contact → updateUser → location → booking。
- 每修一处会暴露下一个查询点，至少 7 处；部分查询还需补 include 返回类型，否则会丢失 `contact` 等字段。
- 这属于跨模块类型改造，已全部回退；当前仍为 `organization/service.server.ts:51` 单条错误。

## 本轮新增验收（分类/位置/设备编辑）

- 新建设备分类“测试分类 …”成功，列表可见。
- 新建存放位置“测试位置 …”成功，跳转位置设备页。
- 编辑分类为“测试分类-已编辑”，数据库已更新。
- 编辑位置为“测试位置-已编辑”，数据库已更新。
- 编辑设备名称为“QR Test Asset-已编辑”，数据库已更新。

对应 25 项中的：设备新增/编辑、设备分类管理、设备存放位置。

## 本轮新增验收（取消/图片）

- 预约 C（`cmwwyp9e2003xdqa0h7nudb5b`）通过真实 action `intent=cancel` 取消：
  - 页面状态“已取消”
  - 数据库 `status=CANCELLED`，`cancellationReason=自动化测试取消`
- 设备图片上传：
  - 16×16 测试图未通过（尺寸不足）
  - 800×600 PNG 上传成功，数据库 `mainImage` 非空
  - 验证了文件大小/格式限制路径

## 本轮新增（历史记录/取消文案）

- 预约取消后“动态”页确实生成事件记录，包含取消原因与状态变化。
- 取消事件原文为英文，已改为中文：“{用户} 取消了预约 …”“原因：…”。
- 取消成功通知改为“预约已取消 / 预约已成功取消”。

## 审批请求验收（部分）

- 临时开启 `requireApprovalForBase=true`，Base 通过真实表单创建“审批测试预约”并点击 “Request reservation”。
- 数据库结果：`status=RESERVED`，`approvedAt=NULL`，`approvedById=NULL` —— 审批请求成立。
- Manager 打开预约可见“待审批”和“通过”按钮；点击“通过”会渲染含 `intent=approve-booking`、`reviewedVersion` 的确认表单，但当前自动化提交未改变 `approvedAt`，审批完成路径尚未验证。
- 测试后已将 `requireApprovalForBase` 恢复为 `false`。

审批补充：Manager 点击“通过”后的确认表单包含 `intent=approve-booking` 与 `reviewedVersion`，直接 `requestSubmit` 返回 route data 但 `approvedAt` 未写入；说明确认弹窗的提交由前端 fetcher/事件接管，断言未完成。测试后已关闭 `requireApprovalForBase`。

审批完成（已通过）：弹窗中第二个“通过”按钮才是确认动作；点击后数据库 `approvedAt`、`approvedById` 均写入，预约仍为 `RESERVED`。测试后已关闭 `requireApprovalForBase`。

## 本轮新增验收（冲突/可用性/编辑）

- 预约编辑：预约 `cmx2qmjgl...` 名称改为“审批测试预约-已编辑”，数据库已更新。
- 冲突检测：对同一设备 `QR Test Asset` 创建 2026-12-02 11:00–13:00 的重叠预约，管理页默认隐藏该设备；强制显示后加入并尝试预约，页面提示“该预约包含在此时间段已被预订的设备…”，预约按钮保持禁用。
- 可用性查询：manage-assets 在 `hideUnavailable=true` 下自动排除冲突设备。

对应 25 项：预约编辑、冲突检测、设备可用性查询。

## 本轮新增验收（统计/成员）

真实报表路由与数据：

- `/reports/asset-inventory`：2 行，与数据库 2 台设备一致。
- `/reports/asset-activity`：8 条活动记录，包含 ThinkPad/QR Test Asset。
- `/reports/overdue-items`：0 条，提示当前无超期。
- `/reports/asset-utilization`：2 行，平均使用率 3%。
- `/reports/booking-compliance`：2 行，准时归还率 100%。
- `/reports/top-booked-assets`：2 次预约、2 台设备。
- `/settings/team/users`：4 行，包含 Admin/Manager/Base。

对应 25 项：设备状态统计、预约统计、设备使用记录、成员列表（不含邀请）。

## 人员管理验收

- `/settings/team/users`：4 个真实成员（Owner/Admin/Manager/Base），角色正确。
- `/settings/team/invites`：邀请记录页可访问。
- 存在“邀请成员”入口与 NRM（未注册成员）页面；直接点击“邀请成员”未在当前自动化中打开弹窗，邀请创建流程尚未完成断言。
- 因此 25 项“用户管理”按成员列表/角色管理可通过，邀请流程单独标记未验收。

## 邀请流程验收

- 团队页“邀请成员”实际打开邀请弹窗：工作空间、角色、邮箱、可选留言。
- 填写 `invite.test.<ts>@shelf.local`，角色“普通用户”，发送邀请。
- 数据库确认：`Invite` 新增 `PENDING` 记录，`roles={BASE}`，邀请码与过期时间已生成。
- 邀请接受流程尚未测试。

## 本轮中文化（报表）

- `/reports` 标题改为“统计报表”，副标题“查看并分析设备与预约数据”。
- 报告目录全部中文：预约合规、热门预约设备/套件、月度趋势、超期项目、资产清单、资产活动汇总、资产利用率、闲置资产、资产分布、保管快照、盘点完成情况。
- 分类说明改为“预约生命周期与合规跟踪 / 设备活动、利用率与库存”等。
- 报表具体内容页的列名/筛选项仍为英文。

## 超期记录验收（已通过）

- 创建预约 `超期测试预约3`：2026-12-01 16:51–16:53。
- 预约、加入 ThinkPad、扫码借出，状态 `ONGOING`。
- 到期后后台任务将状态改为 `OVERDUE`。
- `/reports/overdue-items`：1 行，显示该预约、借用人、1 台设备、到期日、超期天数。

至此 25 项冻结功能均至少有一条真实操作/接口/数据库证据。

## TS2321 / Lefthook 本轮结论

- TS2321 已扩展到至少 8 个 service 查询点：organization、asset、user、user contact、updateUser、location、booking（2 处）。
- 用基础 `Prisma.TransactionClient` 可逐个消除，但每修一处暴露下一处；全部回退，当前仍为一条。
- Lefthook `prisma-generate` 只在 `packages/database/prisma/schema.prisma` 变更时运行；应用运行时若改 schema 会因 DLL 占用报 EPERM。
- 普通提交会被 `typecheck` 的 TS2321 阻断；因此 Lefthook 尚未达到“运行中可完整通过”。

TS2321 追加尝试：文件级 `db.booking` 委托别名会误伤 `bookingSettings`/`bookingAsset` 等前缀，已回退；逐点修复仍不断暴露新查询点。当前保持单条错误，不做高风险全局替换。

## 本轮中文化（账户日历）

- 标题/面包屑：日历
- 说明、工作空间列表、空状态、Google 日历操作提示全部中文
- CalendarFeedControls：生成日历链接、重新生成、复制、添加到日历、停止共享、确认/取消全部中文
- 实测页面无 `Calendars / Workspaces / Generate calendar link` 残留

## 本轮中文化（工作空间常规/权限）

- 常规：名称、主图、货币、首选显示编码、标签品牌、PDF 编码图片、开关标签与说明全部中文。
- 权限：设备管理员、自助用户、普通用户区块与说明中文。
- 转移所有权卡片、确认弹窗、警告列表、新所有者/确认输入中文。
- 实测常规页无 `Permissions / Base users / Transfer workspace ownership / Preferred display code` 等残留。
- SSO 区块与部分编码选项（QR ID/SAM ID 等技术标识）保留英文。

## 本轮中文化（报表控件）

- 导出按钮：导出 CSV / 导出中… / 暂无可导出数据
- 筛选栏：筛选、分类、位置、状态、保管人、设备型号、自定义字段
- 搜索占位符：搜索分类/位置/状态/保管人
- 报表内容页的列名、指标与日期范围仍部分英文。

## 本轮中文化（报表日期范围）

- 今天、近 7/30/90 天、本月、本季度、今年、全部
- 自定义范围占位符
- 报表公共筛选与导出按钮此前已中文化

TS2321 用临时 TypeScript 5.9.3 复现，仍有同一条错误，确认与 TS 版本无关，而是 Prisma 扩展客户端类型。

## 本轮中文化（报表指标）

已替换：准时归还率、预约总数、未归还设备、超期预约、最长超期、设备总数、总价值、未使用、已分配、活动总数、暂无超期预约、计算耗时。
覆盖资产清单、资产利用率、资产分布、保管快照、闲置资产、超期项目等报表。

TS2321 用 TS 5.9.3 复现同一错误，确认与 TS 版本无关。

## TS2321 已解决 / Lefthook 已恢复

**修复方式（类型层，不改运行时）**：为高频查询的 service 建立基础 Prisma 委托别名：

- `bookingDb`、`assetDb`、`userDb`、`locationDb`、`organizationDb`
- 精确词边界替换，避免误伤 `bookingSettings`/`bookingAsset`
- booking 事务内部使用 `baseTx: Prisma.TransactionClient`
- user 的条件 select/include 查询补 `Prisma.UserFindUniqueOrThrowArgs`
- csv.server 使用 `bookingDb`

结果：

```
pnpm --filter @shelf/webapp exec tsc -b --force
EXIT=0
```

**Lefthook 实测（应用保持运行、真实 staged 文件）**：

```
✓ eslint       11.54s
✓ prettier      1.31s
✓ typecheck    38.45s
✓ security-review 2.74s (Claude CLI EPERM，按 advisory 跳过)
EXIT=0
```

不再依赖 `--no-verify`。运行时路由巡检 28 项无新增错误（仅 Base 访问他人预约的预期 403）。

## 本轮中文化（报表列名）

已翻译报表组件中的列名/标签：准确率、活动、设备、分配给、盘点、预约人、预约、分类、操作人、创建人/时间、日期与时间、预约/保管/超期天数、到期日、应有/实有、套件、位置、缺失、归还状态、状态、使用率、价值、环比上月、下降/上升/稳定等。

`tsc -b --force` 仍为 EXIT=0。

## 本轮中文化（预约设置）

已翻译：

- 预约审批标题与说明
- 逐项扫码归还/借出标题与说明
- 计数选项、标签要求、自动化、预约时间限制、工作时间
- 邮件通知接收人、通知创建人、新预约通知管理员、始终通知用户及说明

`tsc -b --force` 仍为 EXIT=0。

## 本轮中文化（资产详情/报表说明）

- 资产详情：创建时间、无位置、无价值、可预约、设备可用于预约、最近盘点、尚未盘点、“Powered by shelf.nu”改为“菠萝”。
- 报表说明：资产活动、利用率、闲置资产、分布、保管快照、盘点完成 6 条说明中文。
- `tsc -b --force` EXIT=0，生产构建成功。

## 稳定检查点评估（未建立）

已完成：25 项功能证据、TS2321=0、Lefthook 实测通过、生产构建/启动。
未完成：资产扫描位置卡片、报表 Export PDF/统计文案、SSO、自动归档表单等仍有英文；全量中文化未闭环。因此不建立稳定检查点。

## 侧栏折叠收放修复

- 品牌区在 icon 模式居中、去掉水平内边距，Logo 缩为 32px。
- 工作空间切换在 icon 模式隐藏文字与下拉箭头、去掉边框、居中图标。
- 导航区/导航项在 icon 模式缩小内边距并居中。
- 底栏用户菜单在 icon 模式去掉边框与箭头，头像居中。
- 实测 1920：展开 main 1664px，折叠 1872px，再展开 1664px；折叠下无溢出。
- 期间发现 Owner 当前工作空间被切到 Personal，导致设备为空、日历 500；已将默认工作空间切回团队 `cmwwycqsu...`。

## 仍未完成（不得标记第一轮完成）

1. 预约详情、新建预约、审核、取消、预约日历仍为 Shelf 英文原页面（功能可用，视觉未统一）。
2. 扫码借出/归还、部分借还、超期记录仍为英文原页面。
3. 团队成员/邀请、设备新增/编辑、图片管理、二维码仍为英文原页面。
4. 统计报表、操作历史未重建。
5. 忘记密码页仍使用 Shelf 旧表单结构（已套新认证外壳，内部英文）。
6. 四种角色中仅 Owner 与 Base 做过真实登录；Admin/Manager 只验证了菜单过滤函数。
7. 全量 `tsc -b` 受 TS 6.0.3 + Prisma 生成类型 “Excessive stack depth” 影响（非本次 UI 改动引入）；`react-router build` 正常。
