import { describe, expect, it } from "vitest";
import { translateSystemNoteContent } from "./translate-system-note";

describe("translateSystemNoteContent", () => {
  it("translates asset checkout events and keeps Markdoc links", () => {
    const content =
      '{% link to="/u" text="吴六" /%} checked out asset with {% link to="/b" text="预约A" /%} (scanned on the web).';
    const result = translateSystemNoteContent(content);
    expect(result).toContain("借出设备");
    expect(result).toContain("（网页扫码）");
    expect(result).toContain('{% link to="/u" text="吴六" /%}');
  });

  it("translates booking approval and status changes", () => {
    const content =
      '{% link to="/u" text="管理员" /%} approved the booking request. Status changed from {% booking_status status="PENDING_APPROVAL" /%} to {% booking_status status="RESERVED" /%}';
    const result = translateSystemNoteContent(content);
    expect(result).toContain("批准了预约申请");
    expect(result).toContain("状态由");
    expect(result).toContain("变更为");
  });

  it("translates asset creation and unknown scans", () => {
    expect(
      translateSystemNoteContent("Asset was created by {% link /%}.")
    ).toContain("设备由");
    expect(
      translateSystemNoteContent(
        "An unknown user has performed a scan of the asset QR code."
      )
    ).toBe("未知用户扫描了设备二维码。");
  });
});
