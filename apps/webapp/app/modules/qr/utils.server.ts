import type { Organization, Qr, User } from "@prisma/client";
import QRCode, {
  type TypeNumber,
  type ErrorCorrectionLevel,
} from "qrcode-generator";
import { db } from "~/database/db.server";
import type { ErrorLabel } from "~/utils/error";
import { isLikeShelfError, ShelfError } from "~/utils/error";
import { gifToPng } from "~/utils/gif-to-png";
import { getQrUrl } from "./qr-url.server";
import { createQr, getQrByAssetId, getQrByKitId } from "./service.server";

const label: ErrorLabel = "QR";

export async function generateCode({
  version,
  errorCorrection,
  qr,
  size,
}: {
  version: TypeNumber;
  errorCorrection: ErrorCorrectionLevel;
  qr: Qr;
  size: "cable" | "small" | "medium" | "large";
}) {
  try {
    const code = QRCode(version, errorCorrection);
    code.addData(getQrUrl(qr.id));
    code.make();

    const sizes = {
      cable: [1, 0],
      small: [2, 0],
      medium: [4, 0],
      large: [6, 0],
    };
    const src = await gifToPng(code.createDataURL(...sizes[size]));

    return {
      sizes,
      code: {
        size: size,
        src,
        id: qr.id,
      },
    };
  } catch (cause) {
    throw new ShelfError({
      cause,
      message:
        "Something went wrong while generating the QR code. Please try again or contact support.",
      additionalData: { version, errorCorrection, qr, size },
      label,
    });
  }
}

export async function generateQrObj({
  kitId,
  assetId,
  userId,
  organizationId,
  existingQr,
}: {
  kitId?: Qr["kitId"];
  assetId?: Qr["assetId"];
  userId: User["id"];
  organizationId: Organization["id"];
  existingQr?: Qr | null;
}) {
  try {
    if (!kitId && !assetId) {
      throw new ShelfError({
        cause: null,
        message: "No kitId or assetId provided",
        label: "QR",
      });
    }

    let qr: Qr | null = existingQr ?? null;

    if (existingQr === undefined) {
      if (assetId) {
        qr = await getQrByAssetId({ assetId, organizationId });
      } else if (kitId) {
        qr = await getQrByKitId({ kitId, organizationId });
      }
    }

    if (!qr) {
      qr = await db.$transaction(async (tx) => {
        const locked = assetId
          ? await tx.$queryRaw<
              { id: string }[]
            >`SELECT id FROM "Asset" WHERE id = ${assetId} AND "organizationId" = ${organizationId} FOR UPDATE`
          : await tx.$queryRaw<
              { id: string }[]
            >`SELECT id FROM "Kit" WHERE id = ${kitId} AND "organizationId" = ${organizationId} FOR UPDATE`;

        if (!Array.isArray(locked) || locked.length === 0) {
          throw new ShelfError({
            cause: null,
            title: "Not found",
            message: assetId
              ? "The asset you are trying to access does not exist or you do not have permission to access it."
              : "The kit you are trying to access does not exist or you do not have permission to access it.",
            additionalData: { assetId, kitId, organizationId },
            label: "QR",
            status: 404,
            shouldBeCaptured: false,
          });
        }

        const existing = await tx.qr.findFirst({
          where: {
            ...(assetId
              ? { assetId, asset: { organizationId } }
              : { kitId, kit: { organizationId } }),
            OR: [{ organizationId: null }, { organizationId }],
          },
        });
        if (existing) {
          return existing;
        }

        return createQr(
          {
            assetId: assetId || undefined,
            kitId: kitId || undefined,
            userId,
            organizationId,
          },
          tx
        );
      });
    }

    const { sizes, code } = await generateCode({
      version: qr.version as TypeNumber,
      errorCorrection: qr.errorCorrection as ErrorCorrectionLevel,
      size: "medium",
      qr,
    });

    return {
      qr: code,
      sizes,
      showSidebar: true,
    };
  } catch (cause) {
    throw new ShelfError({
      cause,
      message: isLikeShelfError(cause)
        ? cause.message
        : "Failed to find qr code",
      additionalData: { kitId, assetId, organizationId, userId },
      label: "QR",
    });
  }
}

export const belongsToCurrentUser = (qr: Qr, userId: User["id"]) =>
  qr.userId === userId;

export const belongsToCurrentUsersOrg = (
  qr: Qr,
  orgs?: Organization[]
): boolean => Boolean(orgs?.find(({ id }) => id === qr.organizationId));
