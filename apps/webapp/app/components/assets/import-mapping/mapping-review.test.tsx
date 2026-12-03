/**

 * MappingReview: the import mapping table.

 *

 * Covers what the user relies on before pressing Import: every column shows

 * its destination, a clash is flagged on each clashing row, new custom fields

 * are marked, picking a destination reports it, and the summary line follows

 * the mapping.

 *

 * @see {@link file://./mapping-review.tsx}

 */

import { render, screen, within } from "@testing-library/react";

import userEvent from "@testing-library/user-event";

import { describe, expect, it, vi } from "vitest";

import type { ColumnMapping } from "~/modules/import-mapping/types";

import { MappingReview, describeSummary } from "./mapping-review";

const COLUMNS: ColumnMapping[] = [
  {
    source: "Item Name",

    target: { kind: "field", name: "title" },

    confidence: "high",

    sample: ["Dell Latitude"],
  },

  {
    source: "Serial No.",

    target: { kind: "customField", name: "Serial number", type: "TEXT" },

    confidence: "high",

    sample: ["5CG31"],
  },

  {
    source: "Legacy ID",

    target: { kind: "skip" },

    confidence: "low",

    sample: ["X-1"],
  },
];

const SUMMARY = {
  rows: 2,

  rowsMayDrop: false,

  newCustomFields: ["Serial number"],
};

function renderReview(
  overrides: Partial<Parameters<typeof MappingReview>[0]> = {}
) {
  const onChange = vi.fn();

  render(
    <MappingReview
      columns={COLUMNS}
      onChange={onChange}
      duplicateRows={new Set()}
      existingCustomFields={[]}
      canUseBarcodes={false}
      notes={[]}
      summary={SUMMARY}
      alreadyMatches={false}
      {...overrides}
    />
  );

  return { onChange };
}

describe("MappingReview", () => {
  it("shows every column with its sample and destination", () => {
    renderReview();

    const rows = screen.getAllByRole("row").slice(1);

    expect(rows).toHaveLength(3);

    expect(within(rows[0]).getByText("Dell Latitude")).toBeTruthy();

    expect(
      within(rows[0]).getByRole("button", {
        name: "列 Item Name 的 Shelf 字段：标题",
      })
    ).toBeTruthy();

    expect(within(rows[2]).getByText("Guess, please check")).toBeTruthy();
  });

  it("marks a custom field the workspace does not have as new", () => {
    renderReview();

    const serialRow = screen.getAllByRole("row")[2];

    expect(within(serialRow).getByText("新建")).toBeTruthy();
  });

  it("locks the type of a custom field the workspace already has", () => {
    renderReview({
      existingCustomFields: [{ name: "serial number", type: "TEXT" }],
    });

    const serialRow = screen.getAllByRole("row")[2];

    expect(within(serialRow).queryByText("新建")).toBeNull();

    expect(
      within(serialRow).getByText("Uses your existing field's type")
    ).toBeTruthy();
  });

  it("labels a custom field's name and type where the user can see them", () => {
    renderReview();

    const serialRow = screen.getAllByRole("row")[2];

    const name = within(serialRow).getByRole("textbox", {
      name: "自定义字段名称",
    });

    expect(name).toHaveValue("Serial number");

    expect(
      within(serialRow).getByRole("combobox", { name: "Field type" })
    ).toBeTruthy();

    // Visible text, not only an accessible name.

    expect(within(serialRow).getByText("自定义字段名称")).not.toHaveClass(
      "sr-only"
    );
  });

  it("flags every row of a clash", () => {
    renderReview({ duplicateRows: new Set([0, 2]) });

    expect(screen.getAllByText(/另一列已映射/)).toHaveLength(2);
  });

  it("reports the destination the user picks", async () => {
    const user = userEvent.setup();

    const { onChange } = renderReview();

    await user.click(
      screen.getByRole("button", {
        name: "列 Legacy ID 的 Shelf 字段：跳过",
      })
    );

    await user.click(screen.getByRole("option", { name: /^位置/ }));

    expect(onChange).toHaveBeenCalledWith(2, {
      kind: "field",

      name: "location",
    });
  });

  it("hides barcode fields without the add-on", async () => {
    const user = userEvent.setup();

    renderReview();

    await user.click(
      screen.getByRole("button", {
        name: "列 Legacy ID 的 Shelf 字段：跳过",
      })
    );

    expect(screen.queryByRole("option", { name: /Barcode/ })).toBeNull();
  });

  it("says when the file already matches", () => {
    renderReview({ alreadyMatches: true });

    expect(screen.getByRole("status").textContent).toBe(
      "文件已符合 Shelf 格式。"
    );
  });
});

describe("describeSummary", () => {
  it("names rows and the custom fields that will be created", () => {
    expect(describeSummary(SUMMARY)).toBe(
      '将导入 2 台设备。 新建自定义字段："Serial number"。'
    );

    expect(
      describeSummary({ rows: 1, rowsMayDrop: false, newCustomFields: [] })
    ).toBe("将导入 1 台设备。");
  });

  it("gives the row count as a ceiling when skipped columns can empty a row", () => {
    expect(
      describeSummary({ rows: 12, rowsMayDrop: true, newCustomFields: [] })
    ).toBe("最多导入 12 台设备。 仅在已跳过列中有值的行会被忽略。");
  });
});
