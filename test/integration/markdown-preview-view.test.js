const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
/*
 * decaffeinate suggestions:
 * DS102: Remove unnecessary code created because of implicit returns
 * DS207: Consider shorter variations of null checks
 * Full docs: https://github.com/decaffeinate/decaffeinate/blob/master/docs/suggestions.md
 */
const path = require("path");
const { pathToFileURL } = require("node:url");
const fs = require("node:fs");

describe("MarkdownPreviewView", function () {
  let preview = null;
  let MarkdownPreviewView;
  let renderer;

  beforeEach(async (testContext) => {
    testContext.mock.method(lumine.packages, "hasActivatedInitialPackages", () => true);

    await lumine.packages.activatePackage(
      path.dirname(require.resolve("language-ruby/package.json")),
    );
    await lumine.packages.activatePackage("language-javascript");
    await lumine.packages.activatePackage("language-text");
    await lumine.packages.activatePackage("markdown-preview");
    MarkdownPreviewView = require("../../lib/markdown-preview-view");
    renderer = require("../../lib/renderer");

    const filePath = lumine.project.getDirectories()[0].resolve("subdir/file.markdown");
    preview = new MarkdownPreviewView({ filePath });
    window.attachToDOM(preview.element);
  });

  afterEach(() => preview.destroy());

  it("coalesces grammar changes and cancels pending work when closed", async (t) => {
    await preview.renderMarkdown();
    const render = t.mock.method(preview, "renderMarkdown", async () => {});
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const grammar = lumine.grammars.grammarForScopeName("source.js");
    const changed = () => lumine.grammars.emitter.emit("did-update-grammar", grammar);
    changed();
    t.mock.timers.tick(100);
    changed();
    t.mock.timers.tick(249);
    assert.equal(render.mock.callCount(), 0);
    t.mock.timers.tick(1);
    assert.equal(render.mock.callCount(), 1);
    changed();
    preview.destroy();
    t.mock.timers.tick(250);
    assert.equal(render.mock.callCount(), 1);
  });

  it("scrolls a focused preview by a normal and a precise step", async () => {
    await preview.renderMarkdown();
    lumine.config.set("core.smoothScrolling", false);
    preview.element.style.cssText =
      "position:fixed;top:0;left:0;width:500px;height:240px;overflow:auto";
    const extra = document.createElement("div");
    extra.style.height = "1600px";
    preview.element.appendChild(extra);
    preview.element.focus();
    preview.element.scrollTop = 0;
    const height =
      preview.element.clientHeight - lumine.scrollbars.getGeometry(preview.element).scrollEndInset;
    assert.ok(height > 0);
    for (const type of ["keydown", "keyup"])
      preview.element.dispatchEvent(
        new KeyboardEvent(type, {
          key: "PageDown",
          code: "PageDown",
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    assert.ok(Math.abs(preview.element.scrollTop - height / 4) <= 1);
    const top = preview.element.scrollTop;
    await lumine.commands.dispatch(preview.element, "core:scroll-up-precisely");
    assert.ok(Math.abs(preview.element.scrollTop - (top - height / 16)) <= 1);
  });

  it("starts a new step from the position set by intervening page navigation", async () => {
    await preview.renderMarkdown();
    lumine.config.set("core.smoothScrolling", true);
    const port = preview.element;
    port.style.cssText = "position:fixed;top:0;left:0;width:500px;height:240px;overflow:auto";
    const extra = document.createElement("div");
    extra.style.height = "1600px";
    port.appendChild(extra);
    port.focus();
    const height = port.clientHeight - lumine.scrollbars.getGeometry(port).scrollEndInset;
    lumine.commands.dispatch(port, "core:scroll-down");
    lumine.commands.dispatch(port, "core:page-down");
    const top = port.scrollTop;
    assert.equal(preview.scrollNavigation.active, false);
    lumine.commands.dispatch(port, "core:scroll-down");
    await preview.scrollNavigation.finished;
    assert.ok(Math.abs(port.scrollTop - (top + height / 4)) <= 1);
  });

  it("keeps ordinary page navigation on Core without the step controller", async (testContext) => {
    const scrollbars = lumine.scrollbars;
    scrollbars.createPageScroller = undefined;
    const bindNavigation = testContext.mock.method(scrollbars, "bindNavigation", () => {});
    let legacy;
    try {
      legacy = new MarkdownPreviewView({ filePath: preview.getPath() });
      await legacy.renderMarkdown();
      const port = legacy.element;
      window.attachToDOM(port);
      port.style.cssText = "position:fixed;top:0;left:0;width:500px;height:240px;overflow:auto";
      const extra = document.createElement("div");
      extra.style.height = "1600px";
      port.append(extra);
      port.scrollTop = 0;

      await lumine.commands.dispatch(port, "core:page-down");
      assert.equal(bindNavigation.mock.callCount(), 0);
      assert.ok(port.offsetHeight > 0);
      assert.equal(port.scrollTop, port.offsetHeight);
    } finally {
      delete scrollbars.createPageScroller;
      legacy?.destroy();
    }
  });

  it("retires in-flight copies and PDF exports when the preview switches files", async (testContext) => {
    await preview.renderMarkdown();
    const held = Promise.withResolvers();
    const render = testContext.mock.method(renderer, "toHTML", () => held.promise);
    const copy = testContext.mock.method(lumine.clipboard, "write", () => {});
    const print = testContext.mock.method(lumine.application, "printToPDF", () => {});
    const requests = [preview.copyToClipboard(), preview.exportToPDF("unpublished.pdf")];
    try {
      await conditionPromise(() => render.mock.callCount() === 2, "both HTML renderers started");
      preview.setPath(lumine.project.getDirectories()[0].resolve("subdir/code-block.md"));
      for (const args of globalThis.callArgs(render)) assert.equal(args[3].signal.aborted, true);
      await Promise.all(requests);
    } finally {
      held.resolve("<p>Previous file</p>");
      await Promise.allSettled(requests);
    }
    assert.equal(copy.mock.callCount(), 0);
    assert.equal(print.mock.callCount(), 0);
  });

  it("copies the rendered viewport into an independent preview that survives its sibling", async () => {
    await preview.renderMarkdown();
    preview.element.style.maxHeight = "10px";
    preview.element.scrollTop = 10;
    const scrollTop = preview.element.scrollTop;
    assert.ok(scrollTop > 0);
    const copy = preview.copy();
    const second = copy.copy();
    try {
      copy.element.style.maxHeight = "10px";
      window.attachToDOM(copy.element);
      await copy.renderMarkdown();
      assert.notEqual(copy.element, preview.element);
      assert.equal(copy.element.scrollTop, scrollTop);
      second.element.style.maxHeight = "10px";
      window.attachToDOM(second.element);
      await second.renderMarkdown();
      assert.notEqual(second.element, copy.element);
      assert.equal(second.element.scrollTop, scrollTop);
      preview.destroy();
      assert.notEqual(copy.destroyed, true);
      await copy.renderMarkdown();
      assert.notEqual(copy.element.querySelector(".emoji"), null);
    } finally {
      copy.destroy();
      second.destroy();
    }
  });

  it("keeps a viewport changed while a copied preview is finishing its first render", async (testContext) => {
    await preview.renderMarkdown();
    preview.element.style.maxHeight = "10px";
    preview.element.scrollTop = 24;
    let finish;
    testContext.mock.method(renderer, "toDOMFragment", async () => {
      const fragment = document.createDocumentFragment();
      const content = document.createElement("div");
      content.style.height = "1200px";
      fragment.appendChild(content);
      return [
        fragment,
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      ];
    });
    const copy = preview.copy();
    try {
      copy.element.style.maxHeight = "10px";
      window.attachToDOM(copy.element);
      const render = copy.renderMarkdown();
      await conditionPromise(() => Boolean(finish));
      copy.element.scrollTop = 5;
      assert.equal(copy.element.scrollTop, 5);
      finish();
      await render;
      assert.equal(copy.element.scrollTop, 5);
    } finally {
      finish?.();
      copy.destroy();
    }
  });

  describe("::constructor", function () {
    it("delays the loading ring, pauses it behind another tab and retires it on render", async () => {
      const pane = preview.getElement();
      window.attachToDOM(pane);
      preview.showLoading();
      const ring = () => getComputedStyle(preview.element, "::before");
      assert.equal(ring().backgroundImage, "none");
      assert.equal(ring().width, "64px");
      assert.equal(ring().height, "64px");
      assert.equal(ring().visibility, "hidden");
      assert.match(getComputedStyle(preview.element, "::after").content, /Loading Markdown/);
      const animations = preview.element.getAnimations({ subtree: true });
      const delays = animations.filter((a) => a.animationName === "markdown-preview-delay");
      assert.equal(delays.length, 2);
      for (const delay of delays) {
        assert.equal(delay.effect.getTiming().duration, 0);
        assert.equal(delay.effect.getTiming().delay, 750);
        delay.finish();
      }
      assert.equal(ring().visibility, "visible");
      const rotation = animations.find((a) => a.animationName === "markdown-preview-spin");
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
        assert.equal(rotation, undefined);
      } else {
        assert.ok(rotation);
        assert.equal(rotation.effect.getTiming().delay, 750);
        pane.setAttribute("data-pane-layout-inactive", "");
        assert.equal(ring().animationPlayState, "running, paused");
        pane.removeAttribute("data-pane-layout-inactive");
        assert.equal(ring().animationPlayState.split(", ").at(-1), "running");
      }

      await preview.renderMarkdown();
      assert.equal(preview.element.classList.contains("loading"), false);
      assert.equal(ring().animationName, "none");
      assert.ok(preview.element.querySelector(".emoji"));
    });

    it("shows an error message when there is an error", function () {
      preview.showError("Not a real file");
      assert.match(preview.element.textContent, new RegExp("Failed"));
    });

    it("rerenders the markdown and the scrollTop stays the same", async () => {
      await preview.renderMarkdown();

      preview.element.style.maxHeight = "10px";
      preview.element.scrollTop = 24;
      assert.equal(preview.element.scrollTop, 24);

      await preview.renderMarkdown();
      assert.equal(preview.element.scrollTop, 24);
    });
  });

  describe("in-page anchor links", function () {
    it("uses GitHub-compatible heading ids with the original parser", async function (testContext) {
      lumine.config.set("markdown-preview.useOriginalParser", true);
      const html = await renderer.toHTML(
        [
          "[Launch](#-launch)",
          "",
          "## 🚀 Launch",
          "",
          "[Title](#title)",
          "",
          "## Title",
          "",
          "[HTML](#helloworld)",
          "",
          "## Hello<span>world</span>",
          "",
          "[Café](#caf%C3%A9)",
          "",
          "## Caf&eacute;",
        ].join("\n"),
      );
      preview.element.innerHTML = html;

      const launchLink = preview.element.querySelector('a[href="#-launch"]');
      const launchTarget = preview.element.querySelector("#user-content--launch");
      const titleTarget = preview.element.querySelector("#user-content-title");
      const htmlTarget = preview.element.querySelector("#user-content-helloworld");
      const entityLink = preview.element.querySelector('a[href="#caf%C3%A9"]');
      const entityTarget = preview.element.querySelector("#user-content-café");
      testContext.mock.method(launchTarget, "scrollIntoView", () => {});
      testContext.mock.method(entityTarget, "scrollIntoView", () => {});

      launchLink.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      entityLink.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      assert.ok(launchTarget.scrollIntoView.mock.callCount() > 0);
      assert.ok(entityTarget.scrollIntoView.mock.callCount() > 0);
      assert.notEqual(titleTarget, null);
      assert.notEqual(htmlTarget, null);
    });

    it("resets original parser heading ids between renders", async function () {
      lumine.config.set("markdown-preview.useOriginalParser", true);
      const markdown = ["## Repeated", "", "## Repeated"].join("\n");

      const firstRender = await renderer.toHTML(markdown);
      const secondRender = await renderer.toHTML(markdown);

      for (const html of [firstRender, secondRender]) {
        assert.ok(html.includes('id="user-content-repeated"'));
        assert.ok(html.includes('id="user-content-repeated-1"'));
        assert.ok(!html.includes('id="user-content-repeated-2"'));
      }
    });

    it("prefers the generated prefixed id over a colliding raw id", function (testContext) {
      preview.element.innerHTML = [
        '<a href="#user-content-foo">User content foo</a>',
        '<h2 id="user-content-foo">Foo</h2>',
        '<h2 id="user-content-user-content-foo">User content foo</h2>',
      ].join("");
      const anchor = preview.element.querySelector('a[href="#user-content-foo"]');
      const rawTarget = preview.element.querySelector("#user-content-foo");
      const prefixedTarget = preview.element.querySelector("#user-content-user-content-foo");
      testContext.mock.method(rawTarget, "scrollIntoView", () => {});
      testContext.mock.method(prefixedTarget, "scrollIntoView", () => {});

      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      assert.ok(prefixedTarget.scrollIntoView.mock.callCount() > 0);
      assert.equal(rawTarget.scrollIntoView.mock.callCount(), 0);
    });

    it("scrolls to the matching heading when a fragment link is clicked", function (testContext) {
      preview.element.innerHTML =
        '<p><a href="#install">Install</a></p><h2 id="install">Install</h2>';
      const anchor = preview.element.querySelector('a[href="#install"]');
      const target = preview.element.querySelector("#install");
      testContext.mock.method(target, "scrollIntoView", () => {});

      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      assert.ok(target.scrollIntoView.mock.callCount() > 0);
    });

    it("scrolls to a safely prefixed GitHub heading", function (testContext) {
      preview.element.innerHTML =
        '<p><a href="#title">Title</a></p><h2 id="user-content-title">Title</h2>';
      const anchor = preview.element.querySelector('a[href="#title"]');
      const target = preview.element.querySelector("#user-content-title");
      testContext.mock.method(target, "scrollIntoView", () => {});

      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      assert.ok(target.scrollIntoView.mock.callCount() > 0);
    });

    it("does nothing when the fragment has no matching target", function () {
      preview.element.innerHTML = '<p><a href="#missing">Missing</a></p>';
      const anchor = preview.element.querySelector('a[href="#missing"]');

      assert.doesNotThrow(() =>
        anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })),
      );
    });
  });

  describe("serialization", function () {
    let newPreview = null;

    afterEach(function () {
      if (newPreview) {
        newPreview.destroy();
      }
    });

    it("recreates the preview when serialized/deserialized", function () {
      newPreview = lumine.deserializers.deserialize(preview.serialize());
      window.attachToDOM(newPreview.element);
      assert.equal(newPreview.getPath(), preview.getPath());
    });

    it("does not recreate a preview when the file no longer exists", async () => {
      const filePath = path.join(globalThis.createTempDirectory("markdown-preview-"), "foo.md");
      fs.writeFileSync(filePath, "# Hi");

      preview.destroy();
      preview = new MarkdownPreviewView({ filePath });
      const serialized = preview.serialize();
      // The preview eagerly reads the file to render it; let that read finish so
      // its handle is released, otherwise `removeSync` can't delete the still-open
      // file on Windows and the "file no longer exists" precondition wouldn't hold.
      await preview.renderMarkdown().catch(() => {});
      fs.rmSync(filePath, { force: true });

      newPreview = lumine.deserializers.deserialize(serialized);
      assert.equal(newPreview, undefined);
    });

    it("serializes the editor id when opened for an editor", async () => {
      preview.destroy();

      await lumine.workspace.open("new.markdown");

      preview = new MarkdownPreviewView({
        editorId: lumine.workspace.getActiveTextEditor().id,
      });

      window.attachToDOM(preview.element);
      assert.equal(preview.getPath(), lumine.workspace.getActiveTextEditor().getPath());

      newPreview = lumine.deserializers.deserialize(preview.serialize());
      window.attachToDOM(newPreview.element);
      assert.equal(newPreview.getPath(), preview.getPath());
    });
  });

  describe("code block conversion to lumine-text-editor tags", function () {
    beforeEach(async () => {
      await preview.renderMarkdown();
    });

    it("removes line decorations on rendered code blocks", function () {
      const editor = preview.element.querySelector("lumine-text-editor[data-grammar='text plain']");
      const decorations = editor.getModel().getDecorations({ class: "cursor-line", type: "line" });
      assert.equal(decorations.length, 0);
    });

    it("sets the editors as read-only", function () {
      preview.element
        .querySelectorAll("lumine-text-editor")
        .forEach((editorElement) => assert.equal(editorElement.getAttribute("tabindex"), null));
    });

    describe("when the code block's fence name has a matching grammar", function () {
      it("assigns the grammar on the lumine-text-editor", function () {
        const rubyEditor = preview.element.querySelector(
          "lumine-text-editor[data-grammar='source ruby']",
        );
        assert.equal(
          rubyEditor.getModel().getText(),
          `\
def func
  x = 1
end\
`,
        );

        // nested in a list item
        const jsEditor = preview.element.querySelector(
          "lumine-text-editor[data-grammar='source js']",
        );
        assert.equal(
          jsEditor.getModel().getText(),
          `\
if a === 3 {
b = 5
}\
`,
        );
      });
    });

    describe("when the code block's fence name doesn't have a matching grammar", function () {
      it("does not assign a specific grammar", function () {
        const plainEditor = preview.element.querySelector(
          "lumine-text-editor[data-grammar='text plain']",
        );
        assert.equal(
          plainEditor.getModel().getText(),
          `\
function f(x) {
  return x++;
}\
`,
        );
      });
    });

    describe("when an editor cannot find the grammar that is later loaded", () => {
      it("updates the editor grammar", { timeout: 120000 }, async () => {
        // Assert on the editor models, not on render counts or on the
        // `data-grammar` attribute: re-renders arrive on a debounce and can
        // coalesce, and the attribute only refreshes when the editor
        // component updates, which an invisible component defers. The
        // models are what the renderer reassigns.
        const grammarScopes = () =>
          Array.from(
            preview.element.querySelectorAll("lumine-text-editor"),
            (element) => element.getModel().getGrammar().scopeName,
          );

        await lumine.packages.deactivatePackage("language-ruby");

        await conditionPromise(
          () => !grammarScopes().includes("source.ruby"),
          "the ruby code block to lose its grammar after deactivation",
          30000,
        );

        await lumine.packages.activatePackage(
          path.dirname(require.resolve("language-ruby/package.json")),
        );

        await conditionPromise(
          () => grammarScopes().includes("source.ruby"),
          "the ruby code block to regain its grammar after reactivation",
          30000,
        );

        const rubyEditor = Array.from(preview.element.querySelectorAll("lumine-text-editor")).find(
          (element) => element.getModel().getGrammar().scopeName === "source.ruby",
        );
        assert.equal(
          rubyEditor.getModel().getText(),
          `\
def func
  x = 1
end\
`,
        );
      });
    });
  });

  describe("image resolving", function () {
    beforeEach(async () => {
      await preview.renderMarkdown();
    });

    describe("when the image uses a relative path", function () {
      it("resolves to a path relative to the file", function () {
        const image = preview.element.querySelector("img[alt=Image1]");
        assert.equal(
          image.getAttribute("src"),
          lumine.application.getMediaURL(
            lumine.project.getDirectories()[0].resolve("subdir/image1.png"),
          ),
        );
      });
    });

    describe("when the image uses an absolute path that does not exist", function () {
      it("resolves to a path relative to the project root", function () {
        const image = preview.element.querySelector("img[alt=Image2]");
        assert.equal(
          image.getAttribute("src"),
          lumine.application.getMediaURL(
            lumine.project.getDirectories()[0].resolve("tmp/image2.png"),
          ),
        );
      });
    });

    describe("when the image uses an absolute path that exists", function () {
      it("addresses the absolute local image when allowUnsafeProtocols is true", async () => {
        preview.destroy();

        lumine.config.set("markdown-preview.allowUnsafeProtocols", true);

        const filePath = path.join(globalThis.createTempDirectory("lumine"), "foo.md");
        // Use forward slashes in the Markdown URL so the absolute path is a
        // valid link on Windows too (backslashes get percent-encoded).
        fs.writeFileSync(filePath, `![absolute](${filePath.replace(/\\/g, "/")})`);
        preview = new MarkdownPreviewView({ filePath });
        window.attachToDOM(preview.element);

        await preview.renderMarkdown();

        assert.equal(
          preview.element.querySelector("img[alt=absolute]").getAttribute("src"),
          lumine.application.getMediaURL(filePath),
        );
      });
    });

    it("strips an explicit file URL when allowUnsafeProtocols is false", async () => {
      preview.destroy();

      lumine.config.set("markdown-preview.allowUnsafeProtocols", false);

      const filePath = path.join(globalThis.createTempDirectory("lumine"), "foo.md");
      fs.writeFileSync(filePath, `![absolute](${pathToFileURL(filePath).href})`);
      preview = new MarkdownPreviewView({ filePath });
      window.attachToDOM(preview.element);

      await preview.renderMarkdown();

      assert.equal(preview.element.querySelector("img[alt=absolute]").getAttribute("src"), null);
    });

    it("resolves an image from the parent directory in the mounted preview", async () => {
      const image = preview.element.querySelector("img[alt=Image3]");
      assert.equal(
        image.getAttribute("src"),
        lumine.application.getMediaURL(
          lumine.project.getDirectories()[0].resolve("github-style-swatch.svg"),
        ),
      );
      await image.decode();
      assert.ok(image.naturalWidth > 0);
    });
  });

  describe("gfm newlines", function () {
    describe("when gfm newlines are not enabled", function () {
      it("creates a single paragraph with <br>", async () => {
        lumine.config.set("markdown-preview.breakOnSingleNewline", false);

        await preview.renderMarkdown();

        assert.equal(preview.element.querySelectorAll("p:last-child br").length, 0);
      });
    });

    describe("when gfm newlines are enabled", function () {
      it("creates a single paragraph with no <br>", async () => {
        lumine.config.set("markdown-preview.breakOnSingleNewline", true);

        await preview.renderMarkdown();

        assert.equal(preview.element.querySelectorAll("p:last-child br").length, 1);
      });
    });
  });

  describe("yaml front matter", function () {
    it("creates a table with the YAML variables", async () => {
      lumine.config.set("markdown-preview.breakOnSingleNewline", true);

      await preview.renderMarkdown();

      assert.deepEqual(
        [...preview.element.querySelectorAll("table th")].map((el) => el.textContent),
        ["variable1", "array", "object", "key"],
      );
      assert.deepEqual(
        [...preview.element.querySelectorAll("table td")].map((el) => el.textContent),
        ["value1", "foo,bar", "keyvalue2", "value2"],
      );
    });
  });

  describe("text selections", function () {
    it("adds the `has-selection` class to the preview depending on if there is a text selection", async () => {
      assert.equal(preview.element.classList.contains("has-selection"), false);
      await conditionPromise(() => document.querySelector("lumine-text-editor"));
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.selectAllChildren(document.querySelector("lumine-text-editor"));

      await conditionPromise(() => preview.element.classList.contains("has-selection") === true);

      selection.removeAllRanges();

      await conditionPromise(() => preview.element.classList.contains("has-selection") === false);
    });
  });

  describe("when core:save-as is triggered", function () {
    beforeEach(async () => {
      preview.destroy();
      const filePath = lumine.project.getDirectories()[0].resolve("subdir/code-block.md");
      preview = new MarkdownPreviewView({ filePath });
      // Add to workspace for core:save-as command to be propagated up to the workspace
      await lumine.workspace.open(preview);
      window.attachToDOM(lumine.views.getView(lumine.workspace));
    });

    it("saves the rendered HTML and opens it", async (testContext) => {
      const outputPath = path.join(
        fs.realpathSync(globalThis.createTempDirectory()),
        "output.html",
      );

      const createRule = (selector, css) => ({
        selectorText: selector,
        cssText: `${selector} ${css}`,
      });
      const markdownPreviewStyles = [
        {
          rules: [createRule(".markdown-preview", "{ color: orange; }")],
        },
        {
          rules: [
            createRule(".not-included", "{ color: green; }"),
            createRule(".markdown-preview :host", "{ color: purple; }"),
          ],
        },
      ];

      const lumineTextEditorStyles = [
        "lumine-text-editor .line { color: brown; }\nlumine-text-editor .number { color: cyan; }",
        "lumine-text-editor :host .something { color: black; }",
        "lumine-text-editor .hr { background: url(lumine://markdown-preview/assets/hr.png); }",
      ];

      await preview.renderMarkdown();

      assert.equal(fs.existsSync(outputPath), false);
      testContext.mock.method(preview, "getSaveDialogOptions", () => ({
        defaultPath: outputPath,
      }));
      testContext.mock.method(lumine.workspace.getMainWindow(), "showSaveDialog", (options) =>
        Promise.resolve({ canceled: false, filePath: options.defaultPath }),
      );
      testContext.mock.method(preview, "getDocumentStyleSheets", () => markdownPreviewStyles);
      testContext.mock.method(preview, "getTextEditorStyles", () => lumineTextEditorStyles);

      await lumine.commands.dispatch(preview.element, "core:save-as");

      await conditionPromise(() => {
        const activeEditor = lumine.workspace.getActiveTextEditor();
        return activeEditor && activeEditor.getPath() === outputPath;
      });

      const element = document.createElement("div");
      element.innerHTML = fs.readFileSync(outputPath);
      assert.equal(element.querySelector("h1").innerText, "Code Block");
      assert.equal(
        element.querySelector(".line .syntax--source.syntax--js .syntax--constant.syntax--numeric")
          .innerText,
        "3",
      );
      assert.equal(
        element.querySelector(".line .syntax--source.syntax--js .syntax--keyword.syntax--control")
          .innerText,
        "if",
      );
      assert.equal(
        element.querySelector(".line .syntax--source.syntax--js .syntax--constant.syntax--numeric")
          .innerText,
        "3",
      );
    });

    // Three ways the exported document used to stop looking like the preview it
    // was made from. All of them are invisible in the editor and only show up
    // once the document is opened somewhere else.
    describe("the standalone document", function () {
      beforeEach(async () => {
        await preview.renderMarkdown();
      });

      // The GitHub-style rules name the attribute in their own selectors, so
      // only the body tag can answer whether the document carries one.
      const bodyTagOf = (exported) => {
        const start = exported.indexOf("<body");
        return exported.slice(start, exported.indexOf(">", start) + 1);
      };

      // The base stylesheet hangs off `.markdown-preview:not([data-use-github-style])`,
      // so writing the attribute out unconditionally matched that `:not()`
      // against a present attribute and silently dropped every base rule.
      it("omits the GitHub-style attribute exactly when the preview does", async () => {
        preview.element.removeAttribute("data-use-github-style");

        assert.ok(
          !bodyTagOf(await preview.buildStandaloneDocument()).includes("data-use-github-style"),
        );
      });

      it("carries the GitHub-style attribute when the preview has one", async () => {
        preview.element.setAttribute("data-use-github-style", "dark");

        assert.ok(
          bodyTagOf(await preview.buildStandaloneDocument()).includes(
            'data-use-github-style="dark"',
          ),
        );
      });

      // The preview's rules read the theme's custom properties, which are
      // declared on `:root` by stylesheets this export never collects.
      it("resolves the custom properties its rules reference", () => {
        preview.element.style.setProperty("--markdown-preview-border", "#abcdef");
        const css = ".markdown-preview td { border: 1px solid var(--markdown-preview-border); }";

        const resolved = preview.resolveThemeVariables(css);

        assert.equal(resolved.startsWith(":root {"), true);
        assert.ok(resolved.includes("--markdown-preview-border: #abcdef;"));
      });

      it("declares nothing when the rules reference no custom properties", () => {
        assert.equal(preview.resolveThemeVariables(".markdown-preview { color: red; }"), "");
      });

      // A code block used to be appended twice when the render raced the
      // component's update promise.
      it("writes each code-block line once", async () => {
        const exported = await preview.buildStandaloneDocument();
        const element = document.createElement("div");
        element.innerHTML = exported.slice(exported.indexOf("<body"));

        // code-block.md fences exactly three lines.
        assert.equal(element.querySelectorAll("pre.editor-colors .line").length, 3);
      });
    });

    describe("text editor style extraction", function () {
      let [extractedStyles] = [];

      const textEditorStyle = ".editor-style .extraction-test { color: blue; }";
      const unrelatedStyle = ".something else { color: red; }";

      beforeEach(function () {
        lumine.styles.addStyleSheet(textEditorStyle, {
          context: "lumine-text-editor",
        });

        lumine.styles.addStyleSheet(unrelatedStyle, {
          context: "unrelated-context",
        });

        return (extractedStyles = preview.getTextEditorStyles());
      });

      it("returns an array containing lumine-text-editor css style strings", function () {
        assert.ok(extractedStyles.indexOf(textEditorStyle) > -1);
      });

      it("does not return other styles", function () {
        assert.equal(extractedStyles.indexOf(unrelatedStyle), -1);
      });
    });
  });

  describe("when core:copy is triggered", function () {
    beforeEach(async () => {
      preview.destroy();
      preview.element.remove();

      const filePath = lumine.project.getDirectories()[0].resolve("subdir/code-block.md");
      preview = new MarkdownPreviewView({ filePath });
      window.attachToDOM(preview.element);

      await preview.renderMarkdown();
    });

    describe("when there is no text selected", function () {
      it("copies the rendered HTML of the entire Markdown document to the clipboard", async () => {
        assert.equal(lumine.clipboard.read(), "initial clipboard content");

        await lumine.commands.dispatch(preview.element, "core:copy");

        const element = document.createElement("div");
        element.innerHTML = lumine.clipboard.read();
        assert.equal(element.querySelector("h1").innerText, "Code Block");
        assert.equal(
          element.querySelector(
            ".line .syntax--source.syntax--js .syntax--constant.syntax--numeric",
          ).innerText,
          "3",
        );
        assert.equal(
          element.querySelector(".line .syntax--source.syntax--js .syntax--keyword.syntax--control")
            .innerText,
          "if",
        );
        assert.equal(
          element.querySelector(
            ".line .syntax--source.syntax--js .syntax--constant.syntax--numeric",
          ).innerText,
          "3",
        );
      });
    });

    describe("when there is a text selection", function () {
      it("directly copies the selection to the clipboard", function () {
        const selection = window.getSelection();
        selection.removeAllRanges();
        const range = document.createRange();
        range.setStart(document.querySelector("lumine-text-editor"), 0);
        range.setEnd(document.querySelector("p").firstChild, 3);
        selection.addRange(range);

        lumine.commands.dispatch(preview.element, "core:copy");
        // Windows' clipboard normalizes line endings to CRLF on the round-trip.
        const clipboardText = lumine.clipboard.read().replace(/\r\n/g, "\n");

        assert.equal(
          clipboardText,
          `\
if a === 3 {
  b = 5
}
enc\
`,
        );
      });
    });
  });

  describe("when markdown-preview:select-all is triggered", () => {
    it("selects the entire Markdown preview", async () => {
      const filePath = lumine.project.getDirectories()[0].resolve("subdir/code-block.md");
      const preview2 = new MarkdownPreviewView({ filePath });
      window.attachToDOM(preview2.element);

      await preview.renderMarkdown();

      {
        lumine.commands.dispatch(preview.element, "markdown-preview:select-all");
        const { commonAncestorContainer } = window.getSelection().getRangeAt(0);
        assert.deepEqual(commonAncestorContainer, preview.element);
      }

      await preview2.renderMarkdown();

      {
        lumine.commands.dispatch(preview2.element, "markdown-preview:select-all");
        const selection = window.getSelection();
        assert.equal(selection.rangeCount, 1);
        const { commonAncestorContainer } = selection.getRangeAt(0);
        assert.deepEqual(commonAncestorContainer, preview2.element);
      }
      preview2.destroy();
    });
  });

  describe("when markdown-preview:zoom-in or markdown-preview:zoom-out are triggered", function () {
    it("increases or decreases the zoom level of the markdown preview element", async () => {
      window.attachToDOM(preview.element);

      await preview.renderMarkdown();

      const originalZoomLevel = getComputedStyle(preview.element).zoom;
      lumine.commands.dispatch(preview.element, "markdown-preview:zoom-in");
      assert.ok(getComputedStyle(preview.element).zoom > originalZoomLevel);
      lumine.commands.dispatch(preview.element, "markdown-preview:zoom-out");
      assert.equal(getComputedStyle(preview.element).zoom, originalZoomLevel);
    });
  });

  describe("when GitHub styles are enabled", () => {
    beforeEach(() => {
      lumine.config.set("markdown-preview.useGitHubStyle", true);
      lumine.config.set("markdown-preview.gitHubStyleMode", "light");
    });

    it("uses the GitHub styles", async () => {
      window.attachToDOM(preview.element);

      // It's possible that these values will need to change when the GitHub
      // CSS is updated.
      const expectedColors = {
        light: `rgb(31, 35, 40)`,
        dark: `rgb(240, 246, 252)`,
      };

      await preview.renderMarkdown();

      // Perform some basic sanity checks about these modes.
      assert.equal(preview.element.dataset.useGithubStyle, "light");
      let paragraph = preview.element.querySelector("p");
      assert.equal(getComputedStyle(paragraph).color, expectedColors.light);

      lumine.config.set("markdown-preview.gitHubStyleMode", "dark");
      assert.equal(preview.element.dataset.useGithubStyle, "dark");
      assert.equal(getComputedStyle(paragraph).color, expectedColors.dark);

      lumine.config.set("markdown-preview.gitHubStyleMode", "auto");
      assert.equal(preview.element.dataset.useGithubStyle, "auto");
      // We don't know which mode will be preferred on the system we're running
      // on, but as a sanity check we can at least verify that the style value
      // is one of the two values we just asserted.
      assert.ok(
        [expectedColors.light, expectedColors.dark].includes(getComputedStyle(paragraph).color),
      );
    });
  });
});
