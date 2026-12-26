const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Markdown parser loading", () => {
  let loader, renderer;

  beforeEach(async () => {
    await lumine.packages.activatePackage("markdown-preview");
    loader = require("../../lib/parser-loader");
    renderer = require("../../lib/renderer");
    lumine.config.set("markdown-preview.useOriginalParser", true);
  });

  it("shares concurrent first imports and exposes the parser libraries", async (t) => {
    const marked = {};
    class Marked {}
    class GithubSlugger {}
    const yaml = { load: () => ({}) };
    const imports = t.mock.fn(async () => [{ Marked, marked }, { default: GithubSlugger }, yaml]);
    const load = loader.createParserLoader(imports);
    const first = load();
    const second = load();

    assert.equal(first, second);
    assert.equal(imports.mock.callCount(), 0);
    await assert.deepEqual(await first, { Marked, marked, GithubSlugger, yaml });
    assert.equal(imports.mock.callCount(), 1);
  });

  it("retries a failed import rather than retaining its rejection", async (t) => {
    const failure = new Error("parser unavailable");
    const imports = t.mock.fn(async () => {
      throw failure;
    });
    const load = loader.createParserLoader(imports);
    await assert.rejects(load(), (error) => require("node:util").isDeepStrictEqual(error, failure));

    imports.mock.mockImplementation(async () => [{}, { default: class {} }, {}]);
    await assert.doesNotReject(load());
    assert.equal(imports.mock.callCount(), 2);
  });

  it("does not begin a cache session when cancelled during the import", async (t) => {
    let release;
    const libraries = loader.loadParser();
    const pendingResponse = new Promise((resolve) => {
      release = resolve;
    });
    t.mock.method(loader, "loadParser", () => pendingResponse);
    const cache = new renderer.EditorCache();
    t.mock.method(cache, "beginRender");
    const controller = new AbortController();
    const pending = renderer.toDOMFragment("# Cancelled", undefined, undefined, cache, {
      signal: controller.signal,
    });
    controller.abort();
    release(await libraries);

    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(cache.beginRender.mock.callCount(), 0);
    cache.destroy();
  });

  it("keeps heading identifiers independent across concurrent first renders", async () => {
    const html = await Promise.all([
      renderer.toHTML("# Shared\n# Shared"),
      renderer.toHTML("# Shared"),
    ]);
    const headings = html.map((content) => {
      const element = document.createElement("div");
      element.innerHTML = content;
      return [...element.querySelectorAll("h1")].map((heading) => heading.id);
    });
    assert.deepEqual(headings, [
      ["user-content-shared", "user-content-shared-1"],
      ["user-content-shared"],
    ]);
  });

  it("uses the built-in parser without loading the package's parser", async (t) => {
    lumine.config.set("markdown-preview.useOriginalParser", false);
    t.mock.method(loader, "loadParser");
    const html = await renderer.toHTML("# Built-in");
    assert.ok(html.includes("Built-in"));
    assert.equal(loader.loadParser.mock.callCount(), 0);
  });
});
