import { createRequire as __hf_createRequire } from "node:module";
import { fileURLToPath as __hf_fileURLToPath } from "node:url";
import { dirname as __hf_dirname } from "node:path";
var require = __hf_createRequire(import.meta.url);
var __filename = __hf_fileURLToPath(import.meta.url);
var __dirname = __hf_dirname(__filename);

// src/utils/textFile.ts
import { existsSync } from "fs";
import { extname, resolve } from "path";
var WINDOWS_SHARE_OR_DEVICE_PREFIX = /^[\\/]{2}/;
function isTextFile(input) {
  if (WINDOWS_SHARE_OR_DEVICE_PREFIX.test(input) || extname(input).toLowerCase() !== ".txt")
    return false;
  return existsSync(resolve(input));
}
function isShareTextFilePath(input) {
  return WINDOWS_SHARE_OR_DEVICE_PREFIX.test(input) && extname(input).toLowerCase() === ".txt";
}

export {
  isTextFile,
  isShareTextFilePath
};
