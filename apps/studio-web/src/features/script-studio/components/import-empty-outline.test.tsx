import { cleanup, render } from "@testing-library/react";
import { Trans, useTranslation } from "react-i18next";
import { afterEach, describe, expect, it } from "vitest";
import { changeLanguage } from "@/lib/i18n";

// Same markup as the empty outline hint in ScriptImportPanel: the sample button's name sits
// inside one translated sentence, so each language controls the word order.
function Hint() {
  const { t } = useTranslation("script-studio");
  return (
    <p>
      <Trans
        t={t}
        i18nKey="import.desk.noHeadings"
        values={{ sample: t("import.insertSample") }}
        components={{ sample: <strong /> }}
      />
    </p>
  );
}

afterEach(async () => {
  cleanup();
  await changeLanguage("vi");
});

describe("empty outline hint", () => {
  it.each(["vi", "en"] as const)(
    "renders one sentence with the sample name in bold (%s)",
    async (lang) => {
      await changeLanguage(lang);
      const { container } = render(<Hint />);
      const strong = container.querySelector("strong");
      expect(strong).not.toBeNull();
      expect(strong!.textContent).toBeTruthy();
      expect(container.textContent).toContain(strong!.textContent);
      expect(container.textContent).not.toContain("{{");
      expect(container.textContent).not.toContain("<sample>");
    },
  );
});
