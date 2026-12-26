const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Markdown Preview application menu context", () => {
  let main;

  beforeEach(async (t) => {
    await lumine.packages.activatePackage("language-text");
    main = (await lumine.packages.activatePackage("markdown-preview")).mainModule;
    t.mock.method(lumine.notifications, "addWarning", () => {});
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("markdown-preview");
  });

  it("disables document actions outside an editor or preview", (t) => {
    const context = t.mock.method(main, "commandContext", () => ({ item: {}, editor: null }));
    lumine.commands.dispatch(lumine.workspace.getElement(), "markdown-preview:toggle");
    assert.equal(
      lumine.commands.canDispatch(lumine.workspace.getElement(), "markdown-preview:toggle"),
      false,
    );
    assert.equal(context.mock.callCount(), 0);
    assert.equal(
      lumine.commands.canDispatch(
        lumine.workspace.getElement(),
        "markdown-preview:toggle-github-style",
      ),
      true,
    );
  });

  it("checks the configured grammar without initializing a preview", async (t) => {
    const editor = await lumine.workspace.open();
    const changed = t.mock.method(lumine.commands, "invalidateAvailability");
    lumine.config.set("markdown-preview.grammars", []);
    assert.equal(
      lumine.commands.canDispatch(editor.getElement(), "markdown-preview:toggle"),
      false,
    );
    lumine.config.set("markdown-preview.grammars", [editor.getGrammar().scopeName]);
    assert.equal(lumine.commands.canDispatch(editor.getElement(), "markdown-preview:toggle"), true);
    assert.ok(changed.mock.callCount() > 0);
    editor.destroy();
  });

  it("stays quiet when there is no active pane item", (t) => {
    t.mock.method(main, "commandContext", () => ({ item: null, editor: null }));
    lumine.commands.dispatch(lumine.workspace.getElement(), "markdown-preview:toggle");
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 0);
  });
  it("dispatches once when a preview contains an embedded editor", (t) => {
    const preview = document.createElement("div");
    preview.className = "markdown-preview";
    const editor = lumine.workspace.buildTextEditor();
    preview.appendChild(editor.element);
    window.attachToDOM(preview);
    const toggle = t.mock.method(main, "toggle", () => {});
    lumine.config.set("markdown-preview.grammars", [editor.getGrammar().scopeName]);
    try {
      lumine.commands.dispatch(editor.element, "markdown-preview:toggle");
      assert.equal(toggle.mock.callCount(), 1);
    } finally {
      editor.destroy();
      preview.remove();
    }
  });
});
