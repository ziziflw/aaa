/**
 * 临时界面显示开关。
 *
 * 这些开关用于按部署需求隐藏说明性小字和表单中的可选区块，
 * 不影响已保存的数据，也不改变校验错误、空状态和操作反馈。
 * 之后需要恢复时，把对应开关改回 `true` 即可。
 */

/** 是否显示表单字段、页面标题等下方的介绍/说明小字。 */
export const SHOW_DESCRIPTIVE_TEXT = false;

/** 是否显示资产表单中的“自定义字段”区块。 */
export const SHOW_ASSET_CUSTOM_FIELDS = false;

/** 是否显示资产表单中的“条码”区块。 */
export const SHOW_ASSET_BARCODES = false;

/** 是否显示个人资料页的“备注”标签和页面。 */
export const SHOW_PROFILE_NOTES = false;

/**
 * 是否显示预约设置中的高级区块：逐项扫码归还/借出、计数选项、标签要求、
 * 自动化、预约时间限制、工作时间和 PDF 模板。
 */
export const SHOW_BOOKING_ADVANCED_SETTINGS = false;

/** 是否显示账户设置中的“联系信息”区块。 */
export const SHOW_USER_CONTACT_INFO = false;

/** 是否显示账户设置中的“语言与地区”区块。 */
export const SHOW_USER_LANGUAGE_REGION = false;
