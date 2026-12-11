const { randomUUID } = require("node:crypto");
const { constants } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { checkHTML } = require("./source-budget");

module.exports = async function writeHTML(filePath, html, signal) {
  signal.throwIfAborted();
  checkHTML(html);

  const entry = await fs.lstat(filePath).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  const destination = entry?.isSymbolicLink() ? await fs.realpath(filePath) : filePath;
  const output = destination === filePath ? entry : await fs.stat(destination);
  if (output) {
    if (!output.isFile()) throw new Error(`The destination is not a file: ${filePath}`);
    await fs.access(destination, constants.W_OK);
  }

  // Keep the previous destination intact until a complete export can replace it.
  const temporary = path.join(path.dirname(destination), `.markdown-export-${randomUUID()}.tmp`);
  signal.throwIfAborted();
  const handle = await fs.open(temporary, "wx", output?.mode);
  try {
    try {
      await handle.writeFile(html, { encoding: "utf8", signal });
      if (output) await handle.chmod(output.mode & 0o777);
    } finally {
      await handle.close();
    }
    signal.throwIfAborted();
    await fs.rename(temporary, destination);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
};
