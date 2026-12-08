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
  for (const useOriginalParser of [true, false]) {
    describe(useOriginalParser ? "with Marked" : "with Markdown-it", () => {
      let editor;
      let preview;
      let renderer;

      beforeEach(async () => {
        jasmine.useRealClock();
        await lumine.packages.activatePackage("markdown-preview");
        renderer = require("../lib/renderer");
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
        jasmine.attachToDOM(lumine.views.getView(lumine.workspace));
        spyOn(lumine.packages, "hasActivatedInitialPackages").and.returnValue(true);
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
          expect(tables).toHaveLength(3);
          const [table] = tables;
          expect(cellText(table, "thead th[scope=col]")).toEqual([
            "id",
            "note",
            "literal",
            "blank",
            "label",
          ]);
          expect(
            Array.from(table.querySelectorAll("tbody > tr"), (row) => cellText(row, "td")),
          ).toEqual([
            ["001", 'crème, "citron"', markup, "", ":smile: 🍋"],
            ["002", "first line\n  second line", "[^note]", "", "日本語"],
            ["003", "", "raw", "", ""],
          ]);
          expect(table.style.whiteSpace).toBe("pre-wrap");
          expect(table.querySelector("img, [onerror], a")).toBeNull();
          expect(cellText(root, "blockquote table.markdown-preview-csv td")).toEqual([
            "pear",
            "02",
          ]);
          expect(
            Array.from(root.querySelectorAll("pre"), (pre) => {
              const lines = pre.querySelectorAll(".line");
              return lines.length ? cellText(pre, ".line").join("\n") : pre.textContent.trimEnd();
            }),
          ).toEqual(["a,b\nx,y", "raw,code", 'bad,row\n"open']);

          const references = root.querySelectorAll("a[data-footnote-ref]");
          expect(references).toHaveLength(1);
          const [reference] = references;
          const note = root.querySelector(reference.getAttribute("href"));
          expect(note.querySelector("strong").textContent).toBe("real");
          expect(cellText(note, "table.markdown-preview-csv td")).toEqual(["fruit", "01"]);
          expect(note.querySelector("a[data-footnote-backref]").getAttribute("href")).toBe(
            `#${reference.id}`,
          );
        }
        const multilineCell = preview.element.querySelector(
          "table.markdown-preview-csv tbody tr:nth-child(2) td:nth-child(2)",
        );
        expect(window.getComputedStyle(multilineCell).whiteSpace).toBe("pre-wrap");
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
        expect(tables).toHaveLength(4);
        expect(tables[0].rows).toHaveLength(100);
        expect(tables[1].querySelectorAll("th, td")).toHaveLength(1000);
        expect(tables[2].querySelector("th").textContent).toBe(textAtLimit);
        expect(cellText(tables[3], "td")).toEqual(["", "entry"]);
        expect(cellText(fragment, "pre code.language-csv")).toEqual(
          unsupported.map((csv) => `${csv}\n`),
        );
      });

      it("bounds the total CSV expansion and resets the allowance for the next document", async () => {
        const denseFence = csvFence(csvRecords(50, 20));
        const lastFence = csvFence("extra");
        const source = [denseFence, denseFence, denseFence, denseFence, lastFence].join("\n\n");
        const fragment = await renderFragment(source);

        expect(
          fragment.querySelectorAll("table.markdown-preview-csv th, table.markdown-preview-csv td"),
        ).toHaveLength(4000);
        expect(cellText(fragment, "pre code.language-csv")).toEqual(["extra\n"]);

        const next = await renderFragment(lastFence);
        expect(cellText(next, "table.markdown-preview-csv th")).toEqual(["extra"]);
      });

      it("keeps shared parsers independent and closes the preview on deactivation", async () => {
        const { marked } = await import("marked");
        const csv = "name,value\napple,01";
        const source = csvFence(csv);
        await openPreview(source);
        expect(cellText(preview.element, "table.markdown-preview-csv td")).toEqual(["apple", "01"]);

        function sharedParsersRenderCode() {
          for (const html of [
            lumine.tools.markdown.render(source, { renderMode: "fragment" }),
            marked.parse(source),
          ]) {
            const exported = new DOMParser().parseFromString(html, "text/html");
            expect(exported.querySelector("table")).toBeNull();
            expect(cellText(exported, "pre code.language-csv")).toEqual([`${csv}\n`]);
          }
        }

        sharedParsersRenderCode();
        await lumine.packages.deactivatePackage("markdown-preview");
        expect(preview.destroyed).toBeTrue();
        expect(lumine.workspace.getPaneItems()).not.toContain(preview);
        expect(lumine.workspace.getPaneItems()).toContain(editor);
        expect(
          lumine.commands.canDispatch(editor.getElement(), "markdown-preview:toggle"),
        ).toBeFalse();
        sharedParsersRenderCode();
      });
    });
  }
});
