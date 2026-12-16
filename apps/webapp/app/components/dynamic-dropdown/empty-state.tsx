import { SearchIcon } from "../icons/library";

/** 模型名中文显示，与下拉筛选保持一致。 */
const MODEL_NAME_ZH: Record<string, string> = {
  category: "分类",
  tag: "标签",
  tags: "标签",
  location: "位置",
  teamMember: "团队成员",
  assetModel: "设备型号",
  kit: "套装",
  asset: "设备",
};

export const EmptyState = ({
  modelName,
  searchQuery,
}: {
  modelName: string;
  searchQuery: string;
}) => (
  <div className="my-16 flex flex-col items-center px-3 text-center">
    <div className="mb-4 rounded-full bg-primary-50  p-2">
      <div className=" rounded-full bg-primary-100 p-2 text-primary">
        <SearchIcon className="h-auto" />
      </div>
    </div>

    <div>
      <div className="text-base font-semibold text-gray-900">
        没有匹配的结果
      </div>
      <p className="text-sm text-gray-600">
        没有找到与“{searchQuery}”匹配的{MODEL_NAME_ZH[modelName] ?? modelName}。
      </p>
    </div>
  </div>
);
