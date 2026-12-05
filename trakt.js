var traktKeys = require("./trakt_keys.js");

var API_ROOT = "https://api.trakt.tv";
var DEVICE_CODE_PATH = "/oauth/device/code";
var DEVICE_TOKEN_PATH = "/oauth/device/token";
var TOKEN_PATH = "/oauth/token";
var USER_SETTINGS_PATH = "/users/settings";
var TOKEN_FALLBACK_PATH = "@data/trakt-token.json";
var CACHE_PATH = "@data/trakt-cache.json";
var KEYCHAIN_SERVICE = "io.github.kuameh.iinatraktscrobbler";
var KEYCHAIN_ACCOUNT = "trakt-oauth";
var AUTH_COOLDOWN_MS = 30000;
var TOKEN_REFRESH_MARGIN_SECONDS = 60;
var SEARCH_SCORE_THRESHOLD = 5;
// Trakt marks an item watched once a stop lands at or above this progress.
var WATCHED_PROGRESS_THRESHOLD = 80;
var PROFILE_CACHE_TTL_MS = 5 * 60 * 1000;
var HISTORY_CACHE_TTL_MS = 60 * 1000;
var HISTORY_LOOKBACK_MS = 24 * 60 * 60 * 1000;
var HISTORY_LIMIT = 12;
var AUTH_REQUIRED_ERROR = "Trakt authorization required";

var runtime = {
	file: null,
	preferences: null,
	utils: null,
	logger: function () {},
	notify: function () {},
	tokenCache: undefined,
	searchCache: null,
	authPromise: null,
	authPrompt: "",
	authCode: "",
	authUrl: "",
	lastAuthFailureAt: 0,
	lastAuthFailureMessage: "",
	loggedCredentialMode: false,
	viewerProfile: null,
	viewerProfileFetchedAt: 0,
	recentHistory: null,
	recentHistoryFetchedAt: 0,
};

function configure(options) {
	var settings = options || {};
	if (settings.file) runtime.file = settings.file;
	if (settings.preferences)
		runtime.preferences = settings.preferences;
	if (settings.utils) runtime.utils = settings.utils;
	if (typeof settings.logger === "function")
		runtime.logger = settings.logger;
	if (typeof settings.notify === "function")
		runtime.notify = settings.notify;
}

function log(message) {
	runtime.logger(String(message || ""));
}

function notify(message) {
	runtime.notify(String(message || ""));
}

function pref(key, fallbackValue) {
	if (!runtime.preferences) return fallbackValue;
	var value = runtime.preferences.get(key);
	return value === undefined || value === null
		? fallbackValue
		: value;
}

function nowSeconds() {
	return Math.floor(Date.now() / 1000);
}

function sleep(ms) {
	return new Promise(function (resolve) {
		setTimeout(resolve, ms);
	});
}

function readJson(path, fallbackValue) {
	if (!runtime.file || !runtime.file.exists(path)) {
		return fallbackValue;
	}

	try {
		return JSON.parse(runtime.file.read(path) || "null");
	} catch (_error) {
		return fallbackValue;
	}
}

function writeJson(path, value) {
	if (!runtime.file) return;
	runtime.file.write(path, JSON.stringify(value, null, 2));
}

function getClientId() {
	return (
		traktKeys.getId() ||
		String(pref("trakt_client_id", "") || "").trim()
	);
}

function getClientSecret() {
	return (
		traktKeys.getSecret() ||
		String(pref("trakt_client_secret", "") || "").trim()
	);
}

// Trakt's device sign-in and token refresh only need the Client ID. A secret
// is sent when one is configured, for apps that still issue one.
function hasCredentials() {
	return !!getClientId();
}

function withClientSecret(body) {
	var secret = getClientSecret();
	if (secret) body.client_secret = secret;
	return body;
}

function usingEmbeddedCredentials() {
	return traktKeys.hasEmbeddedCredentials();
}

function credentialMode() {
	if (usingEmbeddedCredentials()) return "bundled";
	if (hasCredentials()) return "override";
	return "missing";
}

function createAuthStatus(state, summary, detail, busy, extras) {
	var status = {
		state: state,
		summary: summary,
		detail: detail || "",
		busy: !!busy,
		connected: state === "connected",
		credentialMode: credentialMode(),
	};

	Object.keys(extras || {}).forEach(function (key) {
		status[key] = extras[key];
	});

	return status;
}

function createAuthRequiredError() {
	return new Error(AUTH_REQUIRED_ERROR);
}

function isAuthRequiredError(error) {
	return (
		!!error && String(error.message || error) === AUTH_REQUIRED_ERROR
	);
}

function clearViewerProfileCache() {
	runtime.viewerProfile = null;
	runtime.viewerProfileFetchedAt = 0;
}

function clearRecentHistoryCache() {
	runtime.recentHistory = null;
	runtime.recentHistoryFetchedAt = 0;
}

function getTokenInfo() {
	var token = loadToken();
	if (!token || !token.access_token) {
		return null;
	}

	var createdAtSeconds = Number(token.created_at || 0);
	var expiresInSeconds = Number(token.expires_in || 0);
	var createdAtMs =
		createdAtSeconds > 0 ? createdAtSeconds * 1000 : 0;
	var expiresAtMs =
		createdAtMs && expiresInSeconds
			? createdAtMs + expiresInSeconds * 1000
			: 0;
	var remainingSeconds = expiresAtMs
		? Math.floor((expiresAtMs - Date.now()) / 1000)
		: 0;

	return {
		createdAt: createdAtMs ? new Date(createdAtMs).toISOString() : "",
		expiresAt: expiresAtMs ? new Date(expiresAtMs).toISOString() : "",
		expiresInSeconds: remainingSeconds,
		expired: isTokenExpired(token),
	};
}

function readTokenFromKeychain() {
	if (
		!runtime.utils ||
		typeof runtime.utils.keyChainRead !== "function"
	) {
		return "";
	}

	try {
		return (
			runtime.utils.keyChainRead(
				KEYCHAIN_SERVICE,
				KEYCHAIN_ACCOUNT,
			) || ""
		);
	} catch (_error) {
		return "";
	}
}

function writeTokenToKeychain(rawValue) {
	if (
		!runtime.utils ||
		typeof runtime.utils.keyChainWrite !== "function"
	) {
		return false;
	}

	try {
		return runtime.utils.keyChainWrite(
			KEYCHAIN_SERVICE,
			KEYCHAIN_ACCOUNT,
			rawValue,
		);
	} catch (_error) {
		return false;
	}
}

function loadToken() {
	if (runtime.tokenCache !== undefined) {
		return runtime.tokenCache;
	}

	var rawToken = readTokenFromKeychain();
	if (!rawToken) {
		rawToken =
			runtime.file && runtime.file.exists(TOKEN_FALLBACK_PATH)
				? runtime.file.read(TOKEN_FALLBACK_PATH) || ""
				: "";
	}

	if (!rawToken) {
		runtime.tokenCache = null;
		return runtime.tokenCache;
	}

	try {
		runtime.tokenCache = JSON.parse(rawToken);
	} catch (_error) {
		runtime.tokenCache = null;
	}

	return runtime.tokenCache;
}

function saveToken(token) {
	runtime.tokenCache = token || null;
	clearViewerProfileCache();
	clearRecentHistoryCache();
	var rawValue = JSON.stringify(runtime.tokenCache || {});
	if (!writeTokenToKeychain(rawValue)) {
		log(
			"Warning: keychain write failed, falling back to @data token storage",
		);
	}
	if (runtime.file) {
		runtime.file.write(TOKEN_FALLBACK_PATH, rawValue);
	}
}

function clearToken() {
	runtime.tokenCache = null;
	runtime.lastAuthFailureAt = 0;
	runtime.lastAuthFailureMessage = "";
	runtime.authCode = "";
	runtime.authUrl = "";
	clearViewerProfileCache();
	clearRecentHistoryCache();
	writeTokenToKeychain("");
	if (runtime.file) {
		runtime.file.write(TOKEN_FALLBACK_PATH, "");
	}
}

function isTokenExpired(token) {
	if (!token || !token.created_at || !token.expires_in) {
		return true;
	}

	var expiresAt =
		Number(token.created_at || 0) +
		Number(token.expires_in || 0) -
		TOKEN_REFRESH_MARGIN_SECONDS;
	return expiresAt <= nowSeconds();
}

function parseJson(text) {
	if (!text) return {};
	try {
		return JSON.parse(text);
	} catch (_error) {
		return {};
	}
}

function escapeAppleScriptString(value) {
	return String(value || "")
		.replace(/\\/g, "\\\\")
		.replace(/"/g, '\\"');
}

async function copyToClipboard(text) {
	if (!runtime.utils || typeof runtime.utils.exec !== "function") {
		return false;
	}

	try {
		await runtime.utils.exec("/usr/bin/osascript", [
			"-e",
			'set the clipboard to "' + escapeAppleScriptString(text) + '"',
		]);
		return true;
	} catch (_error) {
		return false;
	}
}

async function showManualAuthDialog(userCode, verificationUrl) {
	if (!runtime.utils || typeof runtime.utils.exec !== "function") {
		return false;
	}

	var script =
		'display dialog "Enter this code to authenticate with Trakt:"' +
		' & linefeed & linefeed & "' +
		escapeAppleScriptString(userCode) +
		'"' +
		' buttons {"OK"} default button "OK" with title "Traktina"';

	try {
		await runtime.utils.exec("/usr/bin/osascript", ["-e", script]);
		return true;
	} catch (_error) {
		return false;
	}
}

async function copyPendingAuthCode() {
	if (!runtime.authCode) {
		return {
			ok: false,
			message: "No active code.",
		};
	}

	var copied = await copyToClipboard(runtime.authCode);
	return copied
		? { ok: true, message: "Code copied." }
		: { ok: false, message: "Copy failed. Copy manually." };
}

function encodeQuery(params) {
	var keys = Object.keys(params || {}).filter(function (key) {
		var value = params[key];
		return value !== undefined && value !== null && value !== "";
	});

	if (!keys.length) {
		return "";
	}

	return keys
		.map(function (key) {
			return (
				encodeURIComponent(key) +
				"=" +
				encodeURIComponent(String(params[key]))
			);
		})
		.join("&");
}

function summarizeBody(value) {
	try {
		return JSON.stringify(value);
	} catch (_error) {
		return String(value);
	}
}

function normalizeScrobbleVerb(verb, progress) {
	var resolvedVerb = String(verb || "");
	var resolvedProgress = Number(progress || 0);

	if (resolvedVerb === "pause" && resolvedProgress >= WATCHED_PROGRESS_THRESHOLD) {
		return "stop";
	}

	return resolvedVerb;
}

function shouldSkipEarlyScrobble(verb, progress) {
	return (
		(verb === "pause" || verb === "stop") && Number(progress || 0) < 1
	);
}

function earlyScrobbleReason(verb) {
	if (verb === "stop") return "stop-too-early";
	return "pause-too-early";
}

async function rawRequest(method, path, options) {
	if (!runtime.utils || typeof runtime.utils.exec !== "function") {
		throw new Error("utils.exec is unavailable");
	}

	var settings = options || {};
	var query = encodeQuery(settings.query || {});
	// A full URL (the update check) is used as is; anything else is a Trakt API path.
	var base = /^https?:\/\//.test(path) ? path : API_ROOT + path;
	var url = base + (query ? "?" + query : "");
	var marker = "__IINA_TRAKT_STATUS__:";
	var args = [
		"-sS",
		"-L",
		"-X",
		String(method || "GET").toUpperCase(),
		"-H",
		"Accept: application/json",
	];

	Object.keys(settings.headers || {}).forEach(function (name) {
		args.push("-H", name + ": " + settings.headers[name]);
	});

	if (settings.body !== undefined) {
		args.push("--data", JSON.stringify(settings.body));
	}

	args.push("-w", "\n" + marker + "%{http_code}");
	args.push(url);

	log("HTTP " + String(method || "GET").toUpperCase() + " " + url);
	var response = await runtime.utils.exec("/usr/bin/curl", args);
	var stdout = response.stdout || "";
	var stderr = response.stderr || "";
	var markerIndex = stdout.lastIndexOf(marker);
	var rawBody =
		markerIndex >= 0
			? stdout.slice(0, markerIndex).trim()
			: stdout.trim();
	var statusCode =
		markerIndex >= 0
			? parseInt(stdout.slice(markerIndex + marker.length).trim(), 10)
			: 0;
	var body = parseJson(rawBody);

	if (response.status !== 0) {
		throw new Error(
			stderr || "curl failed with status " + response.status,
		);
	}

	return {
		statusCode: statusCode,
		body: body,
		rawBody: rawBody,
		url: url,
	};
}

function getAuthStatus() {
	var mode = credentialMode();
	var token = loadToken();
	var tokenInfo = getTokenInfo();

	if (runtime.authPromise) {
		return createAuthStatus(
			"authorizing",
			"Waiting for Trakt authorization",
			runtime.authPrompt ||
				"Complete the confirmation in your browser.",
			true,
			{
				deviceCode: runtime.authCode || "",
				verificationUrl: runtime.authUrl || "",
				token: tokenInfo,
			},
		);
	}

	if (mode === "missing") {
		return createAuthStatus(
			"missing_credentials",
			"Trakt credentials unavailable",
			"This build has no bundled credentials and no local override is set.",
			false,
			{
				token: tokenInfo,
			},
		);
	}

	if (token && token.access_token) {
		return createAuthStatus(
			"connected",
			"Connected to Trakt",
			mode === "bundled"
				? "Using bundled Trakt app credentials."
				: "Using local Trakt credential override.",
			false,
			{
				token: tokenInfo,
			},
		);
	}

	if (runtime.lastAuthFailureMessage) {
		return createAuthStatus(
			"error",
			"Trakt authorization failed",
			runtime.lastAuthFailureMessage,
			false,
			{
				token: tokenInfo,
			},
		);
	}

	return createAuthStatus(
		"disconnected",
		"Not connected to Trakt",
		"Use Connect to start device authorization.",
		false,
		{
			token: tokenInfo,
		},
	);
}

function normalizeViewerProfile(body) {
	var payload = body || {};
	var user = payload.user || payload.account || payload;
	var ids = user && user.ids ? user.ids : {};
	var username = String(
		(user && (user.username || user.slug)) ||
			ids.slug ||
			payload.username ||
			"",
	).trim();

	if (!username) {
		return null;
	}

	var joinedAt =
		(payload.account && payload.account.joined_at) ||
		user.joined_at ||
		"";

	return {
		username: username,
		name: String((user && user.name) || payload.name || "").trim(),
		vip: !!(
			(user && user.vip) ||
			(payload.account && payload.account.vip)
		),
		joinedAt: joinedAt || "",
	};
}

function pad2(value) {
	return String(Number(value || 0)).padStart(2, "0");
}

function normalizeHistoryItem(entry) {
	if (!entry || typeof entry !== "object") {
		return null;
	}

	var type = String(entry.type || "").trim();
	var watchedAt = String(entry.watched_at || "").trim();
	var historyId = Number(entry.id || 0);
	var label = "";
	var title = "";
	var subtitle = "";
	var posterUrl = "";

	if (type === "movie" && entry.movie) {
		label = String(entry.movie.title || "").trim();
		title = label;
		subtitle = entry.movie.year ? "Movie · " + entry.movie.year : "Movie";
		posterUrl = posterUrlFromImages(entry.movie.images);
		if (entry.movie.year) {
			label += " (" + entry.movie.year + ")";
		}
	} else if (type === "episode") {
		var showTitle =
			entry.show && entry.show.title
				? String(entry.show.title).trim()
				: "";
		var episode = entry.episode || {};
		var episodeCode =
			"S" + pad2(episode.season) + "E" + pad2(episode.number);
		var episodeTitle = String(episode.title || "").trim();
		label = (showTitle ? showTitle + " " : "") + episodeCode;
		if (episodeTitle) {
			label += " - " + episodeTitle;
		}
		title = showTitle || episodeCode;
		subtitle = "S" + Number(episode.season || 0) + " E" + Number(episode.number || 0);
		posterUrl = posterUrlFromImages(entry.show && entry.show.images);
	} else if (type === "show" && entry.show) {
		label = String(entry.show.title || "").trim();
		title = label;
		posterUrl = posterUrlFromImages(entry.show.images);
	}

	if (!label) {
		return null;
	}

	return {
		id: historyId || 0,
		type: type || "unknown",
		label: label,
		title: title,
		subtitle: subtitle,
		posterUrl: posterUrl,
		watchedAt: watchedAt,
	};
}

async function getRecentHistory(options) {
	var settings = options || {};
	var authStatus = getAuthStatus();
	if (!authStatus.connected) {
		return {
			items: [],
			fetchedAt: "",
		};
	}

	if (
		!settings.force &&
		runtime.recentHistory &&
		runtime.recentHistoryFetchedAt &&
		Date.now() - runtime.recentHistoryFetchedAt < HISTORY_CACHE_TTL_MS
	) {
		return runtime.recentHistory;
	}

	var response;
	try {
		response = await authedRequest("GET", "/users/me/history", {
			query: {
				start_at: new Date(
					Date.now() - HISTORY_LOOKBACK_MS,
				).toISOString(),
				page: 1,
				limit: settings.limit || HISTORY_LIMIT,
				extended: "images",
			},
		});
	} catch (error) {
		if (isAuthRequiredError(error)) {
			return {
				items: [],
				fetchedAt: "",
				error: "",
			};
		}
		runtime.recentHistory = {
			items: [],
			fetchedAt: "",
			error: String(error && error.message ? error.message : error),
		};
		runtime.recentHistoryFetchedAt = Date.now();
		log(
			"Recent Trakt history unavailable: " +
				runtime.recentHistory.error,
		);
		return runtime.recentHistory;
	}

	if (response.statusCode >= 400) {
		runtime.recentHistory = {
			items: [],
			fetchedAt: "",
			error:
				response.body.error_description ||
				response.body.error ||
				"Failed to load Trakt history",
		};
		runtime.recentHistoryFetchedAt = Date.now();
		log(
			"Recent Trakt history unavailable: " +
				runtime.recentHistory.error,
		);
		return runtime.recentHistory;
	}

	var items = Array.isArray(response.body)
		? response.body.map(normalizeHistoryItem).filter(Boolean)
		: [];

	runtime.recentHistory = {
		items: items,
		fetchedAt: new Date().toISOString(),
		error: "",
	};
	runtime.recentHistoryFetchedAt = Date.now();
	return runtime.recentHistory;
}

async function getViewerProfile(options) {
	var settings = options || {};
	var authStatus = getAuthStatus();
	if (!authStatus.connected) {
		return null;
	}

	if (
		!settings.force &&
		runtime.viewerProfileFetchedAt &&
		Date.now() - runtime.viewerProfileFetchedAt < PROFILE_CACHE_TTL_MS
	) {
		return runtime.viewerProfile;
	}

	var response;
	try {
		response = await authedRequest("GET", USER_SETTINGS_PATH);
	} catch (error) {
		runtime.viewerProfileFetchedAt = Date.now();
		throw error;
	}

	if (response.statusCode >= 400) {
		runtime.viewerProfileFetchedAt = Date.now();
		throw new Error(
			response.body.error_description ||
				response.body.error ||
				"Failed to load Trakt account details",
		);
	}

	runtime.viewerProfile = normalizeViewerProfile(response.body);
	runtime.viewerProfileFetchedAt = Date.now();
	return runtime.viewerProfile;
}

function requiredHeaders(accessToken) {
	var headers = {
		"Content-Type": "application/json",
		"trakt-api-key": getClientId(),
		"trakt-api-version": "2",
	};

	if (accessToken) {
		headers.Authorization = "Bearer " + accessToken;
	}

	return headers;
}

async function refreshAccessToken(token) {
	var refreshToken = token && token.refresh_token;
	if (!refreshToken) {
		throw new Error("Refresh token is missing");
	}

	var response = await rawRequest("POST", TOKEN_PATH, {
		headers: {
			"Content-Type": "application/json",
		},
		body: withClientSecret({
			refresh_token: refreshToken,
			client_id: getClientId(),
			redirect_uri: "urn:ietf:wg:oauth:2.0:oob",
			grant_type: "refresh_token",
		}),
	});

	if (response.statusCode !== 200) {
		clearToken();
		throw new Error(
			response.body.error_description ||
				response.body.error ||
				"Trakt token refresh failed",
		);
	}

	saveToken(response.body);
	log("Refreshed Trakt access token");
	return response.body.access_token;
}

async function runDeviceAuth(options) {
	var settings = options || {};
	var now = Date.now();
	if (
		runtime.lastAuthFailureAt &&
		now - runtime.lastAuthFailureAt < AUTH_COOLDOWN_MS
	) {
		throw new Error(
			runtime.lastAuthFailureMessage || "Recent Trakt auth failure",
		);
	}

	if (runtime.authPromise) {
		return runtime.authPromise;
	}

	runtime.authPromise = (async function () {
		if (!hasCredentials()) {
			throw new Error("Missing Trakt client credentials");
		}

		var codeResponse = await rawRequest("POST", DEVICE_CODE_PATH, {
			headers: {
				"Content-Type": "application/json",
			},
			body: {
				client_id: getClientId(),
			},
		});

		if (codeResponse.statusCode !== 200) {
			throw new Error(
				codeResponse.body.error_description ||
					codeResponse.body.error ||
					"Failed to request Trakt device code",
			);
		}

		var codeData = codeResponse.body || {};
		var verificationUrl = String(codeData.verification_url || "");
		var userCode = String(codeData.user_code || "");
		var deviceCode = String(codeData.device_code || "");
		var intervalMs = Math.max(
			1000,
			Number(codeData.interval || 5) * 1000,
		);
		var expiresAt =
			Date.now() +
			Math.max(1, Number(codeData.expires_in || 900)) * 1000;
		runtime.authPrompt =
			"Open " + verificationUrl + " and enter code " + userCode + ".";
		runtime.authCode = userCode;
		runtime.authUrl = verificationUrl;

		log(
			"Trakt device auth started: open " +
				verificationUrl +
				" and enter code " +
				userCode,
		);
		await copyToClipboard(userCode);
		notify("Trakt auth code " + userCode + " copied to clipboard");
		if (runtime.utils && typeof runtime.utils.open === "function") {
			try {
				runtime.utils.open(verificationUrl);
			} catch (_error) {}
		}
		if (settings.showDialog) {
			await showManualAuthDialog(userCode, verificationUrl);
		}

		while (Date.now() < expiresAt) {
			await sleep(intervalMs);
			var tokenResponse = await rawRequest(
				"POST",
				DEVICE_TOKEN_PATH,
				{
					headers: {
						"Content-Type": "application/json",
					},
					body: withClientSecret({
						code: deviceCode,
						client_id: getClientId(),
					}),
				},
			);

			if (tokenResponse.statusCode === 200) {
				saveToken(tokenResponse.body);
				runtime.authPrompt = "";
				runtime.authCode = "";
				runtime.authUrl = "";
				runtime.lastAuthFailureAt = 0;
				runtime.lastAuthFailureMessage = "";
				notify("Trakt auth complete");
				log("Trakt device auth completed");
				return tokenResponse.body.access_token;
			}

			if (tokenResponse.statusCode === 400) {
				continue;
			}

			throw new Error(
				tokenResponse.body.error_description ||
					tokenResponse.body.error ||
					"Trakt device token exchange failed",
			);
		}

		throw new Error("Timed out waiting for Trakt authorization");
	})();

	try {
		return await runtime.authPromise;
	} catch (error) {
		runtime.authPrompt = "";
		runtime.authCode = "";
		runtime.authUrl = "";
		runtime.lastAuthFailureAt = Date.now();
		runtime.lastAuthFailureMessage =
			error && error.message ? error.message : String(error);
		notify(runtime.lastAuthFailureMessage);
		throw error;
	} finally {
		runtime.authPrompt = "";
		runtime.authCode = "";
		runtime.authUrl = "";
		runtime.authPromise = null;
	}
}

async function ensureAccessToken(options) {
	var settings = options || {};
	if (!hasCredentials()) {
		throw new Error("Missing Trakt client credentials");
	}

	if (!runtime.loggedCredentialMode) {
		if (usingEmbeddedCredentials()) {
			log("Using bundled Trakt app credentials");
		} else {
			log("Using local Trakt credential overrides");
		}
		runtime.loggedCredentialMode = true;
	}

	var token = loadToken();
	if (token && !isTokenExpired(token)) {
		return token.access_token;
	}

	if (token && token.refresh_token) {
		try {
			return await refreshAccessToken(token);
		} catch (error) {
			log(
				"Token refresh failed: " +
					(error && error.message ? error.message : String(error)),
			);
			clearToken();
		}
	}

	if (settings.interactive) {
		return runDeviceAuth(settings);
	}

	throw createAuthRequiredError();
}

async function beginInteractiveAuth(options) {
	var settings = options || {};
	if (settings.force) {
		clearToken();
	}

	await ensureAccessToken({
		interactive: true,
		showDialog: !!settings.showDialog,
	});
	return getAuthStatus();
}

async function authedRequest(method, path, options) {
	var settings = options || {};
	var token = await ensureAccessToken({
		interactive: !!settings.interactive,
		showDialog: !!settings.showDialog,
	});
	var response = await rawRequest(method, path, {
		headers: Object.assign(
			{},
			requiredHeaders(token),
			settings.headers || {},
		),
		query: settings.query,
		body: settings.body,
	});

	if (response.statusCode === 401) {
		clearToken();
		token = await ensureAccessToken({
			interactive: !!settings.interactive,
			showDialog: !!settings.showDialog,
		});
		response = await rawRequest(method, path, {
			headers: Object.assign(
				{},
				requiredHeaders(token),
				settings.headers || {},
			),
			query: settings.query,
			body: settings.body,
		});
	}

	return response;
}

function loadSearchCache() {
	if (runtime.searchCache) {
		return runtime.searchCache;
	}

	var cache = readJson(CACHE_PATH, null);
	if (!cache || typeof cache !== "object") {
		cache = {
			movie: {},
			show: {},
		};
	}
	if (!cache.movie) cache.movie = {};
	if (!cache.show) cache.show = {};
	runtime.searchCache = cache;
	return runtime.searchCache;
}

function saveSearchCache() {
	if (!runtime.searchCache) return;
	writeJson(CACHE_PATH, runtime.searchCache);
}

function searchCacheKey(title, year) {
	return (
		String(title || "")
			.trim()
			.toLowerCase() +
		"|" +
		String(year || "").trim()
	);
}

function normalizeTitle(value) {
	return String(value || "")
		.toLowerCase()
		.replace(/&/g, " and ")
		.replace(/['’]/g, "")
		.replace(/[^a-z0-9]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function readCachedTraktId(value) {
	if (value && typeof value === "object") {
		return Number(value.trakt || 0);
	}

	return Number(value || 0);
}

function isVerifiedEpisodeCacheEntry(value) {
	return !!(
		value &&
		typeof value === "object" &&
		value.verified === true &&
		Number(value.trakt || 0) > 0
	);
}

function createVerifiedEpisodeCacheEntry(traktId) {
	return {
		trakt: Number(traktId || 0),
		verified: true,
	};
}

function episodeIdentityLabel(mediaInfo) {
	return (
		String(mediaInfo.showTitle || mediaInfo.title || "Unknown Show") +
		" S" +
		String(mediaInfo.season || "?") +
		"E" +
		String(mediaInfo.episode || "?")
	);
}

function mediaIdentityLabel(mediaInfo) {
	if (!mediaInfo) return "unknown media";
	if (mediaInfo.type === "episode") {
		var suffix = mediaInfo.episodeTitle
			? " - " + mediaInfo.episodeTitle
			: "";
		return (
			String(
				mediaInfo.showTitle || mediaInfo.title || "Unknown Show",
			) +
			" S" +
			String(Number(mediaInfo.season || 0)).padStart(2, "0") +
			"E" +
			String(Number(mediaInfo.episode || 0)).padStart(2, "0") +
			suffix
		);
	}
	return (
		String(mediaInfo.title || "Unknown Movie") +
		(mediaInfo.year ? " (" + mediaInfo.year + ")" : "")
	);
}

function titlesMatch(expected, actual) {
	var left = normalizeTitle(expected);
	var right = normalizeTitle(actual);
	if (!left || !right) return false;
	return left === right;
}

async function search(query, type, year, limit, field) {
	var response = await authedRequest("GET", "/search/" + type, {
		query: {
			query: query,
			field: field || undefined,
			years: year || undefined,
			page: 1,
			limit: limit || 1,
			extended: "images",
		},
	});

	if (response.statusCode >= 400) {
		throw new Error(
			response.body.error_description ||
				response.body.error ||
				"Trakt search failed with status " + response.statusCode,
		);
	}

	return Array.isArray(response.body) ? response.body : [];
}

function traktReferenceSegment(reference) {
	var value = String(reference || "").trim();
	if (!value) {
		throw new Error("A valid Trakt ID or slug is required.");
	}
	return encodeURIComponent(value);
}

async function fetchMovieByReference(reference) {
	var response = await authedRequest(
		"GET",
		"/movies/" + traktReferenceSegment(reference),
		{
			query: {
				extended: "full,images",
			},
		},
	);

	if (response.statusCode === 404) {
		return null;
	}

	if (response.statusCode >= 400) {
		throw new Error(
			response.body.error_description ||
				response.body.error ||
				"Trakt movie lookup failed with status " +
					response.statusCode,
		);
	}

	return response.body || null;
}

async function fetchShowByReference(reference) {
	var response = await authedRequest(
		"GET",
		"/shows/" + traktReferenceSegment(reference),
		{
			query: {
				extended: "full,images",
			},
		},
	);

	if (response.statusCode === 404) {
		return null;
	}

	if (response.statusCode >= 400) {
		throw new Error(
			response.body.error_description ||
				response.body.error ||
				"Trakt show lookup failed with status " +
					response.statusCode,
		);
	}

	return response.body || null;
}

async function fetchEpisodeForShow(showReference, season, episode) {
	var response = await authedRequest(
		"GET",
		"/shows/" +
			traktReferenceSegment(showReference) +
			"/seasons/" +
			Number(season) +
			"/episodes/" +
			Number(episode),
	);

	if (response.statusCode === 404) {
		return null;
	}

	if (response.statusCode >= 400) {
		throw new Error(
			response.body.error_description ||
				response.body.error ||
				"Trakt episode lookup failed with status " +
					response.statusCode,
		);
	}

	return response.body || null;
}

async function verifyEpisodeCandidate(traktId, mediaInfo) {
	var episode = await fetchEpisodeForShow(
		traktId,
		mediaInfo.season,
		mediaInfo.episode,
	);
	if (!episode) {
		log(
			"Trakt episode candidate rejected: show=" +
				traktId +
				" missing " +
				episodeIdentityLabel(mediaInfo),
		);
		return null;
	}

	var titleMatched = titlesMatch(
		mediaInfo.episodeTitle,
		episode.title,
	);
	log(
		"Trakt episode candidate verified: show=" +
			traktId +
			" " +
			episodeIdentityLabel(mediaInfo) +
			(episode.title ? ' title="' + episode.title + '"' : "") +
			(mediaInfo.episodeTitle
				? " parsedTitleMatch=" + (titleMatched ? "yes" : "no")
				: ""),
	);

	return {
		trakt: Number(traktId || 0),
		titleMatched: titleMatched,
		episode: episode,
	};
}

function summarizeSearchCandidate(result) {
	var show = result && result.show;
	if (!show || !show.ids) {
		return "invalid";
	}

	return (
		"#" +
		String(show.ids.trakt || "?") +
		" " +
		String(show.title || "Unknown") +
		(show.year ? " (" + show.year + ")" : "") +
		" score=" +
		String(Number(result.score || 0))
	);
}

function normalizeImageUrl(value) {
	var url = String(value || "").trim();
	if (!url) return "";
	if (/^https?:\/\//i.test(url)) return url;
	if (/^\/\//.test(url)) return "https:" + url;
	return "https://" + url.replace(/^\/+/, "");
}

function posterUrlFromImages(images) {
	return imageUrlFromImages(images, "poster");
}

function imageUrlFromImages(images, kind) {
	var poster = images && images[kind];
	if (!poster) return "";

	if (typeof poster === "string") {
		return normalizeImageUrl(poster);
	}

	if (Array.isArray(poster)) {
		for (var index = 0; index < poster.length; index += 1) {
			var arrayValue = normalizeImageUrl(poster[index]);
			if (arrayValue) {
				return arrayValue;
			}
		}
		return "";
	}

	var candidates = [
		poster.full,
		poster.medium,
		poster.thumb,
		poster.small,
	];

	for (var index = 0; index < candidates.length; index += 1) {
		var value = normalizeImageUrl(candidates[index]);
		if (value) {
			return value;
		}

		var rawValue = candidates[index];
		if (
			rawValue &&
			typeof rawValue === "object" &&
			typeof rawValue.url === "string"
		) {
			value = normalizeImageUrl(rawValue.url);
			if (value) {
				return value;
			}
		}
	}

	return "";
}

function correctionEpisodeDetail(mediaInfo, episode, titleMatched) {
	var label =
		"S" + pad2(mediaInfo.season) + "E" + pad2(mediaInfo.episode);

	if (episode && episode.title) {
		label += " - " + String(episode.title).trim();
	}

	if (titleMatched) {
		label += " · title match";
	}

	return label;
}

function normalizeMovieCorrectionRecord(movie) {
	if (!movie || !movie.ids || !movie.ids.trakt) {
		return null;
	}

	return {
		trakt: Number(movie.ids.trakt || 0),
		kind: "movie",
		title: String(movie.title || "").trim(),
		subtitle: movie.year ? "Movie · " + movie.year : "Movie",
		detail: "",
		year: movie.year ? Number(movie.year) : null,
		posterUrl: posterUrlFromImages(movie.images),
	};
}

function normalizeMovieCorrectionCandidate(result) {
	var movie = result && result.movie;
	var normalized = normalizeMovieCorrectionRecord(movie);
	if (!normalized) return null;
	normalized.score = Number(result && result.score || 0);
	return normalized;
}

function dedupeCorrectionCandidates(candidates) {
	var list = Array.isArray(candidates) ? candidates : [];
	var seen = Object.create(null);
	var output = [];

	for (var index = 0; index < list.length; index += 1) {
		var candidate = list[index];
		var traktId = candidate ? Number(candidate.trakt || 0) : 0;
		if (!traktId || seen[traktId]) {
			continue;
		}
		seen[traktId] = true;
		output.push(candidate);
	}

	return output;
}

function movieCorrectionSortValue(candidate, mediaInfo, query) {
	var score = Number(candidate && candidate.score || 0);
	var title = candidate && candidate.title ? candidate.title : "";
	var normalizedQuery = normalizeTitle(query || "");
	var normalizedTitle = normalizeTitle(title);
	var parsedTitle = normalizeTitle(mediaInfo && mediaInfo.title || "");
	var year = mediaInfo && mediaInfo.year ? Number(mediaInfo.year) : 0;
	var candidateYear = candidate && candidate.year ? Number(candidate.year) : 0;
	var exactQueryMatch = normalizedQuery && normalizedTitle === normalizedQuery ? 1 : 0;
	var exactParsedTitleMatch = parsedTitle && normalizedTitle === parsedTitle ? 1 : 0;
	var yearMatch = year && candidateYear === year ? 1 : 0;

	return (
		(exactQueryMatch * 1000000) +
		(exactParsedTitleMatch * 500000) +
		(yearMatch * 100000) +
		Math.round(score)
	);
}

function summarizeMovieCorrectionCandidate(candidate) {
	if (!candidate) {
		return "invalid";
	}

	return (
		"#" +
		String(candidate.trakt || "?") +
		" " +
		String(candidate.title || "Unknown") +
		(candidate.year ? " (" + candidate.year + ")" : "") +
		" score=" +
		String(Number(candidate.score || 0))
	);
}

function normalizeEpisodeCorrectionCandidate(
	result,
	mediaInfo,
	verified,
) {
	var show = result && result.show;
	if (!verified) {
		return null;
	}

	return normalizeEpisodeCorrectionRecord(show, mediaInfo, verified);
}

function normalizeEpisodeCorrectionRecord(show, mediaInfo, verified) {
	if (!show || !show.ids || !show.ids.trakt || !verified) {
		return null;
	}

	return {
		trakt: Number(show.ids.trakt || 0),
		kind: "episode",
		title: String(show.title || "").trim(),
		subtitle: show.year ? "Show · " + show.year : "Show",
		detail: correctionEpisodeDetail(
			mediaInfo,
			verified.episode,
			verified.titleMatched,
		),
		year: show.year ? Number(show.year) : null,
		posterUrl: posterUrlFromImages(show.images),
	};
}

async function resolveEpisodeIds(mediaInfo, bucket, key) {
	var cached = bucket[key];
	var cachedId = readCachedTraktId(cached);

	if (cached === 0 || cached === -1 || cachedId === -1) {
		return null;
	}

	if (cachedId > 0) {
		if (isVerifiedEpisodeCacheEntry(cached)) {
			return { trakt: cachedId };
		}

		log(
			"Trakt episode cache hit requires verification: show=" +
				cachedId +
				" for " +
				episodeIdentityLabel(mediaInfo),
		);
		if (await verifyEpisodeCandidate(cachedId, mediaInfo)) {
			bucket[key] = createVerifiedEpisodeCacheEntry(cachedId);
			saveSearchCache();
			return { trakt: cachedId };
		}

		delete bucket[key];
		saveSearchCache();
		log(
			"Trakt episode cache entry invalidated for " +
				episodeIdentityLabel(mediaInfo),
		);
	}

	var title = mediaInfo.showTitle || mediaInfo.title;
	var year = mediaInfo.year || "";
	var results = await search(title, "show", year || undefined, 5);

	if ((!results || !results.length) && year) {
		results = await search(title, "show", undefined, 5);
	}

	if (!results || !results.length) {
		bucket[key] = -1;
		saveSearchCache();
		return null;
	}

	log(
		"Trakt show search candidates for " +
			episodeIdentityLabel(mediaInfo) +
			": " +
			results.map(summarizeSearchCandidate).join(" | "),
	);

	var verified = [];
	for (var index = 0; index < results.length; index += 1) {
		var candidate = results[index] || {};
		var show = candidate.show;
		var score = Number(candidate.score || 0);
		if (
			score < SEARCH_SCORE_THRESHOLD ||
			!show ||
			!show.ids ||
			!show.ids.trakt
		) {
			continue;
		}

		var match = await verifyEpisodeCandidate(
			show.ids.trakt,
			mediaInfo,
		);
		if (!match) {
			continue;
		}

		verified.push(match);
		if (match.titleMatched) {
			bucket[key] = createVerifiedEpisodeCacheEntry(match.trakt);
			saveSearchCache();
			return { trakt: match.trakt };
		}
	}

	if (verified.length) {
		bucket[key] = createVerifiedEpisodeCacheEntry(verified[0].trakt);
		saveSearchCache();
		return { trakt: verified[0].trakt };
	}

	bucket[key] = -1;
	saveSearchCache();
	return null;
}

async function searchCorrectionCandidates(mediaInfo, query, limit) {
	if (!mediaInfo || !mediaInfo.type) {
		return [];
	}

	var trimmedQuery = String(query || "").trim();
	if (!trimmedQuery) {
		return [];
	}

	var maxResults = 10;

	if (mediaInfo.type === "movie") {
		var movieResults = [];
		var movieQueries = [
			{
				query: trimmedQuery,
				year: undefined,
				field: undefined,
			},
			{
				query: trimmedQuery,
				year: undefined,
				field: "title",
			},
		];

		if (mediaInfo.year) {
			movieQueries.push({
				query: trimmedQuery,
				year: mediaInfo.year,
				field: undefined,
			});
			movieQueries.push({
				query: trimmedQuery + " " + String(mediaInfo.year),
				year: undefined,
				field: undefined,
			});
			movieQueries.push({
				query: trimmedQuery + " " + String(mediaInfo.year),
				year: undefined,
				field: "title",
			});
		}

		for (var queryIndex = 0; queryIndex < movieQueries.length; queryIndex += 1) {
			var movieQuery = movieQueries[queryIndex];
			var fetchedMovies = await search(
				movieQuery.query,
				"movie",
				movieQuery.year,
				maxResults,
				movieQuery.field,
			);
			movieResults = movieResults.concat(fetchedMovies || []);
		}

		var movieCandidates = [];
		var normalizedMovies = dedupeCorrectionCandidates((movieResults || [])
			.map(normalizeMovieCorrectionCandidate)
			.filter(Boolean)
		)
			.sort(function(left, right) {
				return movieCorrectionSortValue(right, mediaInfo, trimmedQuery) -
					movieCorrectionSortValue(left, mediaInfo, trimmedQuery);
			})
			.slice(0, maxResults);

		log(
			"Trakt movie correction candidates for " +
				mediaIdentityLabel(mediaInfo) +
				': query="' + trimmedQuery + '" -> ' +
				normalizedMovies.map(summarizeMovieCorrectionCandidate).join(" | ")
		);

		for (
			var movieIndex = 0;
			movieIndex < normalizedMovies.length;
			movieIndex += 1
		) {
			var movieCandidate = normalizedMovies[movieIndex];
			delete movieCandidate.score;
			movieCandidates.push(movieCandidate);
		}

		return movieCandidates;
	}

	if (mediaInfo.type !== "episode") {
		return [];
	}

	var showResults = await search(
		trimmedQuery,
		"show",
		undefined,
		maxResults,
	);

	var candidates = [];
	for (
		var index = 0;
		index < (showResults || []).length;
		index += 1
	) {
		var result = showResults[index] || {};
		var show = result.show;
		if (!show || !show.ids || !show.ids.trakt) {
			continue;
		}

		var verified = await verifyEpisodeCandidate(
			show.ids.trakt,
			mediaInfo,
		);
		if (!verified) {
			continue;
		}

		var normalized = normalizeEpisodeCorrectionCandidate(
			result,
			mediaInfo,
			verified,
		);
		if (normalized) {
			candidates.push(normalized);
		}
		if (candidates.length >= maxResults) {
			break;
		}
	}

	return candidates;
}

async function lookupCorrectionReference(mediaInfo, reference) {
	if (!mediaInfo || !mediaInfo.type) {
		return null;
	}

	var resolvedReference = String(reference || "").trim();
	if (!resolvedReference) {
		return null;
	}

	if (mediaInfo.type === "movie") {
		var movie = await fetchMovieByReference(resolvedReference);
		return movie ? normalizeMovieCorrectionRecord(movie) : null;
	}

	if (mediaInfo.type === "episode") {
		var show = await fetchShowByReference(resolvedReference);
		if (!show) {
			return null;
		}

		var showReference =
			show.ids && show.ids.trakt
				? String(show.ids.trakt)
				: resolvedReference;
		var verified = await verifyEpisodeCandidate(showReference, mediaInfo);
		return verified
			? normalizeEpisodeCorrectionRecord(show, mediaInfo, verified)
			: null;
	}

	return null;
}

async function applyMatchOverride(mediaInfo, candidate) {
	if (!mediaInfo || !mediaInfo.type) {
		throw new Error("No media is available to override.");
	}

	var traktId = Number(
		candidate && typeof candidate === "object"
			? candidate.trakt
			: candidate,
	);

	if (!traktId) {
		throw new Error("A valid Trakt match is required.");
	}

	var cache = loadSearchCache();
	var title =
		mediaInfo.type === "episode"
			? mediaInfo.showTitle || mediaInfo.title
			: mediaInfo.title;
	var year = mediaInfo.year || "";
	var bucket =
		mediaInfo.type === "episode" ? cache.show : cache.movie;
	var key = searchCacheKey(title, year);

	if (mediaInfo.type === "episode") {
		var verified = await verifyEpisodeCandidate(traktId, mediaInfo);
		if (!verified) {
			throw new Error(
				"The selected show does not contain this episode.",
			);
		}

		bucket[key] = createVerifiedEpisodeCacheEntry(traktId);
	} else if (mediaInfo.type === "movie") {
		bucket[key] = traktId;
	} else {
		throw new Error("Unsupported media type for override.");
	}

	saveSearchCache();
	return { trakt: traktId };
}

async function getTraktIds(mediaInfo) {
	var type = mediaInfo && mediaInfo.type;
	if (type !== "movie" && type !== "episode") {
		return null;
	}

	var cache = loadSearchCache();
	var title =
		type === "episode"
			? mediaInfo.showTitle || mediaInfo.title
			: mediaInfo.title;
	var year = mediaInfo.year || "";
	var bucket = type === "episode" ? cache.show : cache.movie;
	var key = searchCacheKey(title, year);
	var cached = bucket[key];
	var cachedId = readCachedTraktId(cached);

	if (cached === 0 || cached === -1 || cachedId === -1) {
		return null;
	}
	if (type === "episode") {
		return resolveEpisodeIds(mediaInfo, bucket, key);
	}
	if (cachedId > 0) {
		return { trakt: cachedId };
	}

	var requiredType = type === "episode" ? "show" : "movie";
	var results = await search(title, requiredType, year || undefined);

	if ((!results || !results.length) && year) {
		results = await search(title, requiredType, undefined);
	}

	if (!results || !results.length) {
		bucket[key] = -1;
		saveSearchCache();
		return null;
	}

	var first = results[0] || {};
	var score = Number(first.score || 0);
	if (
		score < SEARCH_SCORE_THRESHOLD ||
		!first[requiredType] ||
		!first[requiredType].ids
	) {
		bucket[key] = -1;
		saveSearchCache();
		return null;
	}

	var traktId = Number(first[requiredType].ids.trakt || 0);
	if (!traktId) {
		bucket[key] = -1;
		saveSearchCache();
		return null;
	}

	bucket[key] = traktId;
	saveSearchCache();
	return { trakt: traktId };
}

var artworkCache = {};

async function fetchWithImages(path) {
	var response = await authedRequest("GET", path, {
		query: { extended: "images" },
	});
	if (response.statusCode === 404) return null;
	if (response.statusCode >= 400) {
		throw new Error(
			response.body.error_description ||
				response.body.error ||
				"Trakt image lookup failed with status " + response.statusCode,
		);
	}
	return response.body || null;
}

// Pictures for the now-playing hero: url/kind is the thumbnail (an episode's
// still, falling back to the show poster, or a movie's poster) and heroUrl the
// wide backdrop (the show's or movie's fanart, falling back to the still).
// Returns null when Trakt has none. Cached per Trakt item for the session, so a
// corrected match fetches its own.
async function getArtwork(mediaInfo) {
	var ids = await getTraktIds(mediaInfo);
	if (!ids || !ids.trakt) return null;

	var episode = mediaInfo.type === "episode";
	var key = episode
		? ["episode", ids.trakt, mediaInfo.season, mediaInfo.episode].join("|")
		: ["movie", ids.trakt].join("|");
	if (Object.prototype.hasOwnProperty.call(artworkCache, key)) {
		return artworkCache[key];
	}

	var artwork;
	if (episode) {
		var episodeBody = await fetchWithImages(
			"/shows/" + ids.trakt +
				"/seasons/" + Number(mediaInfo.season) +
				"/episodes/" + Number(mediaInfo.episode),
		);
		var still = imageUrlFromImages(episodeBody && episodeBody.images, "screenshot");
		var showBody = await fetchWithImages("/shows/" + ids.trakt);
		var showImages = showBody && showBody.images;
		artwork = {
			url: still || posterUrlFromImages(showImages),
			kind: still ? "still" : "poster",
			heroUrl: imageUrlFromImages(showImages, "fanart") || still,
			episodeTitle: String((episodeBody && episodeBody.title) || ""),
		};
	} else {
		var movieBody = await fetchWithImages("/movies/" + ids.trakt);
		var movieImages = movieBody && movieBody.images;
		artwork = {
			url: posterUrlFromImages(movieImages),
			kind: "poster",
			heroUrl: imageUrlFromImages(movieImages, "fanart"),
		};
	}
	if (!artwork.url && !artwork.heroUrl) artwork = null;

	artworkCache[key] = artwork;
	return artwork;
}

async function prepareScrobblePayload(mediaInfo) {
	var ids = await getTraktIds(mediaInfo);
	if (!ids) {
		return null;
	}

	if (mediaInfo.type === "movie") {
		return {
			movie: {
				ids: ids,
			},
		};
	}

	if (!mediaInfo.season || !mediaInfo.episode) {
		return null;
	}

	return {
		show: {
			ids: ids,
		},
		episode: {
			season: Number(mediaInfo.season),
			number: Number(mediaInfo.episode),
		},
	};
}

// Turns a scrobble payload into a /sync/history body stamped with watchedAt.
function historyPayload(payload, watchedAt) {
	if (payload.movie) {
		return {
			movies: [{ ids: payload.movie.ids, watched_at: watchedAt }],
		};
	}
	return {
		shows: [
			{
				ids: payload.show.ids,
				seasons: [
					{
						number: payload.episode.season,
						episodes: [
							{ number: payload.episode.number, watched_at: watchedAt },
						],
					},
				],
			},
		],
	};
}

function scrobbleHttpError(response, requestVerb, payload) {
	log(
		"Trakt scrobble HTTP " +
			response.statusCode +
			" verb=" +
			requestVerb +
			" payload=" +
			summarizeBody(payload) +
			" body=" +
			(response.rawBody || summarizeBody(response.body)),
	);
	var error = new Error(
		response.body.error_description ||
			response.body.error ||
			response.rawBody ||
			"Trakt scrobble failed with status " + response.statusCode,
	);
	error.statusCode = response.statusCode;
	error.responseBody = response.body;
	error.responseRawBody = response.rawBody;
	error.requestPayload = payload;
	error.scrobbleVerb = requestVerb;
	return error;
}

// The /scrobble endpoints always record "now". A replayed stop that counts as
// watched goes to /sync/history instead so Trakt keeps the original time.
async function addWatchedToHistory(payload, watchedAt, mediaInfo) {
	var body = historyPayload(payload, watchedAt);
	log(
		"Adding " +
			mediaIdentityLabel(mediaInfo) +
			" to Trakt history watched_at=" +
			watchedAt,
	);
	var response = await authedRequest("POST", "/sync/history", { body: body });

	if (response.statusCode >= 400) {
		throw scrobbleHttpError(response, "stop", body);
	}

	var added = (response.body && response.body.added) || {};
	if (!Number(added.movies || 0) && !Number(added.episodes || 0)) {
		return {
			ok: false,
			notFound: true,
			body: response.body,
		};
	}

	return {
		ok: true,
		verb: "stop",
		action: "scrobble",
		progress: payload.progress,
		watchedAt: watchedAt,
		body: response.body,
	};
}

async function scrobble(verb, mediaInfo, progress, options) {
	var watchedAt = options && options.watchedAt ? String(options.watchedAt) : "";
	if (!hasCredentials()) {
		return {
			ok: false,
			skip: true,
			reason: "missing-client-credentials",
		};
	}

	var payload;
	try {
		payload = await prepareScrobblePayload(mediaInfo);
	} catch (error) {
		if (isAuthRequiredError(error)) {
			return {
				ok: false,
				skip: true,
				reason: "auth-required",
			};
		}
		throw error;
	}
	if (!payload) {
		return {
			ok: false,
			skip: true,
			reason: "missing-trakt-match",
		};
	}

	payload.progress = Number(progress || 0);
	var requestVerb = normalizeScrobbleVerb(verb, payload.progress);

	if (requestVerb !== verb) {
		log(
			"Normalizing Trakt " +
				verb +
				" to " +
				requestVerb +
				" at " +
				payload.progress.toFixed(2) +
				"% for " +
				mediaIdentityLabel(mediaInfo),
		);
	}

	if (shouldSkipEarlyScrobble(requestVerb, payload.progress)) {
		log(
			"Skipping Trakt " +
				requestVerb +
				" below 1% progress for " +
				mediaIdentityLabel(mediaInfo) +
				" at " +
				payload.progress.toFixed(2) +
				"%",
		);
		return {
			ok: false,
			skip: true,
			reason: earlyScrobbleReason(requestVerb),
		};
	}
	var response;
	try {
		if (
			watchedAt &&
			requestVerb === "stop" &&
			payload.progress >= WATCHED_PROGRESS_THRESHOLD
		) {
			return await addWatchedToHistory(payload, watchedAt, mediaInfo);
		}
		response = await authedRequest(
			"POST",
			"/scrobble/" + requestVerb,
			{
				body: payload,
			},
		);
	} catch (error) {
		if (isAuthRequiredError(error)) {
			return {
				ok: false,
				skip: true,
				reason: "auth-required",
			};
		}
		throw error;
	}

	if (response.statusCode === 404) {
		return {
			ok: false,
			notFound: true,
			body: response.body,
		};
	}

	if (response.statusCode === 409) {
		return {
			ok: false,
			duplicate: true,
			body: response.body,
		};
	}

	if (response.statusCode >= 400) {
		throw scrobbleHttpError(response, requestVerb, payload);
	}

	return {
		ok: true,
		verb: requestVerb,
		action:
			response.body && response.body.action
				? String(response.body.action)
				: requestVerb,
		progress:
			response.body && isFinite(Number(response.body.progress))
				? Number(response.body.progress)
				: Number(progress || 0),
		body: response.body,
	};
}

function signOut() {
	clearToken();
	return getAuthStatus();
}

module.exports = {
	applyMatchOverride: applyMatchOverride,
	beginInteractiveAuth: beginInteractiveAuth,
	configure: configure,
	clearToken: clearToken,
	clearRecentHistoryCache: clearRecentHistoryCache,
	getAuthStatus: getAuthStatus,
	getRecentHistory: getRecentHistory,
	getTokenInfo: getTokenInfo,
	getViewerProfile: getViewerProfile,
	hasCredentials: hasCredentials,
	isAuthRequiredError: isAuthRequiredError,
	signOut: signOut,
	usingEmbeddedCredentials: usingEmbeddedCredentials,
	ensureAccessToken: ensureAccessToken,
	getTraktIds: getTraktIds,
	getArtwork: getArtwork,
	normalizeScrobbleVerb: normalizeScrobbleVerb,
	prepareScrobblePayload: prepareScrobblePayload,
	lookupCorrectionReference: lookupCorrectionReference,
	searchCorrectionCandidates: searchCorrectionCandidates,
	scrobble: scrobble,
	copyPendingAuthCode: copyPendingAuthCode,
	copyToClipboard: copyToClipboard,
	request: rawRequest,
};
