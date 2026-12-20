/*
 * decaffeinate suggestions:
 * DS102: Remove unnecessary code created because of implicit returns
 * DS207: Consider shorter variations of null checks
 * Full docs: https://github.com/decaffeinate/decaffeinate/blob/master/docs/suggestions.md
 */
const path = require("path");
const fs = require("@lumine-code/fs-plus");
const temp = require("@lumine-code/fs-temp").track();

describe("MarkdownPreviewView", function () {
  let preview = null;
  let MarkdownPreviewView;
  let renderer;

  beforeEach(async () => {
    // Makes _.debounce work
    jasmine.useRealClock();

    spyOn(lumine.packages, "hasActivatedInitialPackages").and.returnValue(true);

    await lumine.packages.activatePackage(
      path.dirname(require.resolve("language-ruby/package.json")),
    );
    await lumine.packages.activatePackage("language-javascript");
    await lumine.packages.activatePackage("language-text");
    await lumine.packages.activatePackage("markdown-preview");
    MarkdownPreviewView = require("../lib/markdown-preview-view");
    renderer = require("../lib/renderer");

    const filePath = lumine.project.getDirectories()[0].resolve("subdir/file.markdown");
    preview = new MarkdownPreviewView({ filePath });
    jasmine.attachToDOM(preview.element);
  });

  afterEach(() => preview.destroy());

  it("scrolls a focused preview by a normal and a precise step", async () => {
    await preview.renderMarkdown();
    lumine.config.set("editor.smoothScrolling", false);
    preview.element.style.cssText =
      "position:fixed;top:0;left:0;width:500px;height:240px;overflow:auto";
    const extra = document.createElement("div");
    extra.style.height = "1600px";
    preview.element.appendChild(extra);
    preview.element.focus();
    preview.element.scrollTop = 0;
    const height =
      preview.element.clientHeight - lumine.scrollbars.getGeometry(preview.element).scrollEndInset;
    expect(height).toBeGreaterThan(0);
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
    expect(preview.element.scrollTop).toBeNear(height / 4);
    const top = preview.element.scrollTop;
    await lumine.commands.dispatch(preview.element, "core:scroll-up-precisely");
    expect(preview.element.scrollTop).toBeNear(top - height / 16);
  });

  it("starts a new step from the position set by intervening page navigation", async () => {
    await preview.renderMarkdown();
    lumine.config.set("editor.smoothScrolling", true);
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
    expect(preview.scrollNavigation.active).toBeFalse();
    lumine.commands.dispatch(port, "core:scroll-down");
    await preview.scrollNavigation.finished;
    expect(port.scrollTop).toBeNear(top + height / 4);
  });

  it("keeps ordinary page navigation on Core without the step controller", async () => {
    const scrollbars = lumine.scrollbars;
    scrollbars.createPageScroller = undefined;
    const bindNavigation = spyOn(scrollbars, "bindNavigation");
    let legacy;
    try {
      legacy = new MarkdownPreviewView({ filePath: preview.getPath() });
      await legacy.renderMarkdown();
      const port = legacy.element;
      jasmine.attachToDOM(port);
      port.style.cssText = "position:fixed;top:0;left:0;width:500px;height:240px;overflow:auto";
      const extra = document.createElement("div");
      extra.style.height = "1600px";
      port.append(extra);
      port.scrollTop = 0;

      await lumine.commands.dispatch(port, "core:page-down");
      expect(bindNavigation).not.toHaveBeenCalled();
      expect(port.offsetHeight).toBeGreaterThan(0);
      expect(port.scrollTop).toBe(port.offsetHeight);
    } finally {
      delete scrollbars.createPageScroller;
      legacy?.destroy();
    }
  });

  it("retires in-flight copies and PDF exports when the preview switches files", async () => {
    await preview.renderMarkdown();
    const held = Promise.withResolvers();
    const render = spyOn(renderer, "toHTML").and.returnValue(held.promise);
    const copy = spyOn(lumine.clipboard, "write");
    const print = spyOn(lumine.application, "printToPDF");
    const requests = [preview.copyToClipboard(), preview.exportToPDF("unpublished.pdf")];
    try {
      await conditionPromise(() => render.calls.count() === 2, "both HTML renderers started");
      preview.setPath(lumine.project.getDirectories()[0].resolve("subdir/code-block.md"));
      for (const args of render.calls.allArgs()) expect(args[3].signal.aborted).toBeTrue();
      await Promise.all(requests);
    } finally {
      held.resolve("<p>Previous file</p>");
      await Promise.allSettled(requests);
    }
    expect(copy).not.toHaveBeenCalled();
    expect(print).not.toHaveBeenCalled();
  });

  it("copies the rendered viewport into an independent preview that survives its sibling", async () => {
    await preview.renderMarkdown();
    preview.element.style.maxHeight = "10px";
    preview.element.scrollTop = 10;
    const scrollTop = preview.element.scrollTop;
    expect(scrollTop).toBeGreaterThan(0);
    const copy = preview.copy();
    const second = copy.copy();
    try {
      copy.element.style.maxHeight = "10px";
      jasmine.attachToDOM(copy.element);
      await copy.renderMarkdown();
      expect(copy.element).not.toBe(preview.element);
      expect(copy.element.scrollTop).toBe(scrollTop);
      second.element.style.maxHeight = "10px";
      jasmine.attachToDOM(second.element);
      await second.renderMarkdown();
      expect(second.element).not.toBe(copy.element);
      expect(second.element.scrollTop).toBe(scrollTop);
      preview.destroy();
      expect(copy.destroyed).not.toBe(true);
      await copy.renderMarkdown();
      expect(copy.element.querySelector(".emoji")).not.toBeNull();
    } finally {
      copy.destroy();
      second.destroy();
    }
  });

  it("keeps a viewport changed while a copied preview is finishing its first render", async () => {
    await preview.renderMarkdown();
    preview.element.style.maxHeight = "10px";
    preview.element.scrollTop = 24;
    let finish;
    spyOn(renderer, "toDOMFragment").and.callFake(async () => {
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
      jasmine.attachToDOM(copy.element);
      const render = copy.renderMarkdown();
      await conditionPromise(() => Boolean(finish));
      copy.element.scrollTop = 5;
      expect(copy.element.scrollTop).toBe(5);
      finish();
      await render;
      expect(copy.element.scrollTop).toBe(5);
    } finally {
      finish?.();
      copy.destroy();
    }
  });

  describe("::constructor", function () {
    it("shows a loading spinner and renders the markdown", async () => {
      preview.showLoading();
      expect(preview.element.querySelector(".markdown-spinner")).toBeDefined();

      await preview.renderMarkdown();
      expect(preview.element.querySelector(".emoji")).toBeDefined();
    });

    it("shows an error message when there is an error", function () {
      preview.showError("Not a real file");
      expect(preview.element.textContent).toMatch("Failed");
    });

    it("rerenders the markdown and the scrollTop stays the same", async () => {
      await preview.renderMarkdown();

      preview.element.style.maxHeight = "10px";
      preview.element.scrollTop = 24;
      expect(preview.element.scrollTop).toBe(24);

      await preview.renderMarkdown();
      expect(preview.element.scrollTop).toBe(24);
    });
  });

  describe("in-page anchor links", function () {
    it("uses GitHub-compatible heading ids with the original parser", async function () {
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
      spyOn(launchTarget, "scrollIntoView");
      spyOn(entityTarget, "scrollIntoView");

      launchLink.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      entityLink.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      expect(launchTarget.scrollIntoView).toHaveBeenCalled();
      expect(entityTarget.scrollIntoView).toHaveBeenCalled();
      expect(titleTarget).not.toBeNull();
      expect(htmlTarget).not.toBeNull();
    });

    it("resets original parser heading ids between renders", async function () {
      lumine.config.set("markdown-preview.useOriginalParser", true);
      const markdown = ["## Repeated", "", "## Repeated"].join("\n");

      const firstRender = await renderer.toHTML(markdown);
      const secondRender = await renderer.toHTML(markdown);

      for (const html of [firstRender, secondRender]) {
        expect(html).toContain('id="user-content-repeated"');
        expect(html).toContain('id="user-content-repeated-1"');
        expect(html).not.toContain('id="user-content-repeated-2"');
      }
    });

    it("prefers the generated prefixed id over a colliding raw id", function () {
      preview.element.innerHTML = [
        '<a href="#user-content-foo">User content foo</a>',
        '<h2 id="user-content-foo">Foo</h2>',
        '<h2 id="user-content-user-content-foo">User content foo</h2>',
      ].join("");
      const anchor = preview.element.querySelector('a[href="#user-content-foo"]');
      const rawTarget = preview.element.querySelector("#user-content-foo");
      const prefixedTarget = preview.element.querySelector("#user-content-user-content-foo");
      spyOn(rawTarget, "scrollIntoView");
      spyOn(prefixedTarget, "scrollIntoView");

      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      expect(prefixedTarget.scrollIntoView).toHaveBeenCalled();
      expect(rawTarget.scrollIntoView).not.toHaveBeenCalled();
    });

    it("scrolls to the matching heading when a fragment link is clicked", function () {
      preview.element.innerHTML =
        '<p><a href="#install">Install</a></p><h2 id="install">Install</h2>';
      const anchor = preview.element.querySelector('a[href="#install"]');
      const target = preview.element.querySelector("#install");
      spyOn(target, "scrollIntoView");

      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      expect(target.scrollIntoView).toHaveBeenCalled();
    });

    it("scrolls to a safely prefixed GitHub heading", function () {
      preview.element.innerHTML =
        '<p><a href="#title">Title</a></p><h2 id="user-content-title">Title</h2>';
      const anchor = preview.element.querySelector('a[href="#title"]');
      const target = preview.element.querySelector("#user-content-title");
      spyOn(target, "scrollIntoView");

      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      expect(target.scrollIntoView).toHaveBeenCalled();
    });

    it("does nothing when the fragment has no matching target", function () {
      preview.element.innerHTML = '<p><a href="#missing">Missing</a></p>';
      const anchor = preview.element.querySelector('a[href="#missing"]');

      expect(() =>
        anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })),
      ).not.toThrow();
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
      jasmine.attachToDOM(newPreview.element);
      expect(newPreview.getPath()).toBe(preview.getPath());
    });

    it("does not recreate a preview when the file no longer exists", async () => {
      const filePath = path.join(temp.mkdirSync("markdown-preview-"), "foo.md");
      fs.writeFileSync(filePath, "# Hi");

      preview.destroy();
      preview = new MarkdownPreviewView({ filePath });
      const serialized = preview.serialize();
      // The preview eagerly reads the file to render it; let that read finish so
      // its handle is released, otherwise `removeSync` can't delete the still-open
      // file on Windows and the "file no longer exists" precondition wouldn't hold.
      await preview.renderMarkdown().catch(() => {});
      fs.removeSync(filePath);

      newPreview = lumine.deserializers.deserialize(serialized);
      expect(newPreview).toBeUndefined();
    });

    it("serializes the editor id when opened for an editor", async () => {
      preview.destroy();

      await lumine.workspace.open("new.markdown");

      preview = new MarkdownPreviewView({
        editorId: lumine.workspace.getActiveTextEditor().id,
      });

      jasmine.attachToDOM(preview.element);
      expect(preview.getPath()).toBe(lumine.workspace.getActiveTextEditor().getPath());

      newPreview = lumine.deserializers.deserialize(preview.serialize());
      jasmine.attachToDOM(newPreview.element);
      expect(newPreview.getPath()).toBe(preview.getPath());
    });
  });

  describe("code block conversion to lumine-text-editor tags", function () {
    beforeEach(async () => {
      await preview.renderMarkdown();
    });

    it("removes line decorations on rendered code blocks", function () {
      const editor = preview.element.querySelector("lumine-text-editor[data-grammar='text plain']");
      const decorations = editor.getModel().getDecorations({ class: "cursor-line", type: "line" });
      expect(decorations.length).toBe(0);
    });

    it("sets the editors as read-only", function () {
      preview.element
        .querySelectorAll("lumine-text-editor")
        .forEach((editorElement) => expect(editorElement.getAttribute("tabindex")).toBeNull());
    });

    describe("when the code block's fence name has a matching grammar", function () {
      it("assigns the grammar on the lumine-text-editor", function () {
        const rubyEditor = preview.element.querySelector(
          "lumine-text-editor[data-grammar='source ruby']",
        );
        expect(rubyEditor.getModel().getText()).toBe(`\
def func
  x = 1
end\
`);

        // nested in a list item
        const jsEditor = preview.element.querySelector(
          "lumine-text-editor[data-grammar='source js']",
        );
        expect(jsEditor.getModel().getText()).toBe(`\
if a === 3 {
b = 5
}\
`);
      });
    });

    describe("when the code block's fence name doesn't have a matching grammar", function () {
      it("does not assign a specific grammar", function () {
        const plainEditor = preview.element.querySelector(
          "lumine-text-editor[data-grammar='text plain']",
        );
        expect(plainEditor.getModel().getText()).toBe(`\
function f(x) {
  return x++;
}\
`);
      });
    });

    describe("when an editor cannot find the grammar that is later loaded", () => {
      it("updates the editor grammar", async () => {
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
        expect(rubyEditor.getModel().getText()).toBe(`\
def func
  x = 1
end\
`);
      }, 120000);
    });
  });

  describe("image resolving", function () {
    beforeEach(async () => {
      await preview.renderMarkdown();
    });

    describe("when the image uses a relative path", function () {
      it("resolves to a path relative to the file", function () {
        const image = preview.element.querySelector("img[alt=Image1]");
        expect(image.getAttribute("src")).toBe(
          lumine.project.getDirectories()[0].resolve("subdir/image1.png"),
        );
      });
    });

    describe("when the image uses an absolute path that does not exist", function () {
      it("resolves to a path relative to the project root", function () {
        const image = preview.element.querySelector("img[alt=Image2]");
        expect(image.getAttribute("src")).toBe(
          lumine.project.getDirectories()[0].resolve("tmp/image2.png"),
        );
      });
    });

    describe("when the image uses an absolute path that exists", function () {
      it("doesn't change the URL when allowUnsafeProtocols is true", async () => {
        preview.destroy();

        lumine.config.set("markdown-preview.allowUnsafeProtocols", true);

        const filePath = path.join(temp.mkdirSync("lumine"), "foo.md");
        // Use forward slashes in the Markdown URL so the absolute path is a
        // valid link on Windows too (backslashes get percent-encoded).
        fs.writeFileSync(filePath, `![absolute](${filePath.replace(/\\/g, "/")})`);
        preview = new MarkdownPreviewView({ filePath });
        jasmine.attachToDOM(preview.element);

        await preview.renderMarkdown();

        expect(preview.element.querySelector("img[alt=absolute]").getAttribute("src")).toBe(
          filePath,
        );
      });
    });

    it("removes the URL when allowUnsafeProtocols is false", async () => {
      preview.destroy();

      lumine.config.set("markdown-preview.allowUnsafeProtocols", false);

      const filePath = path.join(temp.mkdirSync("lumine"), "foo.md");
      fs.writeFileSync(filePath, `![absolute](${filePath})`);
      preview = new MarkdownPreviewView({ filePath });
      jasmine.attachToDOM(preview.element);

      await preview.renderMarkdown();

      expect(preview.element.querySelector("img[alt=absolute]").src).toMatch("");
    });

    describe("when the image uses a web URL", function () {
      it("doesn't change the URL", function () {
        const image = preview.element.querySelector("img[alt=Image3]");
        expect(image.src).toBe("http://github.com/image3.png");
      });
    });
  });

  describe("gfm newlines", function () {
    describe("when gfm newlines are not enabled", function () {
      it("creates a single paragraph with <br>", async () => {
        lumine.config.set("markdown-preview.breakOnSingleNewline", false);

        await preview.renderMarkdown();

        expect(preview.element.querySelectorAll("p:last-child br").length).toBe(0);
      });
    });

    describe("when gfm newlines are enabled", function () {
      it("creates a single paragraph with no <br>", async () => {
        lumine.config.set("markdown-preview.breakOnSingleNewline", true);

        await preview.renderMarkdown();

        expect(preview.element.querySelectorAll("p:last-child br").length).toBe(1);
      });
    });
  });

  describe("yaml front matter", function () {
    it("creates a table with the YAML variables", async () => {
      lumine.config.set("markdown-preview.breakOnSingleNewline", true);

      await preview.renderMarkdown();

      expect([...preview.element.querySelectorAll("table th")].map((el) => el.textContent)).toEqual(
        ["variable1", "array", "object", "key"],
      );
      expect([...preview.element.querySelectorAll("table td")].map((el) => el.textContent)).toEqual(
        ["value1", "foo,bar", "keyvalue2", "value2"],
      );
    });
  });

  describe("text selections", function () {
    it("adds the `has-selection` class to the preview depending on if there is a text selection", async () => {
      jasmine.useRealClock();
      expect(preview.element.classList.contains("has-selection")).toBe(false);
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
      jasmine.useRealClock();
      preview.destroy();
      const filePath = lumine.project.getDirectories()[0].resolve("subdir/code-block.md");
      preview = new MarkdownPreviewView({ filePath });
      // Add to workspace for core:save-as command to be propagated up to the workspace
      await lumine.workspace.open(preview);
      jasmine.attachToDOM(lumine.views.getView(lumine.workspace));
    });

    it("saves the rendered HTML and opens it", async () => {
      const outputPath = fs.realpathSync(temp.mkdirSync()) + "output.html";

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

      expect(fs.isFileSync(outputPath)).toBe(false);
      spyOn(preview, "getSaveDialogOptions").and.returnValue({
        defaultPath: outputPath,
      });
      spyOn(lumine.workspace.getMainWindow(), "showSaveDialog").and.callFake((options) =>
        Promise.resolve({ canceled: false, filePath: options.defaultPath }),
      );
      spyOn(preview, "getDocumentStyleSheets").and.returnValue(markdownPreviewStyles);
      spyOn(preview, "getTextEditorStyles").and.returnValue(lumineTextEditorStyles);

      await lumine.commands.dispatch(preview.element, "core:save-as");

      await conditionPromise(() => {
        const activeEditor = lumine.workspace.getActiveTextEditor();
        return activeEditor && activeEditor.getPath() === outputPath;
      });

      const element = document.createElement("div");
      element.innerHTML = fs.readFileSync(outputPath);
      expect(element.querySelector("h1").innerText).toBe("Code Block");
      expect(
        element.querySelector(".line .syntax--source.syntax--js .syntax--constant.syntax--numeric")
          .innerText,
      ).toBe("3");
      expect(
        element.querySelector(".line .syntax--source.syntax--js .syntax--keyword.syntax--control")
          .innerText,
      ).toBe("if");
      expect(
        element.querySelector(".line .syntax--source.syntax--js .syntax--constant.syntax--numeric")
          .innerText,
      ).toBe("3");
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

        expect(bodyTagOf(await preview.buildStandaloneDocument())).not.toContain(
          "data-use-github-style",
        );
      });

      it("carries the GitHub-style attribute when the preview has one", async () => {
        preview.element.setAttribute("data-use-github-style", "dark");

        expect(bodyTagOf(await preview.buildStandaloneDocument())).toContain(
          'data-use-github-style="dark"',
        );
      });

      // The preview's rules read the theme's custom properties, which are
      // declared on `:root` by stylesheets this export never collects.
      it("resolves the custom properties its rules reference", () => {
        preview.element.style.setProperty("--markdown-preview-border", "#abcdef");
        const css = ".markdown-preview td { border: 1px solid var(--markdown-preview-border); }";

        const resolved = preview.resolveThemeVariables(css);

        expect(resolved.startsWith(":root {")).toBe(true);
        expect(resolved).toContain("--markdown-preview-border: #abcdef;");
      });

      it("declares nothing when the rules reference no custom properties", () => {
        expect(preview.resolveThemeVariables(".markdown-preview { color: red; }")).toBe("");
      });

      // A code block used to be appended twice when the render raced the
      // component's update promise.
      it("writes each code-block line once", async () => {
        const exported = await preview.buildStandaloneDocument();
        const element = document.createElement("div");
        element.innerHTML = exported.slice(exported.indexOf("<body"));

        // code-block.md fences exactly three lines.
        expect(element.querySelectorAll("pre.editor-colors .line").length).toBe(3);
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
        expect(extractedStyles.indexOf(textEditorStyle)).toBeGreaterThan(-1);
      });

      it("does not return other styles", function () {
        expect(extractedStyles.indexOf(unrelatedStyle)).toBe(-1);
      });
    });
  });

  describe("when core:copy is triggered", function () {
    beforeEach(async () => {
      preview.destroy();
      preview.element.remove();

      const filePath = lumine.project.getDirectories()[0].resolve("subdir/code-block.md");
      preview = new MarkdownPreviewView({ filePath });
      jasmine.attachToDOM(preview.element);

      await preview.renderMarkdown();
    });

    describe("when there is no text selected", function () {
      it("copies the rendered HTML of the entire Markdown document to the clipboard", async () => {
        expect(lumine.clipboard.read()).toBe("initial clipboard content");

        await lumine.commands.dispatch(preview.element, "core:copy");

        const element = document.createElement("div");
        element.innerHTML = lumine.clipboard.read();
        expect(element.querySelector("h1").innerText).toBe("Code Block");
        expect(
          element.querySelector(
            ".line .syntax--source.syntax--js .syntax--constant.syntax--numeric",
          ).innerText,
        ).toBe("3");
        expect(
          element.querySelector(".line .syntax--source.syntax--js .syntax--keyword.syntax--control")
            .innerText,
        ).toBe("if");
        expect(
          element.querySelector(
            ".line .syntax--source.syntax--js .syntax--constant.syntax--numeric",
          ).innerText,
        ).toBe("3");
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

        expect(clipboardText).toBe(`\
if a === 3 {
  b = 5
}
enc\
`);
      });
    });
  });

  describe("when markdown-preview:select-all is triggered", () => {
    it("selects the entire Markdown preview", async () => {
      const filePath = lumine.project.getDirectories()[0].resolve("subdir/code-block.md");
      const preview2 = new MarkdownPreviewView({ filePath });
      jasmine.attachToDOM(preview2.element);

      await preview.renderMarkdown();

      {
        lumine.commands.dispatch(preview.element, "markdown-preview:select-all");
        const { commonAncestorContainer } = window.getSelection().getRangeAt(0);
        expect(commonAncestorContainer).toEqual(preview.element);
      }

      await preview2.renderMarkdown();

      {
        lumine.commands.dispatch(preview2.element, "markdown-preview:select-all");
        const selection = window.getSelection();
        expect(selection.rangeCount).toBe(1);
        const { commonAncestorContainer } = selection.getRangeAt(0);
        expect(commonAncestorContainer).toEqual(preview2.element);
      }
      preview2.destroy();
    });
  });

  describe("when markdown-preview:zoom-in or markdown-preview:zoom-out are triggered", function () {
    it("increases or decreases the zoom level of the markdown preview element", async () => {
      jasmine.attachToDOM(preview.element);

      await preview.renderMarkdown();

      const originalZoomLevel = getComputedStyle(preview.element).zoom;
      lumine.commands.dispatch(preview.element, "markdown-preview:zoom-in");
      expect(getComputedStyle(preview.element).zoom).toBeGreaterThan(originalZoomLevel);
      lumine.commands.dispatch(preview.element, "markdown-preview:zoom-out");
      expect(getComputedStyle(preview.element).zoom).toBe(originalZoomLevel);
    });
  });

  describe("when GitHub styles are enabled", () => {
    beforeEach(() => {
      lumine.config.set("markdown-preview.useGitHubStyle", true);
      lumine.config.set("markdown-preview.gitHubStyleMode", "light");
    });

    it("uses the GitHub styles", async () => {
      jasmine.attachToDOM(preview.element);

      // It's possible that these values will need to change when the GitHub
      // CSS is updated.
      const expectedColors = {
        light: `rgb(31, 35, 40)`,
        dark: `rgb(240, 246, 252)`,
      };

      await preview.renderMarkdown();

      // Perform some basic sanity checks about these modes.
      expect(preview.element.dataset.useGithubStyle).toBe("light");
      let paragraph = preview.element.querySelector("p");
      expect(getComputedStyle(paragraph).color).toBe(expectedColors.light);

      lumine.config.set("markdown-preview.gitHubStyleMode", "dark");
      expect(preview.element.dataset.useGithubStyle).toBe("dark");
      expect(getComputedStyle(paragraph).color).toBe(expectedColors.dark);

      lumine.config.set("markdown-preview.gitHubStyleMode", "auto");
      expect(preview.element.dataset.useGithubStyle).toBe("auto");
      // We don't know which mode will be preferred on the system we're running
      // on, but as a sanity check we can at least verify that the style value
      // is one of the two values we just asserted.
      expect([expectedColors.light, expectedColors.dark]).toContain(
        getComputedStyle(paragraph).color,
      );
    });
  });
});
