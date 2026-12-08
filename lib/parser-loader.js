function createParserLoader(
  importLibraries = () =>
    Promise.all([import("marked"), import("github-slugger"), import("js-yaml")]),
) {
  let pending;
  return function loadParser() {
    pending ||= Promise.resolve()
      .then(importLibraries)
      .then(([parser, slugger, yaml]) => ({
        Marked: parser.Marked,
        marked: parser.marked,
        GithubSlugger: slugger.default,
        yaml,
      }))
      .catch((error) => {
        pending = null;
        throw error;
      });
    return pending;
  };
}

module.exports = { createParserLoader, loadParser: createParserLoader() };
