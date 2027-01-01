const { describe, it, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");

for (const original of [true, false]) {
  describe("live prose updates with " + (original ? "Marked" : "Markdown-it"), () => {
    const source = Array.from(
      { length: 220 },
      (_, i) =>
        "## Section " +
        i +
        "\n\nThe **current** number is " +
        i +
        " for `row`.\n\n- item " +
        i +
        "\n- common line\n\n",
    ).join("");
    let editor, view, renderer, counts, render;
    beforeEach(async (t) => {
      globalThis.attachToDOM(lumine.workspace.getElement());
      t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => true);
      await lumine.packages.activatePackage("language-text");
      const main = (await lumine.packages.activatePackage("markdown-preview")).mainModule;
      renderer = require("../../lib/renderer");
      lumine.config.set("markdown-preview.liveUpdate", false);
      lumine.config.set("markdown-preview.useOriginalParser", original);
      editor = await lumine.workspace.open();
      editor.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
      editor.setText(source);
      view = main.createMarkdownPreviewView({ editorId: editor.id });
      await lumine.workspace.open(view, { split: "right", activatePane: false });
      await view.currentRender.promise;
      assert.equal(view.element.querySelectorAll("h2").length, 220);
      counts = [];
      render = renderer.toDOMFragment;
      t.mock.method(renderer, "toDOMFragment", async (...args) => {
        const result = await render(...args);
        counts.push(result[0].childElementCount);
        return result;
      });
    });
    afterEach(() => {
      view.destroy();
      if (!editor.isDestroyed()) editor.destroy();
    });
    async function compare(text) {
      const cache = new renderer.EditorCache();
      try {
        const [fragment, done] = await render(text, view.getPath(), view.getGrammar(), cache);
        view.prepareBlocks(fragment);
        const fresh = view.element.cloneNode(false);
        fresh.append(fragment);
        await done(fresh);
        assert.ok(
          view.element.innerHTML === fresh.innerHTML,
          "the updated preview matches a fresh sanitized document",
        );
      } finally {
        cache.destroy();
      }
    }
    const change = async (text) => {
      editor.setText(text);
      await view.renderMarkdown();
      await compare(text);
    };
    it("renders a single changed block and keeps late text and selection in place", async () => {
      const list = view.element.querySelector("ul:last-of-type");
      const text = list.lastElementChild.firstChild;
      assert.equal(text.nodeType, 3);
      const selection = view.document.defaultView.getSelection();
      selection.setBaseAndExtent(text, 6, text, 2);
      const initial = selection.toString();
      assert.equal(initial, "mmon");
      view.element.scrollTop = 720;
      const top = view.element.scrollTop;
      let current = source;
      const edits = [
        ["## Section 0\n", "## Revised\n"],
        ["number is 125 ", "number was *125* "],
        ["- item 209\n", "- updated 209\n"],
        ["## Section 214\n", "## A heading with digits 9000\n"],
      ];
      for (const [a, b] of edits) {
        current = current.replace(a, b);
        await change(current);
        assert.equal(counts.at(-1), 1, a);
        assert.equal(view.element.scrollTop, top);
        assert.ok(
          list === view.element.querySelector("ul:last-of-type"),
          "the later list survived",
        );
        assert.ok(
          selection.anchorNode === text && selection.focusNode === text,
          "selection endpoints stayed on their nodes",
        );
        assert.equal(selection.anchorOffset, 6);
        assert.equal(selection.focusOffset, 2);
        assert.equal(selection.toString(), initial);
      }
    });
    it("reconciles all affected IDs on a heading collision and handles multiline structure", async () => {
      let current = source.replace("## Section 0\n", "## Section 122\n");
      await change(current);
      assert(counts.at(-1) > 200);
      current = current.replace("## Section 30\n", "## A\n\nOne\n\n## B\n");
      await change(current);
      assert(counts.at(-1) > 200);
      await change(source);
      assert(counts.at(-1) > 200);
    });
    it("uses the full pipeline for authored HTML and links, then recovers ordinary prose", async () => {
      const text = source.replace(
        "## Section 10\n",
        "## Link\n\n[Open](relative.md)\n\n<details><summary>More</summary>Optional</details>\n",
      );
      await change(text);
      assert(counts.at(-1) > 200);
      await change(text.replace("Section 190", "Updated"));
      assert(counts.at(-1) > 200);
      await change(source);
      assert(counts.at(-1) > 200);
      await change(source.replace("Section 127", "Final"));
      assert.equal(counts.at(-1), 1);
    });
    it("does not keep a stale DOM when the accepted document changed outside the renderer", async () => {
      view.element.querySelector("ul:last-of-type li").textContent = "outside edit";
      await change(source.replace("Section 0", "New heading"));
      assert(counts.at(-1) > 200);
      assert.equal(view.element.querySelector("ul:last-of-type li").textContent, "item 219");
    });

    it("falls back when a quote introduces a generated alert paragraph", async () => {
      const current = "> [!NOTE]\n> Body\n\n" + source;
      await change(current);
      assert(view.element.querySelector(".markdown-alert-title"));
      await change(current.replace("number is 180", "number became 180"));
      assert(counts.at(-1) > 200);
    });

    it("keeps Unicode headings, formatting and entities in sync through undo", async () => {
      const polish = source.replace("Section 190\n", "Łączniki stropu Łódź 192\n");
      await change(polish);
      assert.equal(counts.at(-1), 1);
      const checkpoint = editor.createCheckpoint();
      const different = polish.replace("Łódź 192", "Łódź 199");
      await change(different);
      assert.equal(counts.at(-1), 1);
      editor.revertToCheckpoint(checkpoint);
      await view.renderMarkdown();
      await compare(polish);
      assert.equal(counts.at(-1), 1);
      await change(polish.replace("The **current** number", "The **new** &amp; improved number"));
      assert.equal(counts.at(-1), 1);
    });
    it("does not mistake multiline text and lists for a standalone block", async () => {
      const multiline = source.replace("number is 180", "number is\ncontinued 180");
      await change(multiline);
      assert(counts.at(-1) > 200);
      await change(multiline.replace("item 20\n", "item 20\n  - nested\n  - last child\n"));
      assert(counts.at(-1) > 200);
    });
    it("retains neither text nor preparations from an invalidated preview", async () => {
      const previous = view.approvedProse;
      assert.ok(previous?.current(), "reusable blocks prepared");
      const at = view.element.querySelector("p");
      at.setAttribute("class", "custom");
      assert.equal(previous.current(), false);
      assert.equal(previous.html, null);
      await change(source.replace("Section 43\n", "Updated section\n"));
      assert(counts.at(-1) > 200);
      const next = view.approvedProse;
      assert(next?.current());
      view.destroy();
      assert.equal(next.current(), false);
      assert.equal(next.html, null);
    });
    it("restores the full current document if a sibling changes before publication", async () => {
      const handler = renderer.toDOMFragment;
      handler.mock.mockImplementation(async (...args) => {
        const value = await render(...args);
        counts.push(value[0].childElementCount);
        if (counts.length === 1) view.element.querySelector("ul:last-of-type").remove();
        return value;
      });
      await change(source.replace("Section 2\n", "Updated\n"));
      assert.equal(counts[0], 1);
      assert(counts.at(-1) > 200);
    });
    it("drops a prepared edit after a newer document has rendered", async () => {
      const prepared = Promise.withResolvers(),
        release = Promise.withResolvers();
      const handler = renderer.toDOMFragment;
      handler.mock.mockImplementation(async (...args) => {
        const result = await render(...args);
        counts.push(result[0].childElementCount);
        if (counts.length === 1) {
          prepared.resolve();
          await release.promise;
        }
        return result;
      });
      editor.setText(source.replace("Section 1\n", "First change\n"));
      const prior = view.renderMarkdown();
      try {
        await prepared.promise;
        const latest = source.replace("Section 44\n", "Later revision\n");
        await change(latest);
        release.resolve();
        await prior;
        await compare(latest);
        assert.deepEqual(counts, [1, 1]);
      } finally {
        release.resolve();
      }
    });
  });
}
