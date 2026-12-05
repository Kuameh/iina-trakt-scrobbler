var PENDING_SCROBBLES_PATH = "@data/pending-scrobbles.json";
var SYNCED_SCROBBLES_PATH = "@data/synced-scrobbles.json";
var MAX_PENDING_SCROBBLES = 100;
var MAX_SYNCED_SCROBBLES = 50;

var runtime = {
  file: null,
  log: null,
  trakt: null,
  mediaKey: null,
  onReplaySuccess: null
};

var pendingFlushActive = false;
var activeSyncId = null;

function configure(options) {
  runtime.file = options.file;
  runtime.log = typeof options.log === "function" ? options.log : function() {};
  runtime.trakt = options.trakt;
  runtime.mediaKey = options.mediaKey;
  runtime.onReplaySuccess = typeof options.onReplaySuccess === "function"
    ? options.onReplaySuccess
    : function() {};
}

function log(message) {
  runtime.log(message);
}

function loadPendingScrobbles() {
  try {
    var raw = runtime.file.exists(PENDING_SCROBBLES_PATH)
      ? (runtime.file.read(PENDING_SCROBBLES_PATH) || "[]")
      : "[]";
    var items = JSON.parse(raw);
    return Array.isArray(items) ? items : [];
  } catch (_error) {
    return [];
  }
}

function savePendingScrobbles(items) {
  try {
    runtime.file.write(PENDING_SCROBBLES_PATH, JSON.stringify(items, null, 2));
  } catch (_error) {}
}

function loadSyncedScrobbles() {
  try {
    var raw = runtime.file.exists(SYNCED_SCROBBLES_PATH)
      ? (runtime.file.read(SYNCED_SCROBBLES_PATH) || "[]")
      : "[]";
    var items = JSON.parse(raw);
    return Array.isArray(items) ? items : [];
  } catch (_error) {
    return [];
  }
}

function saveSyncedScrobbles(items) {
  try {
    runtime.file.write(SYNCED_SCROBBLES_PATH, JSON.stringify(items, null, 2));
  } catch (_error) {}
}

function addToSyncedScrobbles(id, mediaInfo) {
  var items = loadSyncedScrobbles();
  items.unshift({ id: id, mediaInfo: mediaInfo, syncedAt: new Date().toISOString() });
  if (items.length > MAX_SYNCED_SCROBBLES) {
    items = items.slice(0, MAX_SYNCED_SCROBBLES);
  }
  saveSyncedScrobbles(items);
}

function pendingQueueId(verb, mediaInfo, progress) {
  return [
    verb,
    runtime.mediaKey(mediaInfo),
    String(Math.round(Number(progress || 0) * 100) / 100)
  ].join("|");
}

// A start only tells Trakt "watching now". Replayed later it would show
// something as playing that finished long ago, so it is never queued.
function isStaleOnReplay(verb) {
  return verb === "start";
}

function addToPendingQueue(verb, mediaInfo, progress) {
  if (isStaleOnReplay(verb)) return;
  var id = pendingQueueId(verb, mediaInfo, progress);
  var items = loadPendingScrobbles();
  if (items.some(function(item) { return item.id === id; })) return;
  if (items.length >= MAX_PENDING_SCROBBLES) {
    items = items.slice(items.length - MAX_PENDING_SCROBBLES + 1);
  }
  items.push({
    id: id,
    verb: verb,
    mediaInfo: mediaInfo,
    progress: Number(progress || 0),
    queuedAt: new Date().toISOString()
  });
  savePendingScrobbles(items);
  log("Offline queue: saved " + id + " (" + items.length + " pending)");
}

function removeFromPendingQueue(id) {
  var items = loadPendingScrobbles().filter(function(item) { return item.id !== id; });
  savePendingScrobbles(items);
}

function isNetworkError(error) {
  return !error.statusCode;
}

async function flushPendingScrobbles() {
  if (pendingFlushActive) return;
  var initial = loadPendingScrobbles();
  if (!initial.length) return;
  pendingFlushActive = true;
  log("Offline queue: flushing " + initial.length + " pending scrobble(s)");
  try {
    while (true) {
      var items = loadPendingScrobbles();
      if (!items.length) break;
      var item = items[0];
      if (isStaleOnReplay(item.verb)) {
        // Queued by an older version before starts stopped being queued.
        log("Offline queue: dropping stale " + item.id);
        removeFromPendingQueue(item.id);
        continue;
      }
      activeSyncId = item.id;
      log("Offline queue: replaying " + item.id);
      try {
        // queuedAt is when playback actually stopped; Trakt records the play at that time.
        var result = await runtime.trakt.scrobble(item.verb, item.mediaInfo, item.progress, {
          watchedAt: item.queuedAt
        });
        if (result && result.ok) {
          var action = (result.action) ? String(result.action) : item.verb;
          log("Offline queue: replay succeeded for " + item.id + " (action=" + action + ")");
          runtime.onReplaySuccess(item.verb, action, item.mediaInfo);
          addToSyncedScrobbles(item.id, item.mediaInfo);
          activeSyncId = null;
          removeFromPendingQueue(item.id);
        } else if (result && result.skip) {
          if (result.reason === "auth-required" || result.reason === "missing-client-credentials") {
            log("Offline queue: replay requires auth, pausing flush");
            activeSyncId = null;
            break;
          }
          log("Offline queue: replay permanently skipped for " + item.id + " (" + result.reason + "), dropping");
          activeSyncId = null;
          removeFromPendingQueue(item.id);
        } else if (result && result.duplicate) {
          log("Offline queue: replay already recorded for " + item.id + ", dropping");
          activeSyncId = null;
          removeFromPendingQueue(item.id);
        } else if (result && result.notFound) {
          log("Offline queue: no Trakt match for " + item.id + ", dropping");
          activeSyncId = null;
          removeFromPendingQueue(item.id);
        } else {
          log("Offline queue: unexpected result for " + item.id + ", dropping");
          activeSyncId = null;
          removeFromPendingQueue(item.id);
        }
      } catch (error) {
        activeSyncId = null;
        if (isNetworkError(error)) {
          log("Offline queue: still offline, pausing flush (" + (error.message || String(error)) + ")");
          break;
        }
        log("Offline queue: non-network error for " + item.id + ": " + (error.message || String(error)) + ", dropping");
        removeFromPendingQueue(item.id);
      }
    }
  } finally {
    activeSyncId = null;
    pendingFlushActive = false;
    var remaining = loadPendingScrobbles();
    if (remaining.length) {
      log("Offline queue: " + remaining.length + " scrobble(s) still pending");
    }
  }
}

function getStatus() {
  return {
    pending: loadPendingScrobbles(),
    activeSyncId: activeSyncId,
    flushing: pendingFlushActive,
    recentlySynced: loadSyncedScrobbles()
  };
}

module.exports = {
  configure: configure,
  addToPendingQueue: addToPendingQueue,
  flushPendingScrobbles: flushPendingScrobbles,
  isNetworkError: isNetworkError,
  loadPendingScrobbles: loadPendingScrobbles,
  loadSyncedScrobbles: loadSyncedScrobbles,
  getStatus: getStatus
};
