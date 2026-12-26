const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
function csvFence(source, info = "csv") {
  return `\`\`\`${info}\n${source}\n\`\`\``;
}

function csvRecords(rowCount, columnCount) {
  const record = Array.from({ length: columnCount }, (_, column) => String(column)).join(",");
  return Array(rowCount).fill(record).join("\n");
}

function cellText(root, selector) {
  return Array.from(root.querySelectorAll(selector), (cell) => cell.textContent);
}

describe("Markdown preview CSV fences", () => {
  let mocks;
  for (const useOriginalParser of [true, false]) {
    describe(useOriginalParser ? "with Marked" : "with Markdown-it", () => {
      let editor;
      let preview;
      let renderer;

      beforeEach(async (t) => {
        mocks = t.mock;

        await lumine.packages.activatePackage("markdown-preview");
        renderer = require("../../lib/renderer");
        lumine.config.set("markdown-preview.useOriginalParser", useOriginalParser);
      });

      afterEach(() => {
        if (preview && !preview.destroyed) {
          const pane = lumine.workspace.paneForItem(preview);
          if (pane) pane.destroyItem(preview);
          else preview.destroy();
        }
        editor?.destroy();
        preview = editor = null;
        lumine.config.unset("markdown-preview.useOriginalParser");
      });

      async function openPreview(source) {
        window.attachToDOM(lumine.views.getView(lumine.workspace));
        mocks.method(lumine.packages, "hasActivatedInitialPackages", () => true);
        await lumine.packages.activatePackage("language-gfm");
        editor = await lumine.workspace.open("csv-fences.md");
        editor.setText(source);
        lumine.commands.dispatch(editor.getElement(), "markdown-preview:toggle");
        await conditionPromise(() => {
          preview = lumine.workspace
            .getPaneItems()
            .find((item) => item.element?.matches(".markdown-preview"));
          return preview?.loaded;
        }, "the live Markdown preview to load");
        await preview.currentRender.promise;
      }

      async function renderFragment(source) {
        const cache = new renderer.EditorCache();
        try {
          const [fragment] = await renderer.toDOMFragment(source, undefined, undefined, cache);
          return fragment;
        } finally {
          cache.destroy();
        }
      }

      it("preserves CSV data and footnote navigation in the live pane and standalone HTML", async () => {
        const markup = '<img src=x onerror=report()> &lt; &amp; > "quote"';
        const source = [
          "See [^note].",
          "",
          "```CSV sheet=1",
          "\uFEFFid,note,literal,blank,label",
          '001,"crème, ""citron""","<img src=x onerror=report()> &lt; &amp; > ""quote""",,:smile: 🍋',
          '002,"first line',
          '  second line",[^note],"",日本語',
          "003,,raw,,",
          "```",
          "",
          "> ~~~csv",
          "> Item,Quantity",
          "> pear,02",
          "> ~~~",
          "",
          csvFence("a,b\nx,y", "csvish"),
          "",
          '<pre><code class="language-csv">raw,code</code></pre>',
          "",
          csvFence('bad,row\n"open'),
          "",
          "[^note]: A **real** note.",
          "",
          "    ```csv",
          "    Category,Count",
          "    fruit,01",
          "    ```",
        ].join("\r\n");

        await openPreview(source);
        const exported = new DOMParser().parseFromString(
          await preview.buildStandaloneDocument(),
          "text/html",
        );

        for (const root of [preview.element, exported.body]) {
          const tables = root.querySelectorAll("table.markdown-preview-csv");
          assert.equal(tables.length, 3);
          const [table] = tables;
          assert.deepEqual(cellText(table, "thead th[scope=col]"), [
            "id",
            "note",
            "literal",
            "blank",
            "label",
          ]);
          assert.deepEqual(
            Array.from(table.querySelectorAll("tbody > tr"), (row) => cellText(row, "td")),
            [
              ["001", 'crème, "citron"', markup, "", ":smile: 🍋"],
              ["002", "first line\n  second line", "[^note]", "", "日本語"],
              ["003", "", "raw", "", ""],
            ],
          );
          assert.equal(table.style.whiteSpace, "pre-wrap");
          assert.equal(table.querySelector("img, [onerror], a"), null);
          assert.deepEqual(cellText(root, "blockquote table.markdown-preview-csv td"), [
            "pear",
            "02",
          ]);
          assert.deepEqual(
            Array.from(root.querySelectorAll("pre"), (pre) => {
              const lines = pre.querySelectorAll(".line");
              return lines.length ? cellText(pre, ".line").join("\n") : pre.textContent.trimEnd();
            }),
            ["a,b\nx,y", "raw,code", 'bad,row\n"open'],
          );

          const references = root.querySelectorAll("a[data-footnote-ref]");
          assert.equal(references.length, 1);
          const [reference] = references;
          const note = root.querySelector(reference.getAttribute("href"));
          assert.equal(note.querySelector("strong").textContent, "real");
          assert.deepEqual(cellText(note, "table.markdown-preview-csv td"), ["fruit", "01"]);
          assert.equal(
            note.querySelector("a[data-footnote-backref]").getAttribute("href"),
            `#${reference.id}`,
          );
        }
        const multilineCell = preview.element.querySelector(
          "table.markdown-preview-csv tbody tr:nth-child(2) td:nth-child(2)",
        );
        assert.equal(window.getComputedStyle(multilineCell).whiteSpace, "pre-wrap");
      });

      it("retains normal code blocks for invalid CSV and each per-fence limit", async () => {
        const textAtLimit = "🍋".repeat(16384);
        const supported = [csvRecords(100, 1), csvRecords(1, 1000), textAtLimit, "header\n\nentry"];
        const unsupported = [
          'a,b\n1,"unclosed',
          "a,b\n1",
          csvRecords(101, 1),
          csvRecords(1, 1001),
          `${textAtLimit}x`,
        ];
        const source = [...supported, ...unsupported].map((csv) => csvFence(csv)).join("\n\n");
        const fragment = await renderFragment(source);

        const tables = fragment.querySelectorAll("table.markdown-preview-csv");
        assert.equal(tables.length, 4);
        assert.equal(tables[0].rows.length, 100);
        assert.equal(tables[1].querySelectorAll("th, td").length, 1000);
        assert.equal(tables[2].querySelector("th").textContent, textAtLimit);
        assert.deepEqual(cellText(tables[3], "td"), ["", "entry"]);
        assert.deepEqual(
          cellText(fragment, "pre code.language-csv"),
          unsupported.map((csv) => `${csv}\n`),
        );
      });

      it("bounds the total CSV expansion and resets the allowance for the next document", async () => {
        const denseFence = csvFence(csvRecords(50, 20));
        const lastFence = csvFence("extra");
        const source = [denseFence, denseFence, denseFence, denseFence, lastFence].join("\n\n");
        const fragment = await renderFragment(source);

        assert.equal(
          fragment.querySelectorAll("table.markdown-preview-csv th, table.markdown-preview-csv td")
            .length,
          4000,
        );
        assert.deepEqual(cellText(fragment, "pre code.language-csv"), ["extra\n"]);

        const next = await renderFragment(lastFence);
        assert.deepEqual(cellText(next, "table.markdown-preview-csv th"), ["extra"]);
      });

      it("keeps shared parsers independent and closes the preview on deactivation", async () => {
        const { marked } = await import("marked");
        const csv = "name,value\napple,01";
        const source = csvFence(csv);
        await openPreview(source);
        assert.deepEqual(cellText(preview.element, "table.markdown-preview-csv td"), [
          "apple",
          "01",
        ]);

        function sharedParsersRenderCode() {
          for (const html of [
            lumine.tools.markdown.render(source, { renderMode: "fragment" }),
            marked.parse(source),
          ]) {
            const exported = new DOMParser().parseFromString(html, "text/html");
            assert.equal(exported.querySelector("table"), null);
            assert.deepEqual(cellText(exported, "pre code.language-csv"), [`${csv}\n`]);
          }
        }

        sharedParsersRenderCode();
        await lumine.packages.deactivatePackage("markdown-preview");
        assert.equal(preview.destroyed, true);
        assert.ok(!lumine.workspace.getPaneItems().includes(preview));
        assert.ok(lumine.workspace.getPaneItems().includes(editor));
        assert.equal(
          lumine.commands.canDispatch(editor.getElement(), "markdown-preview:toggle"),
          false,
        );
        sharedParsersRenderCode();
      });
    });
  }
});
