const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Markdown preview metadata", () => {
  let editor, preview;

  beforeEach(async (t) => {
    t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => true);
    await lumine.packages.activatePackage("markdown-preview");
    editor = await lumine.workspace.open();
    editor.setText("# Current document\n\nUnsaved content.");
    const MarkdownPreviewView = require("../../lib/markdown-preview-view");
    preview = new MarkdownPreviewView({ editorId: editor.id });
  });

  afterEach(() => preview.destroy());

  it("includes current source metadata without rereading the backing file", async () => {
    const sections = await preview.getMetadata();
    const text = sections.find((section) => section.id === "markdown-source:text");
    assert.notEqual(text, undefined);
    assert.equal(text.rows.find((row) => row.id === "length").value, editor.buffer.getLength());
    assert.equal(sections[0].rows.find((row) => row.id === "source").value, "Open editor");
  });

  it("invalidates source properties and disposes the observer", (t) => {
    const changed = t.mock.fn();
    const subscription = preview.onDidChangeMetadata(changed);
    editor.setEncoding("utf16le");
    assert.ok(changed.mock.callCount() > 0);
    subscription.dispose();
    changed.mock.resetCalls();
    editor.setEncoding("utf8");
    assert.equal(changed.mock.callCount(), 0);
  });

  it("rejects cancelled requests and ignores results after destruction", async (t) => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(preview.getMetadata({ signal: controller.signal }));
    const deferred = Promise.withResolvers();
    t.mock.method(editor, "getMetadata", () => deferred.promise);
    const request = preview.getMetadata();
    preview.destroy();
    deferred.resolve([]);
    await assert.deepEqual(await request, []);
  });
});
