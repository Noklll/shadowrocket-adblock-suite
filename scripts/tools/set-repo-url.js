#!/usr/bin/env node
/**
 * @file set-repo-url.js
 * @description Zero-dependency CLI utility to rewrite the raw repository base URL
 *   across all `.sgmodule` files when self-hosting on GitHub, GitLab, or jsDelivr CDN.
 *
 * Usage:
 *   node scripts/tools/set-repo-url.js https://raw.githubusercontent.com/myuser/myrepo/main
 */

"use strict";

const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_PLACEHOLDER = "https://raw.githubusercontent.com/YOUR_USERNAME/shadowrocket-adblock-suite/main";
const targetBase = (process.argv[2] || "").trim().replace(/\/+$/, "");

if (!targetBase || !/^https?:\/\/[^\s]+$/i.test(targetBase)) {
  console.error("Usage: node scripts/tools/set-repo-url.js <https://raw-base-url-without-trailing-slash>");
  console.error("Example: node scripts/tools/set-repo-url.js https://raw.githubusercontent.com/alice/sr-adblock/main");
  process.exit(1);
}

const rootDir = path.resolve(__dirname, "..", "..");
const targetDirs = [
  path.join(rootDir, "conf"),
  path.join(rootDir, "modules"),
  path.join(rootDir, "modules", "apps")
];

let updatedCount = 0;
for (const dir of targetDirs) {
  if (!fs.existsSync(dir)) continue;
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith(".sgmodule") && !entry.endsWith(".conf")) continue;
    const fullPath = path.join(dir, entry);
    const original = fs.readFileSync(fullPath, "utf8");
    const replaced = original.replace(
      /https:\/\/raw\.githubusercontent\.com\/[^/\s]+\/[^/\s]+\/[^/\s]+(?=\/(?:scripts|rules)\/)/g,
      targetBase
    );
    if (replaced !== original) {
      fs.writeFileSync(fullPath, replaced, "utf8");
      updatedCount++;
      console.log(`Updated: ${path.relative(rootDir, fullPath)}`);
    }
  }
}

console.log(`Done. Updated ${updatedCount} module file(s) to base URL: ${targetBase}`);
