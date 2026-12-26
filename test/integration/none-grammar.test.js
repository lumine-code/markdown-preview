const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Markdown previews with no source grammar", () => {
  let editor, preview, renderer;

  beforeEach(async (t) => {
    window.attachToDOM(lumine.workspace.getElement());
    t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => true);
    await lumine.packages.activatePackage("language-gfm");
    await lumine.packages.activatePackage("language-javascript");
    await lumine.packages.activatePackage("markdown-preview");
    editor = await lumine.workspace.open("none-preview.md");
    editor.setText("# Before\n\n```js\nconst value = 1;\n```\n");
    const MarkdownPreviewView = require("../../lib/markdown-preview-view");
    renderer = require("../../lib/renderer");
    preview = new MarkdownPreviewView({ editorId: editor.id });
    window.attachToDOM(preview.element);
    await preview.renderMarkdown();
  });

  afterEach(() => {
    preview.destroy();
    editor.destroy();
  });

  it("releases rendered code editors, skips source processing and resumes with the latest source", async (t) => {
    assert.equal(preview.element.querySelector("h1").textContent, "Before");
    assert.ok(preview.editorCache.editorsByPre.size > 0);
    const read = t.mock.method(preview, "getMarkdownSource");
    const render = t.mock.method(renderer, "toDOMFragment");
    const exportHTML = t.mock.method(renderer, "toHTML");

    lumine.grammars.assignGrammar(editor, lumine.grammars.nullGrammar);
    assert.ok(preview.element.textContent.includes("Preview paused."));
    assert.equal(preview.editorCache.editorsByPre.size, 0);
    editor.setText("# After\n");
    editor.buffer.emitDidStopChangingEvent();
    await preview.renderMarkdown();
    assert.equal(await preview.getHTML(), undefined);
    assert.equal(await preview.buildStandaloneDocument(), null);
    assert.equal(read.mock.callCount(), 0);
    assert.equal(render.mock.callCount(), 0);
    assert.equal(exportHTML.mock.callCount(), 0);

    lumine.grammars.autoAssignLanguageMode(editor.buffer);
    await preview.currentRender.promise;
    assert.equal(preview.element.querySelector("h1").textContent, "After");
    assert.ok(read.mock.callCount() > 0);
    assert.ok(render.mock.callCount() > 0);
  });

  it("cancels an in-flight render when None is selected", async (t) => {
    const requests = [];
    t.mock.method(renderer, "toDOMFragment", (_text, _path, _grammar, _cache, options) => {
      return new Promise((resolve) => {
        requests.push({
          signal: options.signal,
          finish() {
            const fragment = document.createDocumentFragment();
            const heading = document.createElement("h1");
            heading.textContent = "Obsolete render";
            fragment.appendChild(heading);
            resolve([fragment, () => Promise.resolve()]);
          },
        });
      });
    });
    const pending = [preview.renderMarkdown()];
    await conditionPromise(() => requests.length > 0);
    pending.push(preview.renderMarkdown());
    await conditionPromise(() => requests.length > 1);
    lumine.grammars.assignGrammar(editor, lumine.grammars.nullGrammar);
    for (const request of requests) {
      assert.equal(request.signal.aborted, true);
      request.finish();
    }
    await Promise.all(pending);
    assert.ok(preview.element.textContent.includes("Preview paused."));
    assert.ok(!preview.element.textContent.includes("Obsolete render"));
  });

  it("cancels in-flight HTML processing when the source grammar changes", async (t) => {
    let signal;
    t.mock.method(renderer, "toHTML", (_text, _path, _grammar, options) => {
      signal = options.signal;
      return new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve("Obsolete HTML"), { once: true });
      });
    });
    const pending = preview.getHTML();
    await conditionPromise(() => Boolean(signal));
    lumine.grammars.assignGrammar(editor, lumine.grammars.nullGrammar);
    assert.equal(signal.aborted, true);
    assert.equal(await pending, undefined);
  });

  it("disables source preview and HTML-copy commands even if None is in the configured scope list", () => {
    lumine.config.set("markdown-preview.grammars", [lumine.grammars.nullGrammar.scopeName]);
    lumine.grammars.assignGrammar(editor, lumine.grammars.nullGrammar);
    assert.equal(lumine.commands.canDispatch(editor.element, "markdown-preview:toggle"), false);
    assert.equal(lumine.commands.canDispatch(editor.element, "markdown-preview:copy-html"), false);
  });
});
