import { UpgradeMessage } from "../marketing/upgrade-message";
import { Button } from "../shared/button";

export const ImportNrmButton = ({
  canImportNRM,
}: {
  canImportNRM: boolean;
}) => (
  <Button
    to={`import-members`}
    variant="secondary"
    role="link"
    className="whitespace-nowrap"
    disabled={
      !canImportNRM
        ? {
            reason: (
              <>
                当前方案不支持导入。
                <UpgradeMessage />
              </>
            ),
          }
        : false
    }
    title="导入"
  >
    导入非注册成员
  </Button>
);
