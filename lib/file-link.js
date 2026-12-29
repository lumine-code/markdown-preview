const path = require("node:path");
const { fileURLToPath } = require("node:url");

module.exports = function resolveFileLink(href, documentPath) {
  if (!href || href.startsWith("#") || href.startsWith("?") || href.startsWith("//")) {
    return null;
  }

  try {
    if (/^file:/i.test(href)) {
      const url = new URL(href);
      const filePath = fileURLToPath(url);
      if (filePath.includes("\0")) return null;
      return url.hash ? { filePath, uriFragment: url.hash } : { filePath };
    }

    const windowsPath = /^[a-z]:[\\/]/i.test(href) || href.startsWith("\\\\");
    if (windowsPath && process.platform !== "win32") return null;
    if (!windowsPath && /^[a-z][a-z\d+.-]*:/i.test(href)) return null;

    // Split suffixes before decoding so escaped # and ? remain part of a filename.
    const pathname = decodeURIComponent(href.split(/[?#]/, 1)[0]);
    if (!pathname || pathname.includes("\0")) return null;
    const uriFragment = href.match(/#.+$/)?.[0];
    let filePath;
    if (path.isAbsolute(pathname)) filePath = path.normalize(pathname);
    else if (documentPath) filePath = path.resolve(path.dirname(documentPath), pathname);
    else return null;
    return uriFragment ? { filePath, uriFragment } : { filePath };
  } catch {
    // Invalid percent encoding and malformed file URLs are not navigable destinations.
    return null;
  }
};
