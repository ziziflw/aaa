import { Button } from "../shared/button";

export function UpgradeMessage() {
  return (
    <>
      请考虑
      <Button
        to="/account-details/subscription"
        variant="link"
        className="!m-0 !p-0"
      >
        升级订阅
      </Button>
      以使用此功能。
    </>
  );
}
