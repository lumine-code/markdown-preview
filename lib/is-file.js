"use strict";

const fs = require("node:fs");

// An inaccessible or invalid link target is not a local preview candidate.
module.exports = function isFile(filename) {
  if (typeof filename !== "string" || !filename) return false;
  try {
    return fs.statSync(filename, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    return false;
  }
};
