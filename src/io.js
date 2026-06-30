import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** Create a directory (and parents) if it doesn't exist. */
export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
}

/** Write a text document, creating parent directories as needed. */
export function writeDoc(filePath, content) {
  ensureDir(dirname(filePath));
  writeFileSync(filePath, content, "utf8");
}
