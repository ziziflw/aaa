import { TagUseFor } from "@prisma/client";
import { useAtomValue } from "jotai";
import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { data, redirect, redirectDocument, useLoaderData } from "react-router";
import { dynamicTitleAtom } from "~/atoms/dynamic-title-atom";
import {
  AssetForm,
  isBulkCreate,
  NewAssetBulkFormSchema,
  NewAssetFormSchema,
} from "~/components/assets/form";
import ContentSection from "~/components/pineapple/layout/content-section";
import { useSearchParams } from "~/hooks/search-params";
import { estimateNextSequentialId } from "~/modules/asset/sequential-id.server";
import {
  bulkCreateAssetsFromModel,
  createAsset,
  getAllEntriesForCreateAndEdit,
  updateAssetMainImage,
} from "~/modules/asset/service.server";
import { getInitialPlacementNoteContent } from "~/modules/asset/utils.server";
import {
  fillAssetFormDataFromModel,
  getAssetModelDefaults,
} from "~/modules/asset-model/defaults.server";
import {
  getAssetModel,
  getAssetModels,
} from "~/modules/asset-model/service.server";
import { getActiveCustomFields } from "~/modules/custom-field/service.server";
import { createNote } from "~/modules/note/service.server";
import { assertWhetherQrBelongsToCurrentOrganization } from "~/modules/qr/service.server";
import { buildTagsSet } from "~/modules/tag/service.server";
import { appendToMetaTitle } from "~/utils/append-to-meta-title";
import { extractBarcodesFromFormData } from "~/utils/barcode-form-data.server";
import {
  extractCustomFieldValuesFromPayload,
  mergedSchema,
  toCustomFieldZodSchema,
} from "~/utils/custom-fields";
import { sendNotification } from "~/utils/emitter/send-notification.server";
import { makeShelfError } from "~/utils/error";
import {
  SHOW_ASSET_BARCODES,
  SHOW_ASSET_CUSTOM_FIELDS,
} from "~/utils/ui-visibility";
import {
  assertIsPost,
  payload,
  error,
  getCurrentSearchParams,
  getRefererPathExcludingSelf,
  parseData,
} from "~/utils/http.server";
import { wrapUserLinkForNote } from "~/utils/markdoc-wrappers";
import {
  PermissionAction,
  PermissionEntity,
} from "~/utils/permissions/permission.data";
import { requirePermission } from "~/utils/roles.server";

const title = "新建设备";
const header = {
  title,
};

export async function loader({ context, request }: LoaderFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;

  try {
    const { organizationId, currentOrganization } = await requirePermission({
      userId,
      request,
      entity: PermissionEntity.asset,
      action: PermissionAction.create,
      matrixOnly: isBulkCreate(new URL(request.url).searchParams.get("bulk")),
    });
    await assertWhetherQrBelongsToCurrentOrganization({
      request,
      organizationId,
    });

    const searchParams = getCurrentSearchParams(request);

    const [
      { categories, totalCategories, tags, locations, totalLocations },
      customFields,
      nextSequentialId,
      { assetModels, totalAssetModels },
    ] = await Promise.all([
      getAllEntriesForCreateAndEdit({
        organizationId,
        request,
        tagUseFor: TagUseFor.ASSET,
      }),
      getActiveCustomFields({
        organizationId,
        category: searchParams.get("category"),
      }),
      estimateNextSequentialId(organizationId),
      getAssetModels({
        organizationId,
        page: 1,
        perPage: 100,
        withCustomFieldDefaults: true,
      }),
    ]);

    return payload({
      header,
      categories,
      totalCategories,
      tags,
      totalTags: tags.length,
      locations,
      totalLocations,
      assetModels,
      totalAssetModels,
      currency: currentOrganization?.currency,
      customFields,
      nextSequentialId,
      referer: getRefererPathExcludingSelf(request),
    });
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    throw data(error(reason), { status: reason.status });
  }
}

export const meta: MetaFunction<typeof loader> = ({ data }) => [
  { title: data ? appendToMetaTitle(data.header.title) : "" },
];

export const handle = {
  breadcrumb: () => <span>{title}</span>,
};

export async function action({ context, request }: LoaderFunctionArgs) {
  const authSession = context.getSession();
  const { userId } = authSession;

  try {
    assertIsPost(request);

    const { organizationId, canUseBarcodes } = await requirePermission({
      userId,
      request,
      entity: PermissionEntity.asset,
      action: PermissionAction.create,
    });

    const clonedRequest = request.clone();

    const formData = await clonedRequest.formData();

    const isBulkSubmit = isBulkCreate(formData.get("bulk"));
    if (isBulkSubmit) {
      await requirePermission({
        userId,
        request,
        entity: PermissionEntity.asset,
        action: PermissionAction.create,
        matrixOnly: true,
      });
    }

    const joiningModelId = formData.get("assetModelId");
    if (typeof joiningModelId === "string" && joiningModelId) {
      const model = await getAssetModelDefaults({
        assetModelId: joiningModelId,
        organizationId,
      });
      if (model) {
        fillAssetFormDataFromModel({ formData, model });
      }
    }

    const customFields = SHOW_ASSET_CUSTOM_FIELDS
      ? await getActiveCustomFields({
          organizationId,
          category: formData.get("category") as string | null,
        })
      : [];

    const FormSchema = mergedSchema({
      baseSchema: (isBulkSubmit
        ? NewAssetBulkFormSchema
        : NewAssetFormSchema) as typeof NewAssetFormSchema,
      customFields: customFields.map(toCustomFieldZodSchema),
    });

    const payload = parseData(formData, FormSchema);

    const customFieldsValues = extractCustomFieldValuesFromPayload({
      payload,
      customFieldDef: customFields,
    });

    const {
      title,
      description,
      category,
      assetModelId,
      qrId,
      newLocationId,
      valuation,
      addAnother,
      type,
      quantity,
      minQuantity,
      consumptionType,
      unitOfMeasure,
    } = payload;

    const tags = buildTagsSet(payload.tags);

    if (isBulkSubmit) {
      const validatedModelId = assetModelId as string;
      const count =
        typeof payload.count === "number"
          ? payload.count
          : Number(payload.count ?? 0);
      const startNumber =
        payload.startNumber !== undefined && payload.startNumber !== ""
          ? +payload.startNumber
          : 1;
      const nameTemplate = (payload.nameTemplate ?? "").trim();

      const result = await bulkCreateAssetsFromModel({
        assetModelId: validatedModelId,
        count,
        nameTemplate,
        startNumber,
        organizationId,
        userId: authSession.userId,
        categoryId: category || undefined,
        valuation,
        description,
        locationId: newLocationId || undefined,
        tags,
        customFieldsValues,
      });

      if (result.failedAt !== undefined && result.error) {
        return data(error(result.error), { status: result.error.status });
      }

      const model = await getAssetModel({
        id: validatedModelId,
        organizationId,
      });

      sendNotification({
        title: "设备已创建",
        message: `已创建 ${result.createdAssetIds.length} 台设备。`,
        icon: { name: "success", variant: "success" },
        senderId: authSession.userId,
      });

      return data({
        bulkSuccess: {
          createdAssetIds: result.createdAssetIds,
          assetModelId: validatedModelId,
          assetModelName: model.name,
        },
      });
    }

    const barcodes =
      SHOW_ASSET_BARCODES && canUseBarcodes
      ? extractBarcodesFromFormData(formData)
      : [];

    const asset = await createAsset({
      organizationId,
      title,
      description,
      userId: authSession.userId,
      categoryId: category,
      assetModelId: assetModelId || undefined,
      locationId: newLocationId,
      qrId,
      tags,
      valuation,
      customFieldsValues,
      barcodes,
      type,
      quantity,
      minQuantity,
      consumptionType,
      unitOfMeasure,
    });

    const actor = wrapUserLinkForNote(asset.user);

    const postCreationTasks: Promise<unknown>[] = [
      updateAssetMainImage({
        request,
        assetId: asset.id,
        userId: authSession.userId,
        organizationId,
        isNewAsset: true,
      }),
      createNote({
        content: `Asset was created by ${actor}.`,
        type: "UPDATE",
        userId: authSession.userId,
        assetId: asset.id,
        organizationId,
      }),
    ];

    const placementNote = getInitialPlacementNoteContent(asset);
    if (placementNote) {
      postCreationTasks.push(
        createNote({
          content: placementNote,
          type: "UPDATE",
          userId: authSession.userId,
          assetId: asset.id,
          organizationId,
        })
      );
    }

    await Promise.all(postCreationTasks);

    sendNotification({
      title: "设备已创建",
      message: "设备已成功创建。",
      icon: { name: "success", variant: "success" },
      senderId: authSession.userId,
    });

    if (addAnother) {
      return redirectDocument(`/assets/new?`);
    }

    return redirect(`/assets`);
  } catch (cause) {
    const reason = makeShelfError(cause, { userId });
    return data(error(reason), { status: reason.status });
  }
}

export default function NewAssetPage() {
  const title = useAtomValue(dynamicTitleAtom);
  const { nextSequentialId, referer } = useLoaderData<typeof loader>();
  const [searchParams] = useSearchParams();
  const qrId = searchParams.get("qrId");

  const categoryFromUrl = searchParams.get("category");

  const bulkMode = isBulkCreate(searchParams.get("bulk"));

  return (
    <ContentSection
      wide
      title={bulkMode ? "批量新增设备" : "新增设备"}
      desc="登记设备信息、图片、分类与自定义字段。"
    >
      <div>
        <AssetForm
          qrId={qrId}
          categoryId={categoryFromUrl}
          sequentialId={nextSequentialId}
          bulkMode={bulkMode}
          referer={referer}
        />
      </div>
    </ContentSection>
  );
}
