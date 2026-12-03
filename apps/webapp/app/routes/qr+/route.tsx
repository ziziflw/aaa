import { Link, Outlet, redirect } from "react-router";
import { ErrorContent } from "~/components/errors";
import { ShelfFullLogo } from "~/components/marketing/logos";
import { QR_FEATURES_ENABLED } from "~/config/features";
import { usePosition } from "~/hooks/use-position";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";

export const meta = () => [{ title: appendToMetaTitle("QR codes") }];

/** 二维码功能关闭时，直连 /qr/* 不进入不可用页面。 */
export function loader() {
  if (!QR_FEATURES_ENABLED) throw redirect("/assets");
  return null;
}

export default function QR() {
  usePosition();
  return (
    <div className="container h-full min-h-screen px-4 py-12">
      <div className="flex h-full flex-col justify-center text-center">
        <Link
          to="/"
          title="Home"
          className="logo mx-auto inline-block h-[32px]"
          reloadDocument
        >
          <ShelfFullLogo className="h-full" />
        </Link>

        <Outlet />
      </div>
    </div>
  );
}

export const ErrorBoundary = () => <ErrorContent />;
