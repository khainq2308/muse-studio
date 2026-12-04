import { describe, expect, it } from "vitest";
import { revisionSummary } from "@/features/projects/revision-summary";
import i18n from "@/lib/i18n";

const t = i18n.getFixedT("vi", "projects");
const names = new Map([["proj_src", "Conan v3"]]);

describe("revisionSummary", () => {
  it("names the source project and what was copied instead of raw snapshot keys", () => {
    const summary = revisionSummary(
      {
        commit_message: "Duplicated from proj_src",
        snapshot_json: {
          duplicated_from: "proj_src",
          include_content: true,
          story_bible_only: false,
        },
      },
      names,
      t,
    );
    expect(summary.title).toBe("Nhân bản từ “Conan v3”");
    expect(summary.detail).toMatch(/toàn bộ nội dung/);
    expect(summary.fields).toEqual([]);
    expect(
      revisionSummary(
        {
          commit_message: "x",
          snapshot_json: { duplicated_from: "proj_gone", include_content: false },
        },
        names,
        t,
      ),
    ).toMatchObject({ title: "Nhân bản từ “proj_gone”", detail: "Chỉ sao chép cài đặt." });
    expect(
      revisionSummary(
        {
          commit_message: "x",
          snapshot_json: {
            duplicated_from: "proj_src",
            include_content: true,
            story_bible_only: true,
          },
        },
        names,
        t,
      ).detail,
    ).toBe("Sao chép cài đặt và Story Bible.");
  });

  it("labels the settings a creation snapshot recorded and skips unknown keys", () => {
    const summary = revisionSummary(
      {
        commit_message: "Initial project snapshot",
        snapshot_json: { name: "Paper Moon", aspect_ratio: "16:9", fps: 24, internal_flag: true },
      },
      names,
      t,
    );
    expect(summary.title).toBe("Tạo dự án");
    expect(summary.fields.map((field) => [field.label, field.value])).toEqual([
      ["Tên", "Paper Moon"],
      ["Khung hình", "16:9"],
      ["Tốc độ khung hình", "24"],
    ]);
  });

  it("keeps the message of any other revision", () => {
    expect(
      revisionSummary({ commit_message: "Manual note", snapshot_json: { a: 1 } }, names, t),
    ).toEqual({ title: "Manual note", detail: null, fields: [] });
  });
});
