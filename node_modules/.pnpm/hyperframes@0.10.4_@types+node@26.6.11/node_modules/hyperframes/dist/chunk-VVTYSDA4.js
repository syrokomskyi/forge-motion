import { createRequire as __hf_createRequire } from "node:module";
import { fileURLToPath as __hf_fileURLToPath } from "node:url";
import { dirname as __hf_dirname } from "node:path";
var require = __hf_createRequire(import.meta.url);
var __filename = __hf_fileURLToPath(import.meta.url);
var __dirname = __hf_dirname(__filename);

// ../parsers/dist/literalMediaInput.js
var PATTERN_IMAGE2_EXPANDS = /%\d*[d%*?[\]{}]/;
var WILDCARD_MAKES_ANY_PERCENT_A_PATTERN = /[*?[{]/;
var FORWARDED = /^https?:/i;
function refusePattern(path, use) {
  const pattern = PATTERN_IMAGE2_EXPANDS.test(path) || path.includes("%") && WILDCARD_MAKES_ANY_PERCENT_A_PATTERN.test(path);
  if (FORWARDED.test(path) || !pattern) return;
  throw new Error(
    `[FFmpeg] refused media path "${path.split(/[\\/]/).pop()}": a "%" followed by "d", another "%" or a wildcard, with or without digits between, or a "%" and a wildcard (*, ?, [ or {) anywhere in the path, would make ffmpeg ${use} it as a pattern of other files. Rename the file or folder.`
  );
}
function assertLiteralMediaInput(input) {
  refusePattern(input, "read");
}
function assertLiteralMediaOutput(output) {
  refusePattern(output, "write");
}

export {
  assertLiteralMediaInput,
  assertLiteralMediaOutput
};
