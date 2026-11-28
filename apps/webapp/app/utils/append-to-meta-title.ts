/** 菠萝：在浏览器标题后统一追加品牌名 */
export const appendToMetaTitle = (title: string | null | undefined) =>
  `${title ? title : "未找到页面"} | 菠萝`;
