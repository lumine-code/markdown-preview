const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");

describe("Markdown preview tab layout", () => {
  let editor, view, pane, root, port;
  const frame = () => new Promise(requestAnimationFrame);
  const offsets = ({ scrollLeft, scrollTop }) => [scrollLeft, scrollTop];

  beforeEach(async (t) => {
    const workspace = lumine.workspace;
    globalThis.attachToDOM(workspace.getElement());
    workspace.getElement().style.cssText = "position:fixed;inset:0;width:720px;height:420px;";
    t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => true);
    await lumine.packages.activatePackage("language-gfm");
    const main = (await lumine.packages.activatePackage("markdown-preview")).mainModule;
    editor = await workspace.open("retained.md", { opener: "text-editor" });
    await editor.whenGrammarSettled();
    editor.setText(
      [
        "# **Searchable** preview",
        "[Distant section](#destination)",
        '<div style="width: 8000px">Wide</div>',
        "A paragraph.\n\n".repeat(90),
        "## Destination",
        "Last paragraph.",
      ].join("\n\n"),
    );
    view = main.createMarkdownPreviewView({ editorId: editor.id });
    await workspace.open(view);
    await view.currentRender.promise;
    pane = workspace.paneForItem(view);
    root = lumine.views.getView(view);
    port = view.element;
  });

  afterEach(() => {
    document.getSelection().removeAllRanges();
    view?.destroy();
    editor?.destroy();
  });

  it("keeps the document mounted but unreachable until the tab becomes active", async (t) => {
    const height = root.clientHeight;
    const heading = port.querySelector("h1");
    const link = port.querySelector("a");
    assert.ok(height > 0);
    assert.ok(document.activeElement === port);
    assert.equal(root.hasAttribute("tabindex"), false);
    assert.equal(port.getAttribute("role"), "document");
    assert.equal(port.getAttribute("aria-label"), "Markdown preview");
    const render = t.mock.method(view, "renderMarkdown");
    pane.activateItem(editor, { activatePane: true });
    await frame();
    assert.equal(getComputedStyle(root).contentVisibility, "hidden");
    assert.equal(root.clientHeight, height);
    assert.equal(port.checkVisibility(), false);
    assert.equal(window.find("Searchable preview", true, false, true), false);
    assert.ok(!document.elementsFromPoint(200, 150).some((node) => root.contains(node)));
    root.focus();
    link.focus();
    assert.ok(editor.getElement().contains(document.activeElement));
    pane.activateItem(view, { activatePane: true });
    await frame();
    assert.ok(document.activeElement === port);
    assert.ok(heading === port.querySelector("h1") && heading.checkVisibility());
    assert.equal(render.mock.callCount(), 0);
    assert.equal(port.scrollTop, 0);
    assert.equal(window.find("Searchable preview", true, false, true), true);
    assert.ok(port.contains(document.getSelection().anchorNode));
    const copy = t.mock.method(lumine.clipboard, "write", () => {});
    document.getSelection().selectAllChildren(heading);
    await lumine.commands.dispatch(port, "core:copy");
    assert.equal(copy.mock.calls[0].arguments[0], "Searchable preview");
    link.click();
    assert.ok(port.scrollTop > 0);
    await lumine.commands.dispatch(port, "core:move-to-top");
    assert.equal(port.scrollTop, 0);
  });

  it("captures both axes before the scroll event even when returning to zero", async () => {
    for (const point of [
      [120, 480],
      [0, 0],
    ]) {
      port.scrollTo(...point);
      assert.deepEqual(offsets(port), point);
      pane.activateItem(editor, { activatePane: true });
      assert.deepEqual(offsets(view.serialize()), point);
      const copy = view.copy();
      try {
        assert.deepEqual(offsets(copy.serialize()), point);
      } finally {
        copy.destroy();
      }
      await frame();
      port.dispatchEvent(new Event("scroll"));
      assert.deepEqual(offsets(view.serialize()), point);
      pane.activateItem(view, { activatePane: true });
      assert.deepEqual(offsets(port), point);
      await frame();
      assert.deepEqual(offsets(port), point);
    }
  });

  it("uses the current pane bounds after zooming, resizing and restyling a hidden preview", async () => {
    const workspace = lumine.workspace.getElement();
    await lumine.commands.dispatch(port, "markdown-preview:zoom-in");
    for (const [width, github] of [
      [490, false],
      [720, true],
    ]) {
      pane.activateItem(editor, { activatePane: true });
      workspace.style.width = width + "px";
      lumine.config.set("markdown-preview.useGitHubStyle", github);
      await view.currentRender.promise;
      assert.ok(pane.getActiveItem() === editor);
      pane.activateItem(view, { activatePane: true });
      await frame();
      const bounds = root.getBoundingClientRect();
      const documentBounds = port.getBoundingClientRect();
      assert.ok(bounds.width > 0 && bounds.width <= width);
      for (const edge of ["left", "top", "right", "bottom"])
        assert.ok(Math.abs(documentBounds[edge] - bounds[edge]) <= 1, edge);
      assert.equal(port.hasAttribute("data-use-github-style"), github);
      assert.ok(port.scrollHeight > port.clientHeight);
    }
  });

  it("postpones outline geometry until a retained tab returns without a resize", async (t) => {
    port.scrollTop = port.scrollHeight;
    await frame();
    pane.activateItem(editor, { activatePane: true });
    const heading = port.querySelector("h2");
    const measure = t.mock.method(heading, "getBoundingClientRect");
    const publish = t.mock.fn();
    const main = lumine.packages.getActivePackage("markdown-preview").mainModule;
    const subscription = main.provideNavigationAdapter().observeHeaders(view, publish);
    t.after(() => subscription.dispose());
    port.dispatchEvent(new Event("scroll"));
    await frame();
    await frame();
    assert.equal(measure.mock.callCount(), 0);
    assert.equal(publish.mock.callCount(), 1);
    pane.activateItem(view, { activatePane: true });
    await globalThis.waitForFrames(() => measure.mock.callCount() > 0);
    assert.ok(publish.mock.callCount() > 1);
  });

  it("keeps prose intact when unrelated syntax and code editor settings change", async (t) => {
    await lumine.packages.activatePackage("language-javascript");
    const render = t.mock.method(view, "renderMarkdown", async () => {});
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const grammar = lumine.grammars.grammarForScopeName("source.js");
    lumine.grammars.emitter.emit("did-update-grammar", grammar);
    for (const key of ["editor.softWrap", "editor.showInvisibles"])
      lumine.config.set(key, !lumine.config.get(key));
    lumine.config.set("editor.tabLength", 5);
    t.mock.timers.tick(250);
    assert.equal(render.mock.callCount(), 0);
    lumine.config.set("markdown-preview.renderMath", false);
    assert.equal(render.mock.callCount(), 1);
  });

  for (const original of [true, false]) {
    it(`keeps later lists, code and selection when a ${original ? "marked" : "markdown-it"} heading changes`, async () => {
      lumine.config.set("markdown-preview.useOriginalParser", original);
      editor.setText(
        "## Old\n\n" +
          Array.from({ length: 32 }, (_, i) => `- Item ${i}\n- Second\n\n## Section ${i}\n\n`).join(
            "",
          ) +
          "~~~text\nCode\n~~~",
      );
      await view.renderMarkdown();
      const old = port.querySelector("h2");
      const lists = Array.from(port.querySelectorAll("ul"));
      const code = port.querySelector("lumine-text-editor");
      const selected = lists.at(-1).firstElementChild;
      document.getSelection().selectAllChildren(selected);
      for (const heading of ["## New", "### New"]) {
        await editor.setTextInBufferRange(
          [
            [0, 0],
            [0, 6],
          ],
          heading,
        );
        await view.renderMarkdown();
        const target = port.querySelector("#user-content-new")?.closest("h2, h3");
        assert.ok(target && !old.isConnected);
        assert.equal(target.localName, heading.startsWith("###") ? "h3" : "h2");
        assert.equal(lists.length, 32);
        assert.ok(lists.every((list) => port.contains(list)));
        assert.ok(code && code === port.querySelector("lumine-text-editor"));
        assert.equal(document.getSelection().toString(), "Item 31");
      }
    });
  }

  it("updates a hidden document without measuring it or displacing the current tab", async (t) => {
    port.scrollTo(120, 480);
    await frame();
    pane.activateItem(editor, { activatePane: true });
    const capture = t.mock.method(view, "captureScrollPosition");
    editor.getBuffer().append("\n\nAn equation $x^2$.");
    await view.renderMarkdown();
    assert.equal(capture.mock.callCount(), 0);
    assert.ok(pane.getActiveItem() === editor);
    assert.equal(port.checkVisibility(), false);
    assert.deepEqual(offsets(view.serialize()), [120, 480]);
    pane.activateItem(view, { activatePane: true });
    await frame();
    const formula = port.querySelector('.lumine-math[data-tex="x^2"]');
    assert.ok(formula?.querySelector("svg path"));
    assert.equal(formula.getAttribute("aria-label"), "x^2");
    assert.deepEqual(offsets(port), [120, 480]);
  });
});
