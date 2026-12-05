// Writes the Trakt app keys into a built trakt_keys.js. They come from the
// TRAKT_CLIENT_ID / TRAKT_CLIENT_SECRET environment variables (the release
// workflow) or the gitignored trakt-keys.local.json, never from the repo.
const fs = require("fs");

const [target, keysFile] = process.argv.slice(2);
let clientId = process.env.TRAKT_CLIENT_ID || "";
let clientSecret = process.env.TRAKT_CLIENT_SECRET || "";

if (!clientId && keysFile && fs.existsSync(keysFile)) {
  const keys = JSON.parse(fs.readFileSync(keysFile, "utf8"));
  clientId = keys.client_id || "";
  clientSecret = keys.client_secret || "";
}

if (!clientId.trim()) {
  console.error("warning: no Trakt keys (trakt-keys.local.json or TRAKT_CLIENT_ID), building without embedded keys");
  process.exit(0);
}

function base64(value) {
  return value.trim() ? Buffer.from(value.trim()).toString("base64") : "";
}

const source = fs.readFileSync(target, "utf8");
const written = source
  .replace('var CLIENT_ID_B64 = "";', 'var CLIENT_ID_B64 = "' + base64(clientId) + '";')
  .replace('var CLIENT_SECRET_B64 = "";', 'var CLIENT_SECRET_B64 = "' + base64(clientSecret) + '";');
if (written === source) {
  throw new Error("trakt_keys.js has no empty key slots to fill");
}
fs.writeFileSync(target, written);
