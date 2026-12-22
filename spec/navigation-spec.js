describe("Markdown preview navigation", () => {
  let editor, view, adapter, subscription, main;
  beforeEach(async () => {
    jasmine.useRealClock();
    jasmine.attachToDOM(lumine.workspace.getElement());
    spyOn(lumine.packages, "hasActivatedInitialPackages").and.returnValue(true);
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
  it("uses rendered headings, preserves nesting and discards stale destinations", async () => {
    expect(adapter.handlesItem(view)).toBe(true);
    expect(adapter.handlesItem(editor)).toBe(false);
    let list;
    subscription = adapter.observeHeaders(view, (rows) => {
      if (rows) list = rows;
    });
    expect(list.map((h) => h.text)).toEqual(["Title"]);
    expect(list[0].children.map((h) => h.text)).toEqual(["Same", "Same", "Final item"]);
    const first = list[0].children[0],
      second = list[0].children[1];
    expect(first.id).not.toBe(second.id);
    const scroll = spyOn(second.node, "scrollIntoView");
    adapter.navigateTo(view, second, { focus: false });
    expect(scroll).toHaveBeenCalledTimes(1);
    editor.setText("# Replacement");
    await view.renderMarkdown();
    expect(list.map((h) => h.text)).toEqual(["Replacement"]);
    adapter.navigateTo(view, second);
    expect(scroll).toHaveBeenCalledTimes(1);
    view.showError({ message: "Invalid" });
    expect(list).toEqual([]);
  });
  it("tracks the viewport and stops publishing after disposal", async () => {
    view.element.style.cssText = "position:absolute;top:0;width:720px;height:280px;";
    editor.setText(
      "# A\n\n" + "Paragraph\n\n".repeat(40) + "## B\n\n" + "Paragraph\n\n".repeat(40),
    );
    await view.renderMarkdown();
    const publish = jasmine.createSpy("publish");
    subscription = adapter.observeHeaders(view, publish);
    const child = publish.calls.first().args[0][0].children[0];
    adapter.navigateTo(view, child);
    await conditionPromise(
      () =>
        publish.calls
          .allArgs()
          .some(([, opts]) =>
            opts?.stateChanges?.some((change) => change.currentCount && change.path.length === 2),
          ),
      "active heading",
      2200,
    );
    subscription.dispose();
    publish.calls.reset();
    editor.setText("No headings");
    await view.renderMarkdown();
    expect(publish).not.toHaveBeenCalled();
  });
});
