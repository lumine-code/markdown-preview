const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Markdown preview navigation", () => {
  let editor, view, adapter, subscription, main;
  beforeEach(async (t) => {
    window.attachToDOM(lumine.workspace.getElement());
    t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => true);
    main = (await lumine.packages.activatePackage("markdown-preview")).mainModule;
    await lumine.packages.activatePackage("language-gfm");
    editor = await lumine.workspace.open("outline.md", { opener: "text-editor" });
    editor.setText(
      "# Title\n\n### Same\n\n### Same\n\n## **Final** item\n\n~~~text\n# Sample\n~~~",
    );
    view = main.createMarkdownPreviewView({ editorId: editor.id });
    await lumine.workspace.open(view);
    await view.renderMarkdown();
    adapter = main.provideNavigationAdapter();
  });
  afterEach(() => {
    subscription?.dispose();
    view?.destroy();
  });
  it("uses rendered headings, preserves nesting and discards stale destinations", async (t) => {
    assert.equal(adapter.handlesItem(view), true);
    assert.equal(adapter.handlesItem(editor), false);
    let list;
    subscription = adapter.observeHeaders(view, (rows) => {
      if (rows) list = rows;
    });
    assert.deepEqual(
      list.map((h) => h.text),
      ["Title"],
    );
    assert.deepEqual(
      list[0].children.map((h) => h.text),
      ["Same", "Same", "Final item"],
    );
    const first = list[0].children[0],
      second = list[0].children[1];
    assert.notEqual(first.id, second.id);
    const scroll = t.mock.method(second.node, "scrollIntoView", () => {});
    adapter.navigateTo(view, second, { focus: false });
    assert.equal(scroll.mock.callCount(), 1);
    editor.setText("# Replacement");
    await view.renderMarkdown();
    assert.deepEqual(
      list.map((h) => h.text),
      ["Replacement"],
    );
    adapter.navigateTo(view, second);
    assert.equal(scroll.mock.callCount(), 1);
    view.showError({ message: "Invalid" });
    assert.deepEqual(list, []);
  });
  it("tracks the viewport and stops publishing after disposal", async (t) => {
    view.element.style.cssText = "position:absolute;top:0;width:720px;height:280px;";
    editor.setText(
      "# A\n\n" + "Paragraph\n\n".repeat(40) + "## B\n\n" + "Paragraph\n\n".repeat(40),
    );
    await view.renderMarkdown();
    const publish = t.mock.fn();
    subscription = adapter.observeHeaders(view, publish);
    const child = publish.mock.calls.at(0).arguments[0][0].children[0];
    adapter.navigateTo(view, child);
    await conditionPromise(
      () =>
        publish.mock.calls
          .map((call) => call.arguments)
          .some(([, opts]) =>
            opts?.stateChanges?.some((change) => change.currentCount && change.path.length === 2),
          ),
      "active heading",
      2200,
    );
    subscription.dispose();
    publish.mock.resetCalls();
    editor.setText("No headings");
    await view.renderMarkdown();
    assert.equal(publish.mock.callCount(), 0);
  });
});
