const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const fs = require("node:fs");

describe("Markdown preview file links", () => {
  let mocks, openWorkspaceItem;
  let preview;
  let directory;
  let container;
  let delegatedClick;
  let resolveFileLink;

  beforeEach(async (t) => {
    mocks = t.mock;

    t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => true);
    await lumine.packages.activatePackage("markdown-preview");
    const MarkdownPreviewView = require("../../lib/markdown-preview-view");
    resolveFileLink = require("../../lib/file-link");
    directory = globalThis.createTempDirectory("markdown-links-");
    const sourcePath = path.join(directory, "source.md");
    fs.writeFileSync(sourcePath, "# Source");
    preview = new MarkdownPreviewView({ filePath: sourcePath });
    window.attachToDOM(lumine.workspace.getElement());
    await lumine.workspace.open(preview);
    await conditionPromise(() => preview.element.parentElement, "Markdown preview is mounted");
    container = preview.element.parentElement;
    // Observe delegation without letting real links reach the editor shell or navigate.
    delegatedClick = t.mock.fn();
    container.addEventListener("click", (event) => {
      delegatedClick(event);
      event.preventDefault();
      event.stopPropagation();
    });
    await preview.renderMarkdown();
    t.mock.method(preview, "openLinkedFile");
    openWorkspaceItem = lumine.workspace.open.bind(lumine.workspace);
    t.mock.method(lumine.workspace, "open", async () => {});
    t.mock.method(lumine.notifications, "addWarning", () => {});
    lumine.config.set("markdown-preview.allowUnsafeProtocols", false);
  });

  afterEach(async () => {
    preview.destroy();
    await lumine.workspace.discardEditorWindows();
  });

  async function render(markdown) {
    mocks.method(preview, "getMarkdownSource", async () => markdown);
    await preview.renderMarkdown();
  }

  function startClick(selector = "a") {
    const target = preview.element.querySelector(selector);
    assert.notEqual(target, null);
    const event = new target.ownerDocument.defaultView.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(event);
    return { event, operation: preview.openLinkedFile.mock.calls.at(-1)?.result };
  }

  async function click(selector) {
    const { event, operation } = startClick(selector);
    await operation?.catch(() => {});
    return event;
  }

  function expectOpen(filePath, uriFragment) {
    const calls = lumine.workspace.open.mock.calls;
    assert.equal(calls.length, 1);
    const [openedPath, options] = calls[0].arguments;
    assert.equal(openedPath, filePath);
    assert.equal(options.uriFragment, uriFragment);
    assert.equal(options?.pane, lumine.workspace.paneForItem(preview));
    assert.equal(Object.prototype.toString.call(options?.signal), "[object AbortSignal]");
    assert.equal(options?.signal?.aborted, false);
  }

  function holdStat(filePath) {
    const started = Promise.withResolvers();
    const gate = Promise.withResolvers();
    const nativeFs = require("node:fs").promises;
    const stat = nativeFs.stat.bind(nativeFs);
    mocks.method(nativeFs, "stat", (candidate, ...args) => {
      if (candidate !== filePath) return stat(candidate, ...args);
      started.resolve();
      return gate.promise;
    });
    return { started: started.promise, release: () => gate.resolve({ isFile: () => true }) };
  }

  for (const useOriginalParser of [true, false]) {
    describe(useOriginalParser ? "with the original parser" : "with the built-in parser", () => {
      beforeEach(() => {
        lumine.config.set("markdown-preview.useOriginalParser", useOriginalParser);
      });

      it("opens an inline link from a nested label relative to its source document", async (t) => {
        const targetPath = path.join(directory, "target.md");
        fs.writeFileSync(targetPath, "# Target");
        // The active source editor is deliberately unrelated to the preview's file.
        const editor = lumine.workspace.buildTextEditor();
        const activeEditor = t.mock.method(lumine.workspace, "getActiveTextEditor", () => editor);
        try {
          await render("[**Target**](target.md)");
          const event = await click("a strong");

          expectOpen(targetPath);
          assert.equal(activeEditor.mock.callCount(), 0);
          assert.equal(event.defaultPrevented, true);
          assert.equal(delegatedClick.mock.callCount(), 0);
        } finally {
          editor.destroy();
        }
      });

      it("decodes a reference destination and removes URL suffixes from the filename", async () => {
        const targetPath = path.join(directory, "space # %.md");
        fs.writeFileSync(targetPath, "# Target");
        await render("[Target][file]\n\n[file]: space%20%23%20%25.md?raw=true#heading");

        await click();

        expectOpen(targetPath, "#heading");
      });

      it("passes the page from a linked heading to the PDF opener", async () => {
        const targetPath = path.join(directory, "Sources", "guide.pdf");
        fs.mkdirSync(path.dirname(targetPath));
        fs.writeFileSync(targetPath, "");
        await render("### [Section](Sources/guide.pdf#page=9)");

        await click('h3 a[href="Sources/guide.pdf#page=9"]');

        expectOpen(targetPath, "#page=9");
        assert.equal(lumine.workspace.open.mock.calls[0].arguments[1].pending, true);
      });

      it("opens an absolute filesystem path retained by the renderer", async () => {
        const targetPath = path.join(directory, "absolute.md");
        fs.writeFileSync(targetPath, "# Target");
        lumine.config.set("markdown-preview.allowUnsafeProtocols", true);
        await render(`[Target](${targetPath.replace(/\\/g, "/")})`);

        await click();

        expectOpen(targetPath);
      });

      it("opens a Markdown file URL when unsafe protocols are enabled", async () => {
        const targetPath = path.join(directory, "file space.md");
        fs.writeFileSync(targetPath, "# Target");
        lumine.config.set("markdown-preview.allowUnsafeProtocols", true);
        await render(`[Target](${pathToFileURL(targetPath).href}?raw=true#heading)`);

        await click();

        expectOpen(targetPath, "#heading");
      });

      it("keeps file URLs removed when unsafe protocols are disabled", async () => {
        const targetPath = path.join(directory, "target.md");
        fs.writeFileSync(targetPath, "# Target");
        await render(`<a href="${pathToFileURL(targetPath).href}">Target</a>`);

        assert.equal(preview.element.querySelector("a").hasAttribute("href"), false);
        await click();

        assert.equal(lumine.workspace.open.mock.callCount(), 0);
      });
    });
  }

  it("warns for a missing file without asking the workspace to create it", async () => {
    await render("[Missing](missing.md)");

    await click();

    assert.equal(lumine.workspace.open.mock.callCount(), 0);
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 1);
    const [message, options] = lumine.notifications.addWarning.mock.calls.at(-1).arguments;
    assert.equal(message, "Unable to open Markdown link");
    assert.match(options.detail, /ENOENT/);
    assert.equal(options.persistent, true);
  });

  for (const detached of [false, true]) {
    it(`opens a late link in the ${detached ? "detached" : "original"} preview pane without taking focus`, async (t) => {
      const workspace = lumine.workspace;
      const targetPath = path.join(directory, "target.md");
      fs.writeFileSync(targetPath, "# Target");
      await render("[Target](target.md)");
      const pane = workspace.paneForItem(preview);
      const mainWindow = workspace.getMainWindow();
      const previewWindow = detached ? await workspace.detachPane(pane) : mainWindow;
      const nextPane = detached
        ? mainWindow.getEditorContainer().getActivePane()
        : pane.splitDown({ activate: false });
      const focusedWindow = t.mock.method(workspace, "getFocusedWindow", () => previewWindow);
      pane.activate();
      pane.setPendingItem(preview);
      const probe = holdStat(targetPath);
      workspace.open.mock.mockImplementation(openWorkspaceItem);

      const { operation } = startClick();
      try {
        await probe.started;
        if (detached && process.env.CI) {
          // A real click in the main window first transfers native focus.
          await mainWindow.focus();
          const resourcePath = lumine.application.getResourcePath();
          await require(path.join(resourcePath, "src/app/testing/focus-test-window"))();
        }
        focusedWindow.mock.mockImplementation(() => mainWindow);
        nextPane.activate();
        assert.equal(workspace.getActivePane(), nextPane);
      } finally {
        probe.release();
        await operation;
      }

      expectOpen(targetPath);
      const options = workspace.open.mock.calls.at(-1).arguments[1];
      assert.equal(options.activateItem, false);
      assert.equal(options.activatePane, false);
      assert.equal(options.preservePending, true);
      assert.equal(pane.getContainer().getWindow(), previewWindow);
      assert.equal(pane.itemForURI(targetPath)?.getText(), "# Target");
      assert.equal(pane.getActiveItem(), preview);
      assert.equal(pane.getPendingItem(), preview);
      assert.equal(workspace.getActivePane(), nextPane);
    });
  }

  it("keeps the newest click when an older file probe finishes afterwards", async () => {
    const firstPath = path.join(directory, "first.md");
    const secondPath = path.join(directory, "second.md");
    fs.writeFileSync(secondPath, "# Second");
    await render("[First](first.md) [Second](second.md)");
    const probe = holdStat(firstPath);

    const { operation } = startClick("a:first-of-type");
    try {
      await probe.started;
      await click("a:last-of-type");
    } finally {
      probe.release();
      await operation;
    }

    expectOpen(secondPath);
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 0);
  });

  it("cancels a foreground link while its workspace opener is pending if the pane loses focus", async () => {
    const workspace = lumine.workspace;
    const targetPath = path.join(directory, "target.link-test");
    fs.writeFileSync(targetPath, "# Target");
    await render("[Target](target.link-test)");
    const pane = workspace.paneForItem(preview);
    const nextPane = pane.splitDown({ activate: false });
    pane.activate();
    pane.setPendingItem(preview);
    const started = Promise.withResolvers();
    const gate = Promise.withResolvers();
    let item;
    const opener = workspace.addPathOpener({
      id: "markdown-link-test",
      label: "Held link test opener",
      canOpen: (candidate) => candidate === targetPath,
      open: async () => {
        started.resolve();
        await gate.promise;
        item = workspace.buildTextEditor();
        return item;
      },
    });
    workspace.open.mock.mockImplementation(openWorkspaceItem);

    const { operation } = startClick();
    try {
      await Promise.race([
        started.promise,
        operation.then(() => {
          throw new Error("Link open did not reach the held workspace opener");
        }),
      ]);
      nextPane.activate();
    } finally {
      gate.resolve();
      await operation;
      opener.dispose();
    }

    assert.equal(workspace.open.mock.callCount(), 1);
    await conditionPromise(() => item?.isDestroyed(), "discarded unpresented link item");
    assert.equal(pane.getActiveItem(), preview);
    assert.equal(pane.getPendingItem(), preview);
    assert.equal(workspace.getActivePane(), nextPane);
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 0);
  });

  it("aborts an unfinished workspace open when a newer link is clicked", async () => {
    const workspace = lumine.workspace;
    const firstPath = path.join(directory, "first.md");
    const secondPath = path.join(directory, "second.md");
    for (const filePath of [firstPath, secondPath]) fs.writeFileSync(filePath, "# Target");
    await render("[First](first.md) [Second](second.md)");
    const firstOpen = Promise.withResolvers();
    workspace.open.mock.mockImplementation((filePath) =>
      filePath === firstPath ? firstOpen.promise : Promise.resolve(),
    );

    const { operation } = startClick("a:first-of-type");
    try {
      await conditionPromise(
        () => workspace.open.mock.callCount() > 0,
        "first link passed to workspace",
      );
      const { signal } = workspace.open.mock.calls.at(-1).arguments[1];
      assert.equal(signal.aborted, false);
      await click("a:last-of-type");
      assert.equal(signal.aborted, true);
      assert.deepEqual(
        globalThis.callArgs(workspace.open).map(([filePath]) => filePath),
        [firstPath, secondPath],
      );
    } finally {
      firstOpen.resolve();
      await operation;
    }

    assert.equal(lumine.notifications.addWarning.mock.callCount(), 0);
  });

  it("keeps a late missing-file error quiet after the preview closes", async () => {
    await render("[Missing](missing.md)");
    const { operation } = startClick();
    assert.equal(operation instanceof Promise, true);

    preview.destroy();
    await operation;

    assert.equal(lumine.workspace.open.mock.callCount(), 0);
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 0);
  });

  it("aborts an unfinished workspace open when the preview leaves its pane", async () => {
    const workspace = lumine.workspace;
    const targetPath = path.join(directory, "target.md");
    fs.writeFileSync(targetPath, "# Target");
    await render("[Target](target.md)");
    const pane = workspace.paneForItem(preview);
    const opening = Promise.withResolvers();
    workspace.open.mock.mockImplementation(() => opening.promise);
    const { operation } = startClick();
    try {
      await conditionPromise(
        () => workspace.open.mock.callCount() > 0,
        "Markdown link passed to workspace",
      );
      const { signal } = workspace.open.mock.calls.at(-1).arguments[1];
      assert.equal(signal.aborted, false);
      pane.moveItemToPane(preview, pane.splitRight());
      assert.equal(signal.aborted, true);
    } finally {
      opening.resolve();
      await operation;
    }

    assert.equal(lumine.notifications.addWarning.mock.callCount(), 0);
  });

  it("uses one pending tab for local links and keeps pinned files", async () => {
    const workspace = lumine.workspace;
    lumine.config.set("core.allowPendingPaneItems", true);
    const pane = workspace.paneForItem(preview);
    const names = ["notes.md", "LICENSE", "data.txt"];
    for (const name of names) fs.writeFileSync(path.join(directory, name), name);
    await render(names.map((name) => `[${name}](${name})`).join(" "));
    workspace.open.mock.mockImplementation(openWorkspaceItem);

    async function follow(name) {
      pane.activateItem(preview);
      await click(`a[href="${name}"]`);
      const item = pane.getActiveItem();
      assert.equal(item.getPath(), path.join(directory, name));
      return item;
    }

    const first = await follow("notes.md");
    assert.equal(pane.getPendingItem(), first);
    const pinned = await follow("LICENSE");
    assert.equal(pane.getPendingItem(), pinned);
    await conditionPromise(() => !pane.itemForURI(path.join(directory, "notes.md")));
    pane.clearPendingItem();
    const next = await follow("data.txt");
    assert.equal(pane.getPendingItem(), next);
    assert.equal(await follow("LICENSE"), pinned);
    assert.equal(pane.getPendingItem(), next);
    assert.equal(pane.getItems().length, 3);
  });

  it("completes an open that replaces its own pending preview", async () => {
    const targetPath = path.join(directory, "target.md");
    fs.writeFileSync(targetPath, "# Target");
    await render("[Target](target.md)");
    const pane = lumine.workspace.paneForItem(preview);
    pane.setPendingItem(preview);
    lumine.workspace.open.mock.mockImplementation(openWorkspaceItem);
    try {
      await click();
      const target = pane.itemForURI(targetPath);
      assert.equal(target?.getText(), "# Target");
      assert.equal(pane.getActiveItem(), target);
      assert.equal(pane.getPendingItem(), target);
      await conditionPromise(() => preview.destroyed, "pending preview replaced");
    } finally {
      const target = pane.itemForURI(targetPath);
      if (target) await pane.destroyItem(target, true);
    }

    assert.equal(lumine.notifications.addWarning.mock.callCount(), 0);
  });

  it("keeps a fragment open alive when its viewer replaces a pending preview", async (t) => {
    const workspace = lumine.workspace;
    lumine.config.set("core.allowPendingPaneItems", true);
    const filePath = path.join(directory, "guide.pdf");
    fs.writeFileSync(filePath, "");
    await render("[Section](guide.pdf#page=9&zoom=125)");
    const pane = workspace.paneForItem(preview);
    pane.setPendingItem(preview);
    const opener = workspace.addPathOpener({
      id: "markdown-fragment-test",
      label: "Fragment viewer",
      canOpen: (candidate) => candidate === filePath,
      open: (candidate, options) => ({
        element: document.createElement("div"),
        getPath: () => candidate,
        getURI: () => candidate + options.uriFragment,
        getTitle: () => "Guide",
      }),
    });
    t.after(() => opener.dispose());
    workspace.open.mock.mockImplementation(openWorkspaceItem);

    await click();

    await conditionPromise(() => preview.destroyed, "pending preview replaced");
    assert.equal(pane.getActiveItem().getURI(), filePath + "#page=9&zoom=125");
    assert.equal(pane.getPendingItem(), pane.getActiveItem());
    assert.equal(workspace.open.mock.calls.at(-1).arguments[1].signal.aborted, false);
  });

  it("does not open directories as linked files", async () => {
    await render("[Directory](.)");

    await click();

    assert.equal(lumine.workspace.open.mock.callCount(), 0);
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 1);
    const [message, options] = lumine.notifications.addWarning.mock.calls.at(-1).arguments;
    assert.equal(message, "Unable to open Markdown link");
    assert.match(options.detail, /not a file/);
  });

  it("reports an asynchronous workspace failure", async () => {
    fs.writeFileSync(path.join(directory, "target.md"), "# Target");
    lumine.workspace.open.mock.mockImplementation(async () => {
      throw new Error("Opening failed");
    });
    await render("[Target](target.md)");

    await click();

    assert.equal(lumine.notifications.addWarning.mock.callCount(), 1);
    const [message, options] = lumine.notifications.addWarning.mock.calls.at(-1).arguments;
    assert.equal(message, "Unable to open Markdown link");
    assert.equal(options.detail, "Opening failed");
    assert.equal(options.persistent, true);
  });

  it("declines relative links in a preview without a source path", async (t) => {
    fs.writeFileSync(path.join(directory, "target.md"), "# Target");
    t.mock.method(preview, "getPath", () => undefined);
    await render("[Target](target.md)");

    await click();

    assert.equal(lumine.workspace.open.mock.callCount(), 0);
    assert.ok(delegatedClick.mock.callCount() > 0);
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 0);
  });

  it("declines malformed encodings and NUL characters before attempting to open a file", () => {
    for (const destination of [
      "target%ZZ.md",
      "target%00.md",
      "target\0.md",
      "file:///tmp/target%ZZ.md",
      "file:///tmp/target%00.md",
    ]) {
      assert.equal(resolveFileLink(destination, preview.getPath()), null);
    }
  });

  it("accepts a file URL regardless of protocol casing", () => {
    const targetPath = path.join(directory, "target.md");
    assert.deepEqual(resolveFileLink(pathToFileURL(targetPath).href.replace(/^file/, "FILE")), {
      filePath: targetPath,
    });
  });

  if (process.platform !== "win32") {
    it("declines Windows paths on a different operating system", () => {
      for (const destination of ["C:/Docs/target.md", "\\\\server\\share\\target.md"]) {
        assert.equal(resolveFileLink(destination, preview.getPath()), null);
      }
    });
  }

  it("leaves external, application and unsupported protocol links to their existing handlers", async () => {
    lumine.config.set("markdown-preview.allowUnsafeProtocols", true);
    const links = [
      "http://example.com/",
      "https://example.com/",
      "mailto:example@example.com",
      "lumine://settings",
      "ftp://example.com/file",
      "//example.com/file",
    ];
    await render(
      links.map((href, index) => `<a id="link-${index}" href="${href}">Link</a>`).join(" "),
    );

    for (let index = 0; index < links.length; index++) await click(`#link-${index}`);

    assert.equal(preview.openLinkedFile.mock.callCount(), 0);
    assert.equal(lumine.workspace.open.mock.callCount(), 0);
    assert.equal(delegatedClick.mock.callCount(), links.length);
  });
});
