# 设备预约与借还业务页面截图

- 应用：菠萝 · 共享设备预约与借还（本地运行 `http://127.0.0.1:3000`）
- 工作空间：青禾教育科技
- 截取账号：吴六（工作空间所有者）
- 截图时间：2026-12-24
- 视口：1600 × 1000 / 1100（真实页面截图）

## 1. 设备管理页面

路由：`/assets`。展示设备列表、搜索与状态筛选、新增设备入口以及设备分类/位置入口。

![设备管理页面](01-assets-list.png)

## 2. 设备新增表单及关键代码

路由：`/assets/new`。下图包括表单顶部（名称、跟踪方式、设备编号、图片、描述）和向下滚动后的字段（分类、标签、存放位置、价值、条码、自定义字段）。

![设备新增表单 - 基本信息](02-asset-new-form-basic.png)

![设备新增表单 - 分类与存放位置](03-asset-new-form-category-location.png)

关键代码：

- [设备新增表单提交关键代码](../code-screenshots/asset-new-form-submit-key-code.png)：`assets.new.tsx:165–219`
- [设备写入核心代码](../code-screenshots/asset-service-key-code.png)：`createAsset()`，`asset/service.server.ts:1473–1510`

## 3. 设备分类及存放位置页面

设备分类路由：`/categories`，展示分类名称、描述、设备数和编辑入口。

![设备分类页面](04-categories.png)

存放位置路由：`/locations`，展示位置、上级位置、子位置、设备数、套件数和编辑入口。

![存放位置页面](05-locations.png)

## 4. 新增预约页面

路由：`/bookings/new`。展示预约名称、开始/结束日期时间、保管人、标签、描述和通知对象等表单字段。

![新增预约页面](06-booking-new.png)

## 5. 预约表单提交及冲突提示代码

预约表单提交（`bookings.new.tsx:173–219`，按用户时区、工作时间与预约设置合并 schema 并做服务端校验）：

![预约表单提交关键代码](../code-screenshots/booking-new-submit-key-code.png)

预约冲突提示（`reserveBooking()`，`booking/service.server.ts:2493–2517`，服务端二次检测冲突并抛出带设备名的 HTTP 400 错误）：

![预约冲突提示关键代码](../code-screenshots/booking-conflict-prompt-key-code.png)

冲突判定本身可参考：[预约冲突检测关键代码](../code-screenshots/booking-conflict-key-code.png)，`hasAssetBookingConflicts()`，`booking/helpers.ts:608–652`。

## 6. 预约列表及审核页面

预约列表路由：`/bookings?status=RESERVED`，已预约筛选下共 8 条记录。

![预约列表 - 已预约筛选](07-bookings-reserved.png)

审核页面：预约「2026年12月科学实验课」详情，顶部显示「待审批」状态和「通过」审核入口，右侧显示设备/套件/总价值等预约统计。

![预约审核页面](08-booking-approval.png)

> 说明：青禾教育科技工作空间原本未开启预约审批。为了截取真实的审核态，截取该图前临时将 `BookingSettings.requireApprovalForBase` 设为 `true`，截取完成后已恢复为 `false`；其余页面均使用原有数据配置。

## 7. 设备借出页面

路由：`/bookings/cmxr8lihr052cdq5gf2l5900h/overview/checkout-assets`。预约「2027年1月科学实验课」处于已预约状态，待借出 2 台设备，页面显示扫码输入、待处理设备列表和「借出设备」按钮。

![设备借出页面](09-checkout-assets.png)

## 8. 设备归还页面

路由：`/bookings/cmxr8ligg051bdq5g2xzk1ug0/overview/checkin-assets`。预约「2026年12月公开课录播」处于借用中状态，待归还 6 台设备，页面显示扫码输入、待处理设备列表和「归还设备」按钮。

![设备归还页面](10-checkin-assets.png)
