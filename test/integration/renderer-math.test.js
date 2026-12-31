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

    async function holdOpening(t) {
      const workspace = lumine.workspace.getElement();
      const previousStyle = workspace.style.cssText;
      workspace.style.cssText = "position:fixed;inset:0;width:800px;height:420px;";
      t.after(() => {
        workspace.style.cssText = previousStyle;
      });
      const start = Promise.withResolvers();
      const gate = Promise.withResolvers();
      const batch = lumine.tools.math.renderBatch;
      t.mock.method(lumine.tools.math, "renderBatch", async (input, options) => {
        start.resolve(options.signal);
        await gate.promise;
        return batch(input, options);
      });
      t.after(() => gate.resolve());
      const text = [
        "# Introduction",
        "[Result](#result) and [Section](#section)",
        // Keep Section at the end of the initial 120-block lead.
        "Some text.\n\n".repeat(116),
        "## Section",
        "More text.\n\n".repeat(30),
        "Before $a$ after.\n\n".repeat(130),
        "## Result",
      ].join("\n\n");
      const complete = preview(text);
      const signal = await Promise.race([start.promise, complete]);
      assert.ok(signal, "The preview should request equations");
      return { gate, complete, signal };
    }

    it("opens a stable lead while typesetting and keeps a newer scroll and selection", async (t) => {
      const { gate, complete } = await holdOpening(t);
      const port = view.element;
      assert.equal(port.getAttribute("aria-busy"), "true");
      assert.ok(view.loading && !view.loaded);
      assert.ok(
        !port.querySelector("svg, #user-content-result"),
        "the pending section stays detached",
      );
      const heading = port.querySelector("h1");
      assert.equal(heading.textContent, "Introduction");
      const selection = port.ownerDocument.getSelection();
      t.after(() => selection.removeAllRanges());
      selection.setBaseAndExtent(heading.lastChild, 6, heading.lastChild, 1);
      const before = selection.toString();
      assert.ok(before.length > 0);
      const copy = t.mock.method(lumine.clipboard, "write", () => {});
      await view.copyToClipboard();
      assert.equal(copy.mock.calls[0].arguments[0], before);
      port.querySelector('a[href="#result"]').click();
      port.scrollTop = 100;
      const top = port.scrollTop;
      assert.ok(top > 0, "The opening should already scroll");
      const y = heading.getBoundingClientRect().top;
      gate.resolve();
      await complete;
      assert.ok(view.loaded && !view.loading);
      assert.ok(port.querySelector("h1") === heading, "opening stays mounted");
      assert.equal(port.hasAttribute("aria-busy"), false);
      assert.equal(port.scrollTop, top);
      assert.ok(Math.abs(heading.getBoundingClientRect().top - y) < 1);
      assert.equal(selection.toString(), before);
      assert.equal(selection.anchorOffset, 6);
      assert.equal(selection.focusOffset, 1);
      assert.equal(port.querySelectorAll(".lumine-math svg").length, 130);
    });

    it("resolves a link from the opening only after the target is mounted", async (t) => {
      const { gate, complete } = await holdOpening(t);
      view.element.querySelector('a[href="#result"]').click();
      gate.resolve();
      await complete;
      assert.ok(view.element.scrollTop > 0, "The pending link should reveal the target");
      assert.equal(view.element.lastElementChild.textContent, "Result");
    });

    it("realigns an anchor clamped at the temporary end of the opening", async (t) => {
      const { gate, complete } = await holdOpening(t);
      const port = view.element;
      port.querySelector('a[href="#section"]').click();
      const clipped = port.scrollTop;
      assert.ok(clipped > 0, "The section should already be present");
      gate.resolve();
      await complete;
      assert.ok(port.scrollTop > clipped, "The section should align once later content exists");
    });

    it("withdraws a superseded opening before accepting another revision", async (t) => {
      const { gate, complete, signal } = await holdOpening(t);
      assert.equal(view.element.querySelector("h1").textContent, "Introduction");
      editor.setText("# Replacement");
      assert.ok(signal.aborted);
      await view.renderMarkdown();
      gate.resolve();
      await complete;
      assert.equal(view.element.hasAttribute("aria-busy"), false);
      assert.equal(view.element.textContent.trim(), "Replacement");
    });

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
      assert.ok(root.querySelector(".lumine-math svg") === before, "scrolling preserves SVG");
      assert.equal(submit.mock.callCount(), 0);
      editor.getBuffer().append("\n\nAnother $y$");
      await view.renderMarkdown();
      assert.equal(root.dataset.scrollHoverScope, "local");
      assert.ok(root.querySelector('a[href="#next"] .lumine-math svg'));
    });

    it("preserves mounted equations across edits and builds newly inserted subtrees", async () => {
      const body = "Value $a$ and $b$.\n\n$$x^2\\tag{1}$$";
      await preview("# First\n\n" + body);
      const root = view.element;
      const before = Array.from(root.querySelectorAll(".lumine-math > svg"));
      assert.equal(before.length, 3);
      const display = root.querySelector(".lumine-math-display");
      display.setAttribute("data-view-state", "retained");
      let mutations = 0;
      const witness = new MutationObserver((records) => {
        mutations += records.length;
      });
      for (const svg of before)
        witness.observe(svg, { childList: true, subtree: true, attributes: true });
      try {
        editor.setText("# Renamed\n\n" + body.replace("Value", "Updated"));
        await view.renderMarkdown();
        const after = root.querySelectorAll(".lumine-math > svg");
        assert.ok(
          before.every((node, i) => after[i] === node),
          "unmodified SVGs stay mounted",
        );
        assert.equal(display.dataset.viewState, "retained");
        assert.equal(mutations + witness.takeRecords().length, 0);
      } finally {
        witness.disconnect();
      }
      editor.setText("# Renamed\n\nValue $a$ and $c$.\n\n$$x^2\\tag{1}$$\n\n> New $c$ and $a$");
      await view.renderMarkdown();
      assert.ok(
        root.querySelector(".lumine-math svg") === before[0],
        "sibling formula stays mounted",
      );
      assert.equal(root.querySelectorAll(".lumine-math").length, 5);
      assert.equal(root.querySelectorAll("blockquote .lumine-math svg").length, 2);
      assert.ok(root.querySelector('[data-tex="c"] svg path'));
      const exported = new DOMParser().parseFromString(
        await view.buildStandaloneDocument(),
        "text/html",
      );
      assert.equal(exported.querySelectorAll(".lumine-math > svg").length, 5);
      assert.equal(exported.querySelector("[data-view-state]"), null);
    });

    it("fills deferred equations when the same formulas move under a new parent", async () => {
      await preview("First $x$ and $y$.\n\n$$z$$");
      const markup = () =>
        Array.from(view.element.querySelectorAll(".lumine-math"), (node) => node.innerHTML);
      const originalMarkup = markup();
      assert.equal(originalMarkup.length, 3);
      assert.ok(originalMarkup.every((svg) => svg.includes("<path")));
      editor.setText("> First $x$ and $y$.\n>\n> $$z$$");
      await view.renderMarkdown();
      assert.equal(view.element.querySelectorAll("blockquote .lumine-math").length, 3);
      assert.deepEqual(markup(), originalMarkup);
      editor.setText("First $x$ and $y$.\n\n$$z$$");
      await view.renderMarkdown();
      assert.deepEqual(markup(), originalMarkup);
    });

    it("replaces identical-looking placeholders and re-evaluates an edited macro", async () => {
      const source = (letter) => "$\\def\\myvalue{" + letter + "}$\n\n$\\myvalue$";
      const root = () => view.element;
      const glyph = () => root().querySelector("p:last-child svg path").getAttribute("d");
      await preview(source("a"));
      const a = glyph();
      editor.setText(source("b"));
      await view.renderMarkdown();
      assert.notEqual(glyph(), a);
      editor.setText(source("a"));
      await view.renderMarkdown();
      assert.equal(glyph(), a);
      editor.setText(
        '<span class="lumine-math lumine-math-inline" role="math" data-tex="x" aria-label="x"></span>',
      );
      await view.renderMarkdown();
      assert.equal(root().querySelector("svg"), null);
      editor.setText("$x$");
      await view.renderMarkdown();
      assert.ok(root().querySelector(".lumine-math svg path"));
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
