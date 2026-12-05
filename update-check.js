// Knows whether a newer Traktina has been released. It reads the same file
// IINA's own updater reads, Info.json on the repo's main branch, so the notice
// appears exactly when IINA's Check for Updates would find something.
var LATEST_INFO_URL = "https://raw.githubusercontent.com/Kuameh/traktina/main/Info.json";
var RELEASE_URL = "https://github.com/Kuameh/traktina/releases/latest";
var STATE_PATH = "@data/update-check.json";
var CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;

var runtime = {
  file: null,
  request: null,
  currentVersion: "",
  now: function () { return Date.now(); }
};

function configure(options) {
  runtime.file = options.file;
  runtime.request = options.request;
  runtime.currentVersion = String(options.currentVersion || "");
  if (typeof options.now === "function") runtime.now = options.now;
}

// -1 when a is older than b, 0 when equal, 1 when newer. Missing parts are 0.
function compareVersions(a, b) {
  var left = String(a || "").split(".").map(Number);
  var right = String(b || "").split(".").map(Number);
  for (var i = 0; i < Math.max(left.length, right.length); i++) {
    var x = left[i] || 0;
    var y = right[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function loadState() {
  try {
    if (!runtime.file.exists(STATE_PATH)) return {};
    var state = JSON.parse(runtime.file.read(STATE_PATH) || "{}");
    return state && typeof state === "object" ? state : {};
  } catch (_error) {
    // A corrupt file only means we check again.
    return {};
  }
}

function saveState(state) {
  runtime.file.write(STATE_PATH, JSON.stringify(state, null, 2));
}

// Fetches the latest version unless it was checked in the last 12 hours.
// A failed request throws and leaves the saved state as it was.
async function check(options) {
  var state = loadState();
  var force = !!(options && options.force);
  if (!force && state.checkedAt && runtime.now() - state.checkedAt < CHECK_INTERVAL_MS) {
    return state;
  }
  var response = await runtime.request("GET", LATEST_INFO_URL);
  var latest = response && response.statusCode === 200 && response.body ? String(response.body.version || "") : "";
  if (!latest) {
    throw new Error("Update check got no version (status " + (response && response.statusCode) + ")");
  }
  state.checkedAt = runtime.now();
  state.latestVersion = latest;
  saveState(state);
  return state;
}

function getStatus() {
  var state = loadState();
  var latest = state.latestVersion || "";
  var newer = !!latest && compareVersions(latest, runtime.currentVersion) > 0;
  return {
    available: newer && latest !== state.dismissedVersion,
    version: newer ? latest : "",
    url: RELEASE_URL
  };
}

// "Later": hide the notice until a version newer than this one comes out.
function dismiss(version) {
  var state = loadState();
  state.dismissedVersion = String(version || "");
  saveState(state);
}

module.exports = {
  RELEASE_URL: RELEASE_URL,
  configure: configure,
  compareVersions: compareVersions,
  check: check,
  getStatus: getStatus,
  dismiss: dismiss
};
