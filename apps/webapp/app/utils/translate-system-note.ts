/**
 * 渲染旧系统活动记录时使用的中文模板。
 *
 * 活动内容以英文 Markdoc 存在 Note/BookingNote 等表中，属于历史数据，不能回写。
 * 这里只替换模板中的固定语句，保留 `{% link %}` / `{% booking_status %}` 等标签原样。
 */
const PHRASES: Array<[RegExp, string]> = [
  [/\(scanned on the web\)/g, "（网页扫码）"],
  [/checked out asset with/g, "借出设备，关联"],
  [/checked in the last items still out on/g, "归还最后未还设备，关联"],
  [/, which completed the booking\./g, "，预约已完成。"],
  [/checked in via partial check-in on/g, "通过部分归还，关联"],
  [/added asset to/g, "添加设备至"],
  [/cancelled booking/g, "取消预约"],
  [/Asset was created by/g, "设备由"],
  [/updated the asset name from/g, "更新设备名称：从"],
  [
    /An unknown user has performed a scan of the asset QR code\./g,
    "未知用户扫描了设备二维码。",
  ],
  [/checked-out the booking/g, "借出了预约"],
  [/performed a partial check-in:/g, "部分归还："],
  [/and completed the booking\./g, "，预约已完成。"],
  [/approved the booking request\./g, "批准了预约申请。"],
  [/requested a reservation\./g, "提交了预约申请。"],
  [/reserved the booking\./g, "预留了预约。"],
  [/cancelled the booking\./g, "取消了预约。"],
  [/Booking became overdue\./g, "预约已超期。"],
  [/changed booking name from/g, "修改预约名称：从"],
  [/added ([\s\S]*?) to the booking\./g, "添加$1到预约。"],
  [/Status changed from/g, "状态由"],
  [/ to \{% booking_status/g, " 变更为 {% booking_status"],
  [/ to \{% name/g, " 改为 {% name"],
];

/** 把存储的英文活动模板转成中文，保留 Markdoc 标签。 */
export function translateSystemNoteContent(content: string): string {
  let result = content;
  for (const [pattern, replacement] of PHRASES) {
    result = result.replace(pattern, replacement);
  }
  return result;
}
