import { createRequire as __hf_createRequire } from "node:module";
import { fileURLToPath as __hf_fileURLToPath } from "node:url";
import { dirname as __hf_dirname } from "node:path";
var require = __hf_createRequire(import.meta.url);
var __filename = __hf_fileURLToPath(import.meta.url);
var __dirname = __hf_dirname(__filename);
import {
  decodeHTMLAttribute
} from "./chunk-FLJUAHZW.js";

// ../parsers/dist/htmlAttributeSpans.js
function readAttributeValue(html, at) {
  while (/[\t\n\f\r ]/.test(html.charAt(at))) at++;
  const quote = ['"', "'"].includes(html.charAt(at)) ? html.charAt(at) : "";
  if (quote) at++;
  const valueStart = at;
  if (quote) {
    const closing = html.indexOf(quote, at);
    at = closing === -1 ? html.length : closing;
  } else {
    while (at < html.length && !/[\t\n\f\r >]/.test(html[at])) at++;
  }
  const valueEnd = at;
  const end = quote ? Math.min(valueEnd + 1, html.length) : valueEnd;
  return { value: html.slice(valueStart, valueEnd), valueStart, valueEnd, quote, end };
}
function readAttribute(html, start) {
  let at = start;
  while (at < html.length && !/[\t\n\f\r =/>]/.test(html[at])) at++;
  if (at === start) return null;
  const name = html.slice(start, at).toLowerCase();
  const nameEnd = at;
  while (/[\t\n\f\r ]/.test(html[at] ?? "")) at++;
  if (html[at] !== "=") return { kind: "boolean", name, start, end: nameEnd };
  return { kind: "value", name, start, ...readAttributeValue(html, at + 1) };
}
function readOpeningTag(html, start, name, at) {
  const attributes = [];
  while (at < html.length) {
    while (/[\t\n\f\r /]/.test(html[at] ?? "")) at++;
    if (at >= html.length || html[at] === ">") break;
    const attribute = readAttribute(html, at);
    if (attribute === null) {
      at++;
      continue;
    }
    attributes.push(attribute);
    at = attribute.end;
  }
  const closed = html[at] === ">";
  return {
    name: name.toLowerCase(),
    start,
    bodyEnd: at,
    end: closed ? at + 1 : at,
    closed,
    rawTextEnd: null,
    attributes
  };
}
function scanHtmlOpeningTags(html) {
  const tags = [];
  const opening = /<!--[\s\S]*?(?:--!?>|$)|<([a-z][^\t\n\f\r />]*)/gi;
  let match;
  while ((match = opening.exec(html)) !== null) {
    if (!match[1]) continue;
    const tag = readOpeningTag(html, match.index, match[1], opening.lastIndex);
    tags.push(tag);
    opening.lastIndex = tag.end;
    if ([
      "script",
      "style",
      "textarea",
      "title",
      "xmp",
      "iframe",
      "noembed",
      "noframes",
      "plaintext"
    ].includes(tag.name)) {
      if (tag.name === "plaintext") {
        tag.rawTextEnd = html.length;
        break;
      }
      const closing = new RegExp(`</${tag.name}(?=[\\t\\n\\f\\r />])`, "gi");
      closing.lastIndex = tag.end;
      const end = closing.exec(html);
      tag.rawTextEnd = end?.index ?? html.length;
      opening.lastIndex = tag.rawTextEnd;
    }
  }
  return tags;
}
var HTML_ATTRIBUTE_ENTITIES = {
  "&": ["&amp;"],
  '"': ["&quot;"],
  "'": ["&#39;", "&apos;"],
  "<": ["&lt;"],
  ">": ["&gt;"]
};
function decodeAuthoredAttribute(value) {
  return decodeHTMLAttribute(value);
}

export {
  scanHtmlOpeningTags,
  HTML_ATTRIBUTE_ENTITIES,
  decodeAuthoredAttribute
};
