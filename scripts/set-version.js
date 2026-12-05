// Writes a release version into Info.json (version and ghVersion, which IINA
// compares with the latest GitHub release) and main.js (shown in the sidebar).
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
rewrite("Info.json", /"ghVersion": "[^"]*"/, '"ghVersion": "' + version + '"');
rewrite("main.js", /var PLUGIN_VERSION = "[^"]*";/, 'var PLUGIN_VERSION = "' + version + '";');
