const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Markdown front matter safety", () => {
  let renderer;

  beforeEach(() => {
    renderer = require("../../lib/renderer");
    lumine.config.set("markdown-preview.useOriginalParser", true);
    delete process.lumineAuditFrontMatter;
  });

  afterEach(() => delete process.lumineAuditFrontMatter);

  for (const language of ["js", "javascript"]) {
    it(`does not execute ${language} front matter while rendering a document`, async () => {
      const source = [
        `---${language}`,
        '(process.lumineAuditFrontMatter = true, { title: "Unexpected execution" })',
        "---",
        "# Document",
      ].join("\n");

      await assert.rejects(renderer.toHTML(source), {
        message: "JavaScript front matter is not supported",
      });
      assert.equal(process.lumineAuditFrontMatter, undefined);
    });

    it(`keeps ${language} front matter inert with the built-in renderer`, async () => {
      lumine.config.set("markdown-preview.useOriginalParser", false);
      const source = [
        `---${language}`,
        '(process.lumineAuditFrontMatter = true, { title: "Unexpected execution" })',
        "---",
        "# Document",
      ].join("\n");

      const html = await renderer.toHTML(source);

      assert.ok(html.includes("Document"));
      assert.equal(process.lumineAuditFrontMatter, undefined);
    });
  }

  it("keeps YAML and JSON front matter as data", async () => {
    for (const source of [
      "---\ntitle: Safe metadata\n---\n# Document",
      '---json\n{"title":"Safe metadata"}\n---\n# Document',
    ]) {
      const html = await renderer.toHTML(source);
      assert.ok(html.includes("Safe metadata"));
      assert.ok(html.includes("Document"));
    }
  });

  it("preserves legacy YAML values and the Markdown body after a CRLF header", () => {
    const yaml = require("js-yaml");
    const { parseFrontMatter } = require("../../lib/front-matter");
    const source = [
      "\uFEFF---yml",
      "date: 2026-12-01",
      "defaults: &defaults { visible: yes }",
      "options: { <<: *defaults, count: 012, scientific: 1_2e3 }",
      "tags: !!set { one, two }",
      "bytes: !!binary SGVsbG8=",
      "---",
      "# Document",
      "",
    ].join("\r\n");

    assert.deepEqual(parseFrontMatter(source, yaml), {
      content: "# Document\r\n",
      data: {
        date: new Date("2026-12-01T00:00:00.000Z"),
        defaults: { visible: "yes" },
        options: { visible: "yes", count: 10, scientific: 12000 },
        tags: { one: null, two: null },
        bytes: Buffer.from("Hello"),
      },
    });
  });

  it("renders the body after an explicitly empty YAML document", async () => {
    for (const header of ["...", "# Metadata\r\n... # End\r\n#"]) {
      assert.ok(
        (await renderer.toHTML(`---\r\n${header}\r\n---\r\n# Document`)).includes("Document"),
      );
    }
    await assert.rejects(renderer.toHTML("---\n...\nname: Extra\n---\n# Document"), {
      message: "expected a single document in the stream, but found more",
    });
  });
});
