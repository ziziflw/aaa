import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import FormRow from "./form-row";

describe("FormRow", () => {
  it("hides descriptive helper text while keeping the label and fields", () => {
    render(
      <FormRow rowLabel="测试字段" subHeading="这是字段下方的介绍小字">
        <input aria-label="测试输入" />
      </FormRow>
    );

    expect(screen.getByText("测试字段")).toBeInTheDocument();
    expect(screen.queryByText("这是字段下方的介绍小字")).not.toBeInTheDocument();
    expect(screen.getByLabelText("测试输入")).toBeInTheDocument();
  });
});
