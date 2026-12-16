import type { LoaderFunctionArgs } from "react-router";
import { data, useLoaderData } from "react-router";
import { z } from "zod";
import { CuboidIcon } from "~/components/icons/library";
import { Button } from "~/components/shared/button";
import { useSearchParams } from "~/hooks/search-params";
import { usePosition } from "~/hooks/use-position";
import { getQrOrganizationLookup } from "~/modules/qr/service.server";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import { makeShelfError } from "~/utils/error";
import { error, payload, getParams } from "~/utils/http.server";

export const meta = () => [{ title: appendToMetaTitle("扫码（未登录）") }];

export async function loader({ params }: LoaderFunctionArgs) {
  const { qrId } = getParams(params, z.object({ qrId: z.string() }));

  try {
    const qr = await getQrOrganizationLookup({ qrId });

    return data(payload({ qrId, canContactOwner: Boolean(qr.organizationId) }));
  } catch (cause) {
    const reason = makeShelfError(cause, { qrId });
    throw data(error(reason), { status: reason.status });
  }
}

export default function QrNotLoggedIn() {
  const [searchParams] = useSearchParams();
  const { qrId, canContactOwner } = useLoaderData<typeof loader>();
  usePosition();

  return (
    <>
      <div className="flex flex-1 justify-center py-8">
        <div className="my-auto">
          <div className="mb-4 inline-flex items-center justify-center rounded-full border-8 border-solid border-primary-50 bg-primary-100 p-2 text-primary">
            <CuboidIcon />
          </div>
          <div className="mb-8">
            <h1 className="mb-2 text-[24px] font-semibold">
              感谢扫码
            </h1>
            <p className="text-gray-600">
              {canContactOwner
                ? "如果这是你的物品，请登录。如果物品丢失，可联系所有者告知已找到。"
                : "如果这是你的物品，请登录。该二维码尚未被认领。"}
            </p>
          </div>
          <div className="flex flex-col">
            <Button
              variant="primary"
              className="mb-4 max-w-full"
              to={encodeURI(
                `/login?redirectTo=${searchParams.get("redirectTo")}`
              )}
            >
              登录
            </Button>
            {canContactOwner ? (
              <Button
                variant="secondary"
                to={`/qr/${qrId}/contact-owner`}
                className="max-w-full"
              >
                联系所有者
              </Button>
            ) : null}
          </div>
        </div>
      </div>
      <div className="mt-6 text-center text-sm text-gray-500">
        还没有账号？{" "}
        <Button
          variant="link"
          data-test-id="signupButton"
          to={encodeURI(`/join?redirectTo=${searchParams.get("redirectTo")}`)}
        >
          注册
        </Button>
      </div>
    </>
  );
}
