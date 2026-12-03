import type { Category } from "@prisma/client";

export const defaultUserCategories: Pick<
  Category,
  "name" | "description" | "color"
>[] = [
  {
    name: "办公设备",
    description: "用于办公的物品，例如电脑、打印机、扫描仪、电话等。",
    color: "#ab339f",
  },
  {
    name: "线缆",
    description: "连接设备或传输信号的线材，例如电源线、网线、HDMI 线等。",
    color: "#0dec5d",
  },
  {
    name: "机械设备",
    description: "执行机械任务的设备，例如钻机、锯、车床等。",
    color: "#efa578",
  },
  {
    name: "库存物资",
    description: "企业存储或销售的货物，例如原材料、成品、备件等。",
    color: "#376dd8",
  },
  {
    name: "家具",
    description: "用于坐、工作或储物的物品，例如椅子、桌子、货架、柜子等。",
    color: "#88a59e",
  },
  {
    name: "耗材",
    description: "在使用过程中消耗的物品，例如纸张、墨水、笔、工具等。",
    color: "#acbf01",
  },
  {
    name: "其他",
    description: "不属于以上分类的其他物品。",
    color: "#48ecfc",
  },
];
