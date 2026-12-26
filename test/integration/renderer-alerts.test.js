const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Markdown renderer GitHub alerts", () => {
  let renderer;

  async function render(markdown) {
    const cache = new renderer.EditorCache();
    try {
      const [fragment] = await renderer.toDOMFragment(markdown, undefined, undefined, cache);
      return fragment;
    } finally {
      cache.destroy();
    }
  }

  const alertTypes = [
    ["NOTE", "Note"],
    ["TIP", "Tip"],
    ["IMPORTANT", "Important"],
    ["WARNING", "Warning"],
    ["CAUTION", "Caution"],
    ["nOtE", "Note"],
  ];

  for (const useOriginalParser of [true, false]) {
    describe(useOriginalParser ? "with marked" : "with markdown-it", () => {
      beforeEach(async () => {
        await lumine.packages.activatePackage("markdown-preview");
        renderer = require("../../lib/renderer");
        lumine.config.set("markdown-preview.useOriginalParser", useOriginalParser);
      });

      it("renders all five alert types and recognizes mixed-case markers", async () => {
        const markdown = alertTypes.map(([marker]) => `> [!${marker}]\n> Alert body.`).join("\n\n");
        const fragment = await render(markdown);
        const alerts = [...fragment.querySelectorAll("div.markdown-alert")];

        assert.equal(alerts.length, alertTypes.length);
        for (const [index, [, expectedTitle]] of alertTypes.entries()) {
          const alert = alerts[index];
          const title = alert?.querySelector("p.markdown-alert-title");
          assert.equal(
            alert?.classList.contains(`markdown-alert-${expectedTitle.toLowerCase()}`),
            true,
          );
          assert.equal(title?.textContent.trim(), expectedTitle);
          assert.ok(title?.querySelector("svg path"));
          assert.equal(title?.querySelector("svg")?.getAttribute("aria-hidden"), "true");
          assert.equal(title?.nextElementSibling?.textContent, "Alert body.");
        }
        assert.equal(fragment.querySelector("blockquote"), null);
      });

      it("recognizes escaped, entity-encoded, and raw HTML alert markers", async () => {
        const markdown = [
          "> \\[!NOTE]\n> Escaped marker.",
          "> &#91;!TIP]\n> Encoded marker.",
          "<blockquote><p>[!IMPORTANT]<br><strong>HTML with a line break.</strong></p></blockquote>",
          "<blockquote><p>[!WARNING]\nHTML with a newline.</p></blockquote>",
        ].join("\n\n");
        const fragment = await render(markdown);

        const alerts = [...fragment.querySelectorAll("div.markdown-alert")];
        assert.deepEqual(
          alerts.map((alert) => alert.className),
          [
            "markdown-alert markdown-alert-note",
            "markdown-alert markdown-alert-tip",
            "markdown-alert markdown-alert-important",
            "markdown-alert markdown-alert-warning",
          ],
        );
        assert.deepEqual(
          alerts.map((alert) => alert.children[1]?.innerHTML),
          [
            "Escaped marker.",
            "Encoded marker.",
            "<strong>HTML with a line break.</strong>",
            "HTML with a newline.",
          ],
        );
        assert.equal(fragment.querySelector("blockquote"), null);
      });

      it("preserves rendered alert content in the preview and HTML output", async () => {
        lumine.config.set("markdown-preview.useGitHubStyle", false);
        const markdown = [
          "> [!TIP]",
          "> **Read** [the guide](https://example.com/guide).",
          ">",
          "> Another paragraph.",
          ">",
          "> - List item",
        ].join("\n");
        const preview = await render(markdown);
        const exported = document.createElement("template");
        exported.innerHTML = await renderer.toHTML(markdown);

        const alert = preview.querySelector("div.markdown-alert-tip");
        assert.equal(alert?.querySelector("strong")?.textContent, "Read");
        assert.equal(alert?.querySelector("a")?.getAttribute("href"), "https://example.com/guide");
        assert.equal(alert?.querySelector("p:nth-of-type(3)")?.textContent, "Another paragraph.");
        assert.equal(alert?.querySelector("ul > li")?.textContent, "List item");
        assert.equal(
          exported.content.querySelector("div.markdown-alert-tip")?.outerHTML,
          alert?.outerHTML,
        );
      });

      it("accepts a hard break after the marker and retains line breaks in the alert body", async () => {
        lumine.config.set("markdown-preview.breakOnSingleNewline", true);
        const fragment = await render(
          [
            "> [!NOTE]  ",
            "> First line",
            "> Second line",
            "",
            "> [!TIP]\\",
            "> Backslash break.",
          ].join("\n"),
        );

        const body = fragment.querySelector(".markdown-alert-note > .markdown-alert-title + p");
        assert.match(body?.innerHTML.trim(), /^First line<br>\s*Second line$/);
        assert.equal(
          fragment
            .querySelector(".markdown-alert-tip > .markdown-alert-title + p")
            ?.innerHTML.trim(),
          "Backslash break.",
        );
      });

      it("keeps ordinary quotes and literal markers unchanged", async () => {
        const markdown = [
          "> Ordinary quote.",
          "",
          "> [!UNKNOWN]",
          "> Unknown type.",
          "",
          "> Quoted introduction.",
          "> [!NOTE]",
          "",
          "> [!NOTE] Text on the marker line.",
          "",
          "> [!NOTE] **Formatted text on the marker line.**",
          "",
          "> [!NOTE]",
          "",
          "> `[!NOTE]`",
          "",
          "```md",
          "> [!NOTE]",
          "> Fenced example.",
          "```",
        ].join("\n");
        const fragment = await render(markdown);
        const quotes = [...fragment.querySelectorAll("blockquote")];

        assert.equal(fragment.querySelector(".markdown-alert"), null);
        assert.deepEqual(
          quotes.map((quote) => quote.textContent.trim()),
          [
            "Ordinary quote.",
            "[!UNKNOWN]\nUnknown type.",
            "Quoted introduction.\n[!NOTE]",
            "[!NOTE] Text on the marker line.",
            "[!NOTE] Formatted text on the marker line.",
            "[!NOTE]",
            "[!NOTE]",
          ],
        );
        assert.equal(fragment.querySelector("blockquote code")?.textContent, "[!NOTE]");
        assert.equal(
          fragment.querySelector("pre code")?.textContent,
          "> [!NOTE]\n> Fenced example.\n",
        );
      });

      it("keeps alert-shaped quotes inside Markdown blockquotes and raw details as quotes", async () => {
        const fragment = await render(
          [
            "> Outer quote.",
            ">",
            "> > [!NOTE]",
            "> > Inside a quote.",
            "",
            "<details>",
            "",
            "> [!NOTE]",
            "> Inside details.",
            "",
            "</details>",
          ].join("\n"),
        );

        assert.equal(fragment.querySelector(".markdown-alert"), null);
        assert.equal(
          fragment.querySelector("blockquote > blockquote")?.textContent.trim(),
          "[!NOTE]\nInside a quote.",
        );
        assert.equal(
          fragment.querySelector("details > blockquote")?.textContent.trim(),
          "[!NOTE]\nInside details.",
        );
      });
    });
  }
});
