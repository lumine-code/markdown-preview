const path = require("node:path");
const { pathToFileURL } = require("node:url");
const fs = require("@lumine-code/fs-plus");
const temp = require("@lumine-code/fs-temp").track();

describe("Markdown preview file links", () => {
  let preview;
  let directory;
  let container;
  let delegatedClick;
  let resolveFileLink;

  beforeEach(async () => {
    jasmine.useRealClock();
    spyOn(lumine.packages, "hasActivatedInitialPackages").and.returnValue(true);
    await lumine.packages.activatePackage("markdown-preview");
    const MarkdownPreviewView = require("../lib/markdown-preview-view");
    resolveFileLink = require("../lib/file-link");
    directory = temp.mkdirSync("markdown-links-");
    const sourcePath = path.join(directory, "source.md");
    fs.writeFileSync(sourcePath, "# Source");
    preview = new MarkdownPreviewView({ filePath: sourcePath });
    jasmine.attachToDOM(lumine.workspace.getElement());
    await lumine.workspace.open(preview);
    await conditionPromise(() => preview.element.parentElement, "Markdown preview is mounted");
    container = preview.element.parentElement;
    // Observe delegation without letting real links reach the editor shell or navigate.
    delegatedClick = jasmine.createSpy("delegated click");
    container.addEventListener("click", (event) => {
      delegatedClick(event);
      event.preventDefault();
      event.stopPropagation();
    });
    await preview.renderMarkdown();
    spyOn(preview, "openLinkedFile").and.callThrough();
    spyOn(lumine.workspace, "open").and.resolveTo();
    spyOn(lumine.notifications, "addWarning");
    lumine.config.set("markdown-preview.allowUnsafeProtocols", false);
  });

  afterEach(async () => {
    preview.destroy();
    await lumine.workspace.discardEditorWindows();
  });

  async function render(markdown) {
    spyOn(preview, "getMarkdownSource").and.resolveTo(markdown);
    await preview.renderMarkdown();
  }

  function startClick(selector = "a") {
    const target = preview.element.querySelector(selector);
    expect(target).not.toBeNull();
    const event = new target.ownerDocument.defaultView.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(event);
    return { event, operation: preview.openLinkedFile.calls.mostRecent()?.returnValue };
  }

  async function click(selector) {
    const { event, operation } = startClick(selector);
    await operation?.catch(() => {});
    return event;
  }

  function expectOpen(filePath) {
    const calls = lumine.workspace.open.calls;
    expect(calls.count()).toBe(1);
    const [openedPath, options] = calls.mostRecent()?.args ?? [];
    expect(openedPath).toBe(filePath);
    expect(options?.pane).toBe(lumine.workspace.paneForItem(preview));
    expect(Object.prototype.toString.call(options?.signal)).toBe("[object AbortSignal]");
    expect(options?.signal?.aborted).toBe(false);
  }

  function holdStat(filePath) {
    const started = Promise.withResolvers();
    const gate = Promise.withResolvers();
    const nativeFs = require("node:fs").promises;
    const stat = nativeFs.stat.bind(nativeFs);
    spyOn(nativeFs, "stat").and.callFake((candidate, ...args) => {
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

      it("opens an inline link from a nested label relative to its source document", async () => {
        const targetPath = path.join(directory, "target.md");
        fs.writeFileSync(targetPath, "# Target");
        // The active source editor is deliberately unrelated to the preview's file.
        const editor = lumine.workspace.buildTextEditor();
        const activeEditor = spyOn(lumine.workspace, "getActiveTextEditor").and.returnValue(editor);
        try {
          await render("[**Target**](target.md)");
          const event = await click("a strong");

          expectOpen(targetPath);
          expect(activeEditor).not.toHaveBeenCalled();
          expect(event.defaultPrevented).toBeTrue();
          expect(delegatedClick).not.toHaveBeenCalled();
        } finally {
          editor.destroy();
        }
      });

      it("decodes a reference destination and removes URL suffixes from the filename", async () => {
        const targetPath = path.join(directory, "space # %.md");
        fs.writeFileSync(targetPath, "# Target");
        await render("[Target][file]\n\n[file]: space%20%23%20%25.md?raw=true#heading");

        await click();

        expectOpen(targetPath);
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

        expectOpen(targetPath);
      });

      it("keeps file URLs removed when unsafe protocols are disabled", async () => {
        const targetPath = path.join(directory, "target.md");
        fs.writeFileSync(targetPath, "# Target");
        await render(`<a href="${pathToFileURL(targetPath).href}">Target</a>`);

        expect(preview.element.querySelector("a").hasAttribute("href")).toBeFalse();
        await click();

        expect(lumine.workspace.open).not.toHaveBeenCalled();
      });
    });
  }

  it("warns for a missing file without asking the workspace to create it", async () => {
    await render("[Missing](missing.md)");

    await click();

    expect(lumine.workspace.open).not.toHaveBeenCalled();
    expect(lumine.notifications.addWarning.calls.count()).toBe(1);
    const [message, options] = lumine.notifications.addWarning.calls.mostRecent().args;
    expect(message).toBe("Unable to open Markdown link");
    expect(options.detail).toMatch(/ENOENT/);
    expect(options.dismissable).toBeTrue();
  });

  for (const detached of [false, true]) {
    it(`opens a late link in the ${detached ? "detached" : "original"} preview pane without taking focus`, async () => {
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
      const focusedWindow = spyOn(workspace, "getFocusedWindow").and.returnValue(previewWindow);
      pane.activate();
      pane.setPendingItem(preview);
      const probe = holdStat(targetPath);
      workspace.open.and.callThrough();

      const { operation } = startClick();
      try {
        await probe.started;
        if (detached && process.env.CI) {
          // A real click in the main window first transfers native focus.
          await mainWindow.focus();
          const resourcePath = lumine.application.getResourcePath();
          await require(path.join(resourcePath, "src/focus-test-window"))();
        }
        focusedWindow.and.returnValue(mainWindow);
        nextPane.activate();
        expect(workspace.getActivePane()).toBe(nextPane);
      } finally {
        probe.release();
        await operation;
      }

      expectOpen(targetPath);
      const options = workspace.open.calls.mostRecent().args[1];
      expect(options.activateItem).toBeFalse();
      expect(options.activatePane).toBeFalse();
      expect(options.preservePending).toBeTrue();
      expect(pane.getContainer().getWindow()).toBe(previewWindow);
      expect(pane.itemForURI(targetPath)?.getText()).toBe("# Target");
      expect(pane.getActiveItem()).toBe(preview);
      expect(pane.getPendingItem()).toBe(preview);
      expect(workspace.getActivePane()).toBe(nextPane);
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
    expect(lumine.notifications.addWarning).not.toHaveBeenCalled();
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
    workspace.open.and.callThrough();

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

    expect(workspace.open).toHaveBeenCalledTimes(1);
    await conditionPromise(() => item?.isDestroyed(), "discarded unpresented link item");
    expect(pane.getActiveItem()).toBe(preview);
    expect(pane.getPendingItem()).toBe(preview);
    expect(workspace.getActivePane()).toBe(nextPane);
    expect(lumine.notifications.addWarning).not.toHaveBeenCalled();
  });

  it("aborts an unfinished workspace open when a newer link is clicked", async () => {
    const workspace = lumine.workspace;
    const firstPath = path.join(directory, "first.md");
    const secondPath = path.join(directory, "second.md");
    for (const filePath of [firstPath, secondPath]) fs.writeFileSync(filePath, "# Target");
    await render("[First](first.md) [Second](second.md)");
    const firstOpen = Promise.withResolvers();
    workspace.open.and.callFake((filePath) =>
      filePath === firstPath ? firstOpen.promise : Promise.resolve(),
    );

    const { operation } = startClick("a:first-of-type");
    try {
      await conditionPromise(() => workspace.open.calls.any(), "first link passed to workspace");
      const { signal } = workspace.open.calls.mostRecent().args[1];
      expect(signal.aborted).toBeFalse();
      await click("a:last-of-type");
      expect(signal.aborted).toBeTrue();
      expect(workspace.open.calls.allArgs().map(([filePath]) => filePath)).toEqual([
        firstPath,
        secondPath,
      ]);
    } finally {
      firstOpen.resolve();
      await operation;
    }

    expect(lumine.notifications.addWarning).not.toHaveBeenCalled();
  });

  it("keeps a late missing-file error quiet after the preview closes", async () => {
    await render("[Missing](missing.md)");
    const { operation } = startClick();
    expect(operation).toEqual(jasmine.any(Promise));

    preview.destroy();
    await operation;

    expect(lumine.workspace.open).not.toHaveBeenCalled();
    expect(lumine.notifications.addWarning).not.toHaveBeenCalled();
  });

  it("aborts an unfinished workspace open when the preview leaves its pane", async () => {
    const workspace = lumine.workspace;
    const targetPath = path.join(directory, "target.md");
    fs.writeFileSync(targetPath, "# Target");
    await render("[Target](target.md)");
    const pane = workspace.paneForItem(preview);
    const opening = Promise.withResolvers();
    workspace.open.and.returnValue(opening.promise);
    const { operation } = startClick();
    try {
      await conditionPromise(() => workspace.open.calls.any(), "Markdown link passed to workspace");
      const { signal } = workspace.open.calls.mostRecent().args[1];
      expect(signal.aborted).toBe(false);
      pane.moveItemToPane(preview, pane.splitRight());
      expect(signal.aborted).toBe(true);
    } finally {
      opening.resolve();
      await operation;
    }

    expect(lumine.notifications.addWarning).not.toHaveBeenCalled();
  });

  it("completes an open that replaces its own pending preview", async () => {
    const targetPath = path.join(directory, "target.md");
    fs.writeFileSync(targetPath, "# Target");
    await render("[Target](target.md)");
    const pane = lumine.workspace.paneForItem(preview);
    pane.setPendingItem(preview);
    lumine.workspace.open.and.callThrough();
    try {
      await click();
      const target = pane.itemForURI(targetPath);
      expect(target?.getText()).toBe("# Target");
      expect(pane.getActiveItem()).toBe(target);
      await conditionPromise(() => preview.destroyed, "pending preview replaced");
    } finally {
      const target = pane.itemForURI(targetPath);
      if (target) await pane.destroyItem(target, true);
    }

    expect(lumine.notifications.addWarning).not.toHaveBeenCalled();
  });

  it("does not open directories as linked files", async () => {
    await render("[Directory](.)");

    await click();

    expect(lumine.workspace.open).not.toHaveBeenCalled();
    expect(lumine.notifications.addWarning.calls.count()).toBe(1);
    const [message, options] = lumine.notifications.addWarning.calls.mostRecent().args;
    expect(message).toBe("Unable to open Markdown link");
    expect(options.detail).toMatch(/not a file/);
  });

  it("reports an asynchronous workspace failure", async () => {
    fs.writeFileSync(path.join(directory, "target.md"), "# Target");
    lumine.workspace.open.and.rejectWith(new Error("Opening failed"));
    await render("[Target](target.md)");

    await click();

    expect(lumine.notifications.addWarning.calls.count()).toBe(1);
    const [message, options] = lumine.notifications.addWarning.calls.mostRecent().args;
    expect(message).toBe("Unable to open Markdown link");
    expect(options.detail).toBe("Opening failed");
    expect(options.dismissable).toBeTrue();
  });

  it("declines relative links in a preview without a source path", async () => {
    fs.writeFileSync(path.join(directory, "target.md"), "# Target");
    spyOn(preview, "getPath").and.returnValue(undefined);
    await render("[Target](target.md)");

    await click();

    expect(lumine.workspace.open).not.toHaveBeenCalled();
    expect(delegatedClick).toHaveBeenCalled();
    expect(lumine.notifications.addWarning).not.toHaveBeenCalled();
  });

  it("declines malformed encodings and NUL characters before attempting to open a file", () => {
    for (const destination of [
      "target%ZZ.md",
      "target%00.md",
      "target\0.md",
      "file:///tmp/target%ZZ.md",
      "file:///tmp/target%00.md",
    ]) {
      expect(resolveFileLink(destination, preview.getPath())).toBeNull();
    }
  });

  it("accepts a file URL regardless of protocol casing", () => {
    const targetPath = path.join(directory, "target.md");
    expect(resolveFileLink(pathToFileURL(targetPath).href.replace(/^file/, "FILE"))).toBe(
      targetPath,
    );
  });

  if (process.platform !== "win32") {
    it("declines Windows paths on a different operating system", () => {
      for (const destination of ["C:/Docs/target.md", "\\\\server\\share\\target.md"]) {
        expect(resolveFileLink(destination, preview.getPath())).toBeNull();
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

    expect(preview.openLinkedFile).not.toHaveBeenCalled();
    expect(lumine.workspace.open).not.toHaveBeenCalled();
    expect(delegatedClick).toHaveBeenCalledTimes(links.length);
  });
});
