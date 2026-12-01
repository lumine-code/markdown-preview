const { Buffer } = require("node:buffer");

let schema;

function makeSchema(yaml) {
  const { NOT_RESOLVED, intYaml11Tag, floatYaml11Tag, floatCoreTag, binaryTag, setTag } = yaml;
  // The original renderer combines YAML 1.1 numbers and tags with true/false booleans.
  return yaml.YAML11_SCHEMA.withTags(
    yaml.boolCoreTag,
    yaml.legacyMapTag,
    {
      ...intYaml11Tag,
      resolve(source, context) {
        if (source.endsWith("_") || /^[+-]?0[0-9_]*:/.test(source)) return NOT_RESOLVED;
        return intYaml11Tag.resolve(source, context);
      },
    },
    {
      ...floatYaml11Tag,
      resolve(source, context) {
        if (
          source.endsWith("_") ||
          /^(?:[+-]?_|[+-]\.[0-9_])/.test(source) ||
          (/^[+-]?0[0-9_]/.test(source) && !source.includes(":"))
        ) {
          return NOT_RESOLVED;
        }
        const value = floatYaml11Tag.resolve(source, context);
        if (value !== NOT_RESOLVED || /[eE].*_/.test(source)) return value;
        return floatCoreTag.resolve(source.replaceAll("_", ""), context);
      },
    },
    {
      ...binaryTag,
      resolve(source, context) {
        const value = binaryTag.resolve(source, context);
        return value === NOT_RESOLVED ? value : Buffer.from(value);
      },
    },
    {
      ...setTag,
      carrierIsResult: false,
      finalize(values) {
        return Object.fromEntries([...values].map((value) => [value, null]));
      },
    },
  );
}

function parseFrontMatter(text, yaml) {
  const source = text.replace(/^\uFEFF/, "");
  if (!source.startsWith("---") || source.startsWith("----")) return { content: source, data: {} };

  const header = source.slice(3);
  const openingLine = header.slice(0, header.indexOf("\n"));
  const language = openingLine.trim();
  const remainder = language ? header.slice(openingLine.length) : header;
  const closing = remainder.indexOf("\n---");
  const value = closing === -1 ? remainder : remainder.slice(0, closing);
  const content = closing === -1 ? "" : remainder.slice(closing + 4).replace(/^\r?\n?/, "");
  if (!value.replace(/^\s*#[^\n]+/gm, "").trim()) return { content, data: {} };
  if (language === "json") return { content, data: JSON.parse(value) };

  const format = language.toLowerCase();
  if (format === "js" || format === "javascript") {
    throw new Error("JavaScript front matter is not supported");
  }
  if (format && format !== "yaml" && format !== "yml") {
    throw new Error(`Unsupported front matter format: ${language}`);
  }

  // An initial document-end marker closes an empty YAML document.
  const emptyDocument =
    /^(?:[ \t]*(?:#[^\r\n]*)?\r?\n)*\.\.\.(?:[ \t]+(?:#[^\r\n]*)?)?(?:\r?\n|\r?$)/.exec(value);
  if (emptyDocument) {
    const rest = value.slice(emptyDocument[0].length).replace(/^[ \t]*#[^\r\n]*/gm, "");
    if (rest.trim()) throw new Error("expected a single document in the stream, but found more");
    return { content, data: {} };
  }

  schema ??= makeSchema(yaml);
  return { content, data: yaml.load(value, { schema }) };
}

module.exports = { parseFrontMatter };
