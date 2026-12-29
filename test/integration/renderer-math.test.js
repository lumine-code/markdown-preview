const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");

for (const original of [true, false]) {
  describe(`Markdown math with ${original ? "marked" : "markdown-it"}`, () => {
    let main, editor, view, subscription;

    beforeEach(async (t) => {
      globalThis.attachToDOM(lumine.workspace.getElement());
      t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => true);
      main = (await lumine.packages.activatePackage("markdown-preview")).mainModule;
      await lumine.packages.activatePackage("language-gfm");
      lumine.config.set("markdown-preview.useOriginalParser", original);
      editor = await lumine.workspace.open("math.md", { opener: "text-editor" });
      await editor.whenGrammarSettled();
    });

    afterEach(() => {
      subscription?.dispose();
      view?.destroy();
      editor?.destroy();
      subscription = view = editor = null;
      lumine.config.unset("markdown-preview.renderMath");
      lumine.config.unset("markdown-preview.useGitHubStyle");
      lumine.config.unset("markdown-preview.useOriginalParser");
    });

    async function preview(markdown) {
      editor.setText(markdown);
      view = main.createMarkdownPreviewView({ editorId: editor.id });
      await lumine.workspace.open(view, { split: "right", activatePane: false });
      await view.currentRender.promise;
    }

    it("renders equations alongside CSV and code in the live pane, HTML and PDF input", async (t) => {
      lumine.config.set("markdown-preview.useGitHubStyle", original);
      await preview(
        [
          "A $x_1 + x_2$ sum and $`a*b`$. `$literal$` costs \\$5.",
          "",
          "From $5 to $7. <code>$raw$</code>",
          "",
          "> $$",
          "> \\frac{a}{b}",
          "> $$",
          "",
          "~~~math",
          "x^2",
          "~~~",
          "",
          "~~~csv",
          "Name,Value",
          "literal,$x$",
          "~~~",
          "",
          "[^unused]: $invisible$",
        ].join("\r\n"),
      );
      const print = t.mock.method(
        lumine.application,
        "printToPDF",
        globalThis.mockResult.async({ outcome: "success" }),
      );
      const html = await view.buildStandaloneDocument();
      await view.exportToPDF("math.pdf");
      const body = (source) => new DOMParser().parseFromString(source, "text/html").body;
      for (const root of [view.element, body(html), body(print.mock.calls[0].arguments[0])]) {
        const equations = (mode) =>
          Array.from(root.querySelectorAll(`.lumine-math-${mode}`), (node) => node.dataset.tex);
        assert.deepEqual(equations("inline"), ["x_1 + x_2", "a*b"]);
        assert.deepEqual(equations("display"), ["\\frac{a}{b}", "x^2"]);
        assert.ok(root.querySelector("blockquote .lumine-math-display svg"));
        for (const equation of root.querySelectorAll(".lumine-math")) {
          assert.ok(equation.querySelector("svg path[d]:not(defs *)"));
          assert.equal(equation.getAttribute("aria-label"), equation.dataset.tex);
        }
        assert.equal(root.querySelector("[data-mjx-error], script, pre, svg use"), null);
        assert.deepEqual(
          Array.from(root.querySelectorAll("code"), (code) => code.textContent),
          ["$literal$", "$raw$"],
        );
        assert.ok(root.textContent.includes("costs $5."));
        assert.ok(root.textContent.includes("From $5 to $7."));
        const cell = root.querySelector("table.markdown-preview-csv td:last-child");
        assert.equal(cell.textContent, "$x$");
      }
    });

    it("keeps equation headings navigable when math is toggled", async (t) => {
      await preview("# $x$\n\n# Value **$y$** here\n\n[Go](#x)");
      let labels;
      subscription = main.provideNavigationAdapter().observeHeaders(view, (headers) => {
        if (headers) labels = headers.map((header) => header.text);
      });
      assert.deepEqual(labels, ["x", "Value y here"]);
      const target = view.element.querySelector("#user-content-x");
      const scroll = t.mock.method(target, "scrollIntoView", () => {});
      view.element.querySelector('p a[href="#x"]').click();
      assert.equal(scroll.mock.callCount(), 1);

      lumine.config.set("markdown-preview.renderMath", false);
      await view.currentRender.promise;
      assert.equal(view.element.querySelector(".lumine-math"), null);
      assert.equal(view.element.querySelector("h1").textContent, "$x$");
      lumine.config.set("markdown-preview.renderMath", true);
      await view.currentRender.promise;
      assert.equal(view.element.querySelectorAll("h1 .lumine-math-inline").length, 2);
      assert.deepEqual(labels, ["x", "Value y here"]);
    });

    it("keeps scroll hover local to the preview across equation edits", async (t) => {
      await preview("[Link $x$](#next)\n\n" + "Expression $x^2$.\n\n".repeat(40) + "# Next");
      const root = view.element;
      const scroller = root.ownerDocument.defaultView;
      root.style.cssText = "height:200px; max-height:200px; overflow:auto";
      await globalThis.conditionPromise(() => root.scrollHeight > root.clientHeight);
      const before = root.querySelector(".lumine-math svg");
      const submit = t.mock.method(lumine.tools.math, "renderBatch");
      assert.equal(root.dataset.scrollHoverScope, "local");
      root.scrollTop = 320;
      await new Promise((resolve) => scroller.requestAnimationFrame(resolve));
      assert.ok(root.scrollTop > 0);
      assert.equal(root.hasAttribute("data-scroll-hover-muted"), false);
      assert.equal(root.querySelector(".lumine-math svg"), before);
      assert.equal(submit.mock.callCount(), 0);
      editor.getBuffer().append("\n\nAnother $y$");
      await view.renderMarkdown();
      assert.equal(root.dataset.scrollHoverScope, "local");
      assert.ok(root.querySelector('a[href="#next"] .lumine-math svg'));
    });

    it("keeps TeX in plain text copied from the rendered preview", async (t) => {
      await preview("Before $x^2$ after");
      const copy = t.mock.method(lumine.clipboard, "write", () => {});
      const selection = view.element.ownerDocument.getSelection();
      try {
        selection.selectAllChildren(view.element.querySelector("p"));
        await view.copyToClipboard();
        assert.equal(copy.mock.calls[0].arguments[0], "Before $x^2$ after");
        selection.selectAllChildren(view.element.querySelector(".lumine-math-inline"));
        await view.copyToClipboard();
        assert.equal(copy.mock.calls[1].arguments[0], "$x^2$");
      } finally {
        selection.removeAllRanges();
      }
    });

    it("copies only the selected equation as self-contained HTML", async (t) => {
      editor.setText("$a$ and $b$");
      editor.setSelectedBufferRange([
        [0, 0],
        [0, 3],
      ]);
      const copy = t.mock.method(lumine.clipboard, "write", () => {});
      await lumine.commands.dispatch(editor.getElement(), "markdown-preview:copy-html");
      assert.equal(copy.mock.callCount(), 1);
      const template = document.createElement("template");
      template.innerHTML = copy.mock.calls[0].arguments[0];
      assert.equal(template.content.querySelectorAll(".lumine-math").length, 1);
      assert.ok(template.content.querySelector('.lumine-math[data-tex="a"] svg path'));
      assert.equal(template.content.querySelector("script, [data-mjx-error]"), null);
    });
  });
}
