// Writes a release version into Info.json and main.js (shown in the sidebar).
// IINA only offers an update when ghVersion in Info.json on main is a whole
// number higher than the installed one, so it is derived from the version:
// 0.3.1 becomes 301, 1.2.0 becomes 10200.
const fs = require("fs");
const path = require("path");

const version = process.argv[2] || "";
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error("usage: node scripts/set-version.js X.Y.Z");
  process.exit(1);
}

const root = path.resolve(__dirname, "..");

function rewrite(file, pattern, replacement) {
  const target = path.join(root, file);
  const source = fs.readFileSync(target, "utf8");
  if (!pattern.test(source)) {
    throw new Error("No version found in " + file + " for " + pattern);
  }
  fs.writeFileSync(target, source.replace(pattern, replacement));
}

rewrite("Info.json", /"version": "[^"]*"/, '"version": "' + version + '"');
const [major, minor, patch] = version.split(".").map(Number);
if (minor > 99 || patch > 99) {
  throw new Error("ghVersion needs minor and patch below 100, got " + version);
}
const ghVersion = major * 10000 + minor * 100 + patch;

rewrite("Info.json", /"ghVersion": ("[^"]*"|\d+)/, '"ghVersion": ' + ghVersion);
rewrite("main.js", /var PLUGIN_VERSION = "[^"]*";/, 'var PLUGIN_VERSION = "' + version + '";');
