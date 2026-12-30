import { describe, expect, it } from "vitest";
import { translateValidationMessage } from "./translate-validation-message";

describe("translateValidationMessage", () => {
  it("translates known validation messages", () => {
    expect(
      translateValidationMessage("Must be at least 4 characters long")
    ).toBe("至少需要 4 个字符");
    expect(translateValidationMessage("Name is required")).toBe("请输入名称");
    expect(translateValidationMessage("Please select an audit")).toBe(
      "请选择盘点"
    );
  });

  it("translates default Zod messages", () => {
    expect(translateValidationMessage("Required")).toBe("此项为必填项");
    expect(
      translateValidationMessage("String must contain at least 2 character(s)")
    ).toBe("至少需要 2 个字符");
    expect(
      translateValidationMessage("Expected string, received number")
    ).toBe("应为文本，当前为数字");
    expect(translateValidationMessage("Invalid email")).toBe("邮箱地址无效");
  });

  it("translates dynamic validation messages", () => {
    expect(
      translateValidationMessage("Owning Company is required")
    ).toBe("Owning Company为必填项");
    expect(
      translateValidationMessage(
        "Please keep your message under 1000 characters"
      )
    ).toBe("消息请控制在 1000 个字符以内");
    expect(
      translateValidationMessage(
        "You can select at most 5 bookings at once. Narrow the selection and try again."
      )
    ).toBe("一次最多选择 5 个预约，请缩小选择范围后重试。");
  });

  it("keeps unknown messages and empty values intact", () => {
    expect(translateValidationMessage("Custom message")).toBe("Custom message");
    expect(translateValidationMessage(undefined)).toBeUndefined();
    expect(translateValidationMessage(null)).toBeNull();
  });
});
