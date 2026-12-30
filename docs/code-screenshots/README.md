# Shelf 关键代码截图

以下截图直接读取当前源码对应行范围，经语法高亮渲染生成。

## 1. 设备信息管理

- 文件：`apps/webapp/app/modules/asset/service.server.ts`
- 函数：`createAsset()`
- 行范围：1473–1510
- 核心逻辑：在同一个 Prisma 事务中写入设备、创建 `AssetLocation` 位置关联、记录初始库存。

![设备信息管理关键代码](asset-service-key-code.png)

## 2. 设备存放位置管理

- 文件：`apps/webapp/app/modules/location/service.server.ts`
- 函数：`updateLocationAssets()`
- 行范围：2491–2530
- 核心逻辑：在位置管理的设备更新事务中，先删除跨位置移动设备旧的手动 `AssetLocation` 行，再批量 `createMany` 新的设备位置关联。

![设备存放位置管理关键代码](location-service-key-code.png)

## 3. 设备套件管理

- 文件：`apps/webapp/app/modules/kit/service.server.ts`
- 函数：`updateKitAssets()`
- 行范围：6720–6794
- 核心逻辑：在套件设备更新事务中，用 `assetKit.createMany` 批量创建 `AssetKit` 成员；已有成员数量变化时逐行更新 `assetKit.update`，并同步 `assetLocation.updateMany` 的套件位置数量。

![设备套件管理关键代码](kit-service-key-code.png)

## 4. 设备二维码管理

- 文件：`apps/webapp/app/modules/qr/utils.server.ts`
- 函数：`generateQrObj()`
- 行范围：118–183
- 核心逻辑：设备/套件二维码生成入口；没有二维码时，在事务中通过 `FOR UPDATE` 锁定所属 Asset/Kit 行，复查当前工作空间已有二维码，没有才调用 `createQr()`，最后用 `generateCode()` 渲染，避免并发生成重复二维码。

![设备二维码管理关键代码](qr-service-key-code.png)

## 5. 预约冲突检测

- 文件：`apps/webapp/app/modules/booking/helpers.ts`
- 函数：`hasAssetBookingConflicts()`
- 行范围：608–652
- 核心逻辑：在已按重叠时间窗口筛出的 `bookingAssets` 中，单件设备存在其他 RESERVED 预约即冲突；ONGOING/OVERDUE 仅当设备处于 CHECKED_OUT 才冲突；数量型设备交由可用数量校验处理。时间窗口查询条件配套在 `booking/utils.server.ts:776` 的 `createBookingConflictConditions()`。

![预约冲突检测关键代码](booking-conflict-key-code.png)

## 6. 设备可用数量计算

- 文件：`apps/webapp/app/modules/consumption-log/service.server.ts`
- 函数：`computeBookingAvailableQuantity()`
- 行范围：363–458
- 核心逻辑：`available = total - inCustody - reserved`；`reserved` 统计 RESERVED、ONGOING、OVERDUE 预约的剩余占用量，并扣除已登记的 RETURN、CONSUME、LOSS、DAMAGE 处置。

![设备可用数量计算关键代码](available-quantity-key-code.png)

## 7. 预约审核

- 文件：`apps/webapp/app/modules/booking/service.server.ts`
- 函数：`approveBooking()`
- 行范围：13963–14032
- 核心逻辑：事务内锁预约、校验审批版本，并以 `status = RESERVED`、`approvedAt IS NULL` 为条件写入 `approvedAt` 和 `approvedBy`，同时写系统备注与 `BOOKING_APPROVED` 事件。

![预约审核关键代码](booking-approval-key-code.png)

## 8. 设备归还

- 文件：`apps/webapp/app/modules/booking/service.server.ts`
- 函数：`checkinBooking()`
- 行范围：7771–7827
- 核心逻辑：事务内将已借出且未归还的 `BookingAsset` 标记为已归还（`checkedInAt` / `checkedInById`），最后用 `dataToUpdate` 将 `Booking` 更新为 `COMPLETE`。

![设备归还关键代码](checkin-key-code.png)

## 9. 超期管理

- 文件：`apps/webapp/app/modules/booking/worker.server.ts`
- 函数：`overdueHandler`
- 行范围：187–226
- 核心逻辑：后台调度任务仅在当前状态仍为 `ONGOING` 时更新为 `OVERDUE`，并写入预约逾期系统备注；后续再按订阅偏好发送邮件/推送。

![超期管理关键代码](overdue-key-code.png)

## 10. 用户身份认证

- 文件：`apps/webapp/app/modules/auth/service.server.ts`
- 函数：`signInWithEmail()`
- 行范围：419–478
- 核心逻辑：调用 Supabase `signInWithPassword` 校验邮箱密码并映射为 `AuthSession`；统一处理无效凭据/临时故障/限流错误，并执行 SSO 登录策略检查。

![用户身份认证关键代码](auth-key-code.png)

## 11. 角色权限管理

- 文件：`packages/permissions/src/resolver.ts`
- 函数：`roleHasPermission()`
- 行范围：43–87
- 核心逻辑：Web 服务端和 Companion 共用的权限解析；ADMIN/OWNER 放行，其余角色查询 `Role2PermissionMap` 的 entity/action 矩阵，并合并工作空间授权开关。

![角色权限管理关键代码](permission-key-code.png)

## 12. 设备新增表单提交

- 文件：`apps/webapp/app/routes/_layout+/assets.new.tsx`
- 函数：`assets.new action()`
- 行范围：165–219
- 核心逻辑：读取 `FormData`，按设备型号补默认值、按分类加载自定义字段；合并 `NewAssetFormSchema` 与自定义字段 schema 成 `FormSchema`，用 `parseData()` 校验；校验后的 payload 再进入 `createAsset()`。写入设备、位置关联和库存流水的核心实现见第 1 节 `createAsset()`。

![设备新增表单提交关键代码](asset-new-form-submit-key-code.png)

## 13. 预约表单提交

- 文件：`apps/webapp/app/routes/_layout+/bookings.new.tsx`
- 函数：`bookings.new action()`
- 行范围：173–219
- 核心逻辑：读取预约 `FormData` 和 intent，结合用户时区偏好、组织工作时间与预约设置构造 `BookingFormSchema`，用 `parseData()` 服务端校验并取得名称、保管人、设备、开始/结束时间等 payload；后续交给 `createBooking()` 创建预约。

![预约表单提交关键代码](booking-new-submit-key-code.png)

## 14. 预约冲突提示

- 文件：`apps/webapp/app/modules/booking/service.server.ts`
- 函数：`reserveBooking()`
- 行范围：2493–2517
- 核心逻辑：提交预约时在服务端二次调用 `hasAssetBookingConflicts()` 检查；命中冲突时拼接设备名并抛出 `ShelfError`（`Booking conflict` / HTTP 400），提示设备已被预约或借出、移除后重试。冲突判定本身见第 5 节 `hasAssetBookingConflicts()`。

![预约冲突提示关键代码](booking-conflict-prompt-key-code.png)
