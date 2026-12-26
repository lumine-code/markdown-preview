const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Markdown preview footnotes", () => {
  let mocks;
  for (const useOriginalParser of [true, false]) {
    describe(useOriginalParser ? "with marked" : "with markdown-it", () => {
      let renderer;
      let editor;
      let preview;

      beforeEach(async (t) => {
        mocks = t.mock;

        await lumine.packages.activatePackage("markdown-preview");
        renderer = require("../../lib/renderer");
        lumine.config.set("markdown-preview.useOriginalParser", useOriginalParser);
      });

      afterEach(() => {
        preview?.destroy();
        editor?.destroy();
        preview = editor = null;
      });

      function getFootnoteLinks(root) {
        return [...root.querySelectorAll("a[data-footnote-ref], a[data-footnote-backref]")];
      }

      function expectLocalTargets(root) {
        for (const link of getFootnoteLinks(root)) {
          const href = link.getAttribute("href");
          assert.match(href, /^#/);
          const id = href.slice(1);
          assert.equal(root.querySelectorAll(`#${CSS.escape(id)}`).length, 1);
        }
      }

      async function openPreview(source) {
        window.attachToDOM(lumine.views.getView(lumine.workspace));
        mocks.method(lumine.packages, "hasActivatedInitialPackages", () => true);
        await lumine.packages.activatePackage("language-gfm");
        editor = await lumine.workspace.open("footnotes.md");
        editor.setText(source);
        lumine.commands.dispatch(editor.getElement(), "markdown-preview:toggle");
        await conditionPromise(() => {
          preview = lumine.workspace
            .getPaneItems()
            .find((item) => item.element?.matches(".markdown-preview"));
          return preview?.loaded;
        }, "the live preview to finish rendering");
      }

      it("follows notes and returns to each reference in the live preview and preserves the links in standalone HTML", async (t) => {
        await openPreview(
          [
            "## Footnote-1",
            "",
            "See note[^1]. Again[^1]. Also see [^1-2] and [^ref-1].",
            "",
            "[^1]: Actual **note**.",
            "",
            "    Another paragraph.",
            "",
            "[^1-2]: A second note.",
            "",
            "[^ref-1]: A third note.",
          ].join("\n"),
        );

        const { element } = preview;
        const references = [...element.querySelectorAll("a[data-footnote-ref]")];
        const notes = [...element.querySelectorAll(".footnotes li")];
        assert.deepEqual(
          references.map((link) => link.textContent),
          ["1", "1", "2", "3"],
        );
        assert.equal(notes.length, 3);
        assert.equal(notes[0].querySelector("strong").textContent, "note");
        assert.ok(notes[0].querySelector("p + p").textContent.includes("Another paragraph."));

        const backrefs = [...notes[0].querySelectorAll("a[data-footnote-backref]")];
        assert.deepEqual(
          backrefs.map((link) => link.getAttribute("href")),
          [`#${references[0].id}`, `#${references[1].id}`],
        );
        t.mock.method(notes[0], "scrollIntoView", () => {});
        for (const [index, backref] of backrefs.entries()) {
          const reference = references[index];
          t.mock.method(reference, "scrollIntoView", () => {});
          reference.click();
          backref.click();
          assert.equal(reference.scrollIntoView.mock.callCount(), 1);
        }
        assert.equal(notes[0].scrollIntoView.mock.callCount(), 2);
        expectLocalTargets(element);

        const getTargets = (root) =>
          getFootnoteLinks(root).map((link) => link.getAttribute("href"));
        const targets = getTargets(element);
        await preview.renderMarkdown();
        assert.deepEqual(getTargets(element), targets);

        const exported = new DOMParser().parseFromString(
          await preview.buildStandaloneDocument(),
          "text/html",
        );
        assert.equal(exported.querySelector(".footnotes li strong").textContent, "note");
        assert.deepEqual(getTargets(exported), targets);
        expectLocalTargets(exported);
      });

      it("renders a definition immediately after its paragraph across a parser switch", async () => {
        await openPreview("A\r\nsee note[^1].\r\n[^1]: Actual note.\r\n\r\n`[^1]: literal`.");

        function expectNote() {
          const root = preview.element;
          assert.ok(root.querySelector(".footnotes li")?.textContent.includes("Actual note."));
          assert.equal(root.querySelector("code")?.textContent, "[^1]: literal");
          assert.equal(getFootnoteLinks(root).length, 2);
          expectLocalTargets(root);
        }

        expectNote();
        lumine.config.set("markdown-preview.useOriginalParser", !useOriginalParser);
        await preview.renderMarkdown();
        expectNote();
      });

      it("sanitizes authored markup in the footnote body while retaining its links", async () => {
        const source = [
          'See note[^ré%"].',
          "",
          '[^ré%"]: <span onclick="example()">Safe text</span> <img src="image.png" onerror="example()"> [Unsafe](javascript:example())',
        ].join("\n");
        const template = document.createElement("template");
        template.innerHTML = await renderer.toHTML(source);

        const note = template.content.querySelector(".footnotes li");
        assert.equal(note.querySelector("span").textContent, "Safe text");
        assert.equal(note.querySelector("[onclick], [onerror], a[href^='javascript:']"), null);
        assert.equal(getFootnoteLinks(template.content).length, 2);
        expectLocalTargets(template.content);
      });

      it("keeps reachable nested notes and drops notes and backlinks from unused definitions", async () => {
        const source = [
          "See the outer note[^outer].",
          "",
          "[^unused]: Leads only to an orphan[^orphan] and also points to the inner note[^inner].",
          "",
          "[^outer]: Points to the inner note[^inner].",
          "",
          "[^orphan]: This note is unreachable and points back to the unused note[^unused].",
          "",
          "[^inner]: This note is reachable.",
        ].join("\n");
        await openPreview(source);
        const exported = new DOMParser().parseFromString(
          await preview.buildStandaloneDocument(),
          "text/html",
        );

        for (const root of [preview.element, exported.body]) {
          const notes = [...root.querySelectorAll(".footnotes li")];
          assert.equal(notes.length, 2);
          assert.ok(!root.textContent.includes("This note is unreachable"));
          const nested = root.querySelector(".footnotes a[data-footnote-ref]");
          assert.equal(nested?.textContent, "2");
          const inner = notes.find((note) => `#${note.id}` === nested?.getAttribute("href"));
          assert.ok(inner?.textContent.includes("This note is reachable."));
          const innerBacklinks = [...(inner?.querySelectorAll("a[data-footnote-backref]") ?? [])];
          assert.deepEqual(
            innerBacklinks.map((link) => link.getAttribute("href")),
            [`#${nested?.id}`],
          );
          assert.equal(innerBacklinks[0]?.querySelector("sup"), null);
          expectLocalTargets(root);
        }
      });

      it("leaves missing, escaped and code references as text", async () => {
        const source = [
          "Missing[^missing], escaped\\[^1] and `[^1]`.",
          "",
          "[^1]: Unreferenced note.",
        ].join("\n");
        const template = document.createElement("template");
        template.innerHTML = await renderer.toHTML(source);

        assert.equal(template.content.querySelector(".footnotes"), null);
        assert.equal(
          template.content.textContent.trim(),
          "Missing[^missing], escaped[^1] and [^1].",
        );
      });

      it("omits the endnotes section when every note is unreachable", async () => {
        const source = "Ordinary text.\n\n[^unused]: Leads to [^orphan].\n\n[^orphan]: Hidden.";
        const exported = new DOMParser().parseFromString(
          await renderer.toHTML(source),
          "text/html",
        );
        assert.equal(exported.querySelector(".footnotes"), null);
        assert.equal(exported.body.textContent.trim(), "Ordinary text.");
      });
    });
  }
});
