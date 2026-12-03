# 菠萝前端展示层重构记录

## 基线冻结

- 原分支：`feat/pineapple-admin`
- 基线 HEAD：`d308b77a5500b0ccbab170a2c2e1f71d89e486bb`
- 原始部署检查点：`local-deploy-2.6.0`（`811dcd2`）
- 重构分支：`refactor/pineapple-frontend`（从同一 HEAD 创建，保留全部未提交修改）

### 重构前交付

- 源码包：`D:\AAA\deliverables\pineapple-before-refactor-source.zip`
- 大小：12,781,700 bytes
- SHA-256：`49AF67F90D1C82103393E7E1AE9CB3F69DE225A10B57ACA08381C5019F9E57B7`
- Git 材料：`git-state.txt`、`changed-files.txt`、`frontend-changes.diff`、`source-tree.txt`
- 已排除 `.env`、`node_modules`、构建产物、Storage、日志、Git 历史、测试会话
- 已用真实环境值扫描，未发现 Secret/Token/Password 泄漏

## 英文闪现根因

调用链：

1. `components/pineapple/app-shell.tsx` 在每次渲染时调用 `useLegacyI18n()`
2. `components/pineapple/legacy-i18n.ts` 的 `useEffect` 安装 `MutationObserver`
3. 初始化及每次 DOM 变化后，用 `document.createTreeWalker` 遍历文本节点
4. 命中字典后直接改 `nodeValue` / `placeholder` / `title` / `aria-label`

因此服务端与客户端首帧输出的是 Shelf 英文文案，水合后由观察器批量替换成中文，形成“英文先出现、中文后覆盖”。

该机制影响：预约详情/新建、扫码、资产详情、团队、设置等仍使用 Shelf 组件的页面。只能作为过渡，不能作为最终中文化方案。

## 当前展示层分层

- 真开源复用：shadcn-admin v1.1.0 的 `sidebar`、若干 UI 原语；认证布局结构
- 菠萝自写：后台外壳组合、仪表盘、设备/分类/位置/预约列表、部分设置页中文
- Shelf 原业务组件：预约详情、扫码、资产详情、团队、报表内容等
- 运行时覆盖：`legacy-i18n.ts`
- 兼容补丁：SidebarProvider、Input label/id、图片上传控件、账户菜单等

## 重构边界

保留 React Router、Hono、Prisma、Supabase Auth/Storage、业务模块、权限矩阵、事务与状态机。仅替换展示层及必要的业务适配。

## 试点顺序

1. 设备列表
2. 新增/编辑设备
3. 设备详情
4. 团队成员
5. 个人信息

试点完成后移除对应页面依赖的运行时翻译，再继续预约、借还、统计与设置。

## 二维码功能开关（已实施）

- 新增 `app/config/features.ts`：`QR_FEATURES_ENABLED = import.meta.env.VITE_ENABLE_QR === "true"`，默认关闭。
- 关闭时：
  - 侧栏“扫码借还”隐藏
  - `/scanner` 重定向到 `/bookings`
  - 设备详情二维码区块、二维码 ID 行隐藏
  - 设备列表快捷二维码按钮隐藏
- 保留 `Qr` 记录、编码、生成/扫码源码、依赖与标签关联。
- 开启方式：设置 `VITE_ENABLE_QR=true` 后重建。
- 实测：导航无扫码、`/scanner` → `/bookings`、资产详情无二维码。
- `tsc -b --force` EXIT=0，生产构建/启动正常。

## 首帧验证与扩大禁用范围（第 39 轮）

- 新增 `first-paint-check.mjs`：`/assets` 与 `/settings/team/users` 的 SSR HTML 首帧即含中文。
- 尝试将 `/settings/general` 加入“无运行时翻译”范围；实测关闭观察器后仍出现
  `Accepts PNG...`、`USD - US Dollar`、`QR Code ID`、`Shelf-generated...`、`List rows...`、`Save` 等英文，
  因此**已回退**，该页继续保留观察器，待源码翻译后再禁用。
- 结论：按页禁用必须以实测无英文为前提，不能批量关闭。

## `/settings/general` 源码中文化（第 40 轮）

已处理并重新禁用该页运行时翻译：

- 工作空间主图：标签、4MB 格式提示中文
- 货币显示：`Intl.DisplayNames("zh-CN")`，`USD - 美元`
- 保存按钮：保存
- 二维码编码显示偏好：随二维码开关隐藏
- 实测页面仅剩 Skip links、工作空间名等非系统文案
- 已加入“无运行时翻译”路由集合

## 二维码直连拦截（第 44 轮）

`qr+/route.tsx` 增加 loader：开关关闭时直连 `/qr/*` 抛 302 到 `/assets`。
实测 `GET /qr/abc123` → 302 `/assets`，登录页 200；二维码生成/扫码源码与数据未删除。

## 待办

页面源码迁移尚未开始；下一步从设备列表试点，并逐页移除 `legacy-i18n.ts` 依赖。
