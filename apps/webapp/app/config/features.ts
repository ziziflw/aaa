/**
 * 菠萝展示层功能开关。
 *
 * 二维码入口默认关闭：保留数据库记录、编码、生成与扫码源码，只隐藏用户入口，
 * 待二维码链路稳定后通过 VITE_ENABLE_QR=true 统一恢复。
 */
export const QR_FEATURES_ENABLED = import.meta.env.VITE_ENABLE_QR === "true";
