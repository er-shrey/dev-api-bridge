// Converts stored rules into chrome.declarativeNetRequest dynamic redirect rules.
// A rule's "original"/"local" URLs may contain `*` wildcards; each `*` becomes a
// regex capture group, carried over positionally into the redirect target so the
// request method + body are preserved (this is a network-layer redirect, not an
// HTTP 3xx response that browsers/XHR would otherwise re-issue as GET).

importScripts("cookieSync.js");

const RESOURCE_TYPES = ["xmlhttprequest", "other"];
const COOKIE_SYNC_ALARM = "cookie-sync";
// Redirect rule ids and auth-header rule ids share one dynamic-rules array,
// so they're kept in disjoint ranges to avoid id collisions.
const AUTH_RULE_ID_OFFSET = 10000;

function escapeRegexLiteral(text) {
  return text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
}

// "https://api.dev2.example.com/foo/*/bar" -> { regexFilter, groupCount }
function wildcardToRegexFilter(pattern) {
  const parts = pattern.split("*");
  const groupCount = parts.length - 1;
  const regexFilter = "^" + parts.map(escapeRegexLiteral).join("(.*)") + "$";
  return { regexFilter, groupCount };
}

// "http://localhost:15007/foo/*/bar" + groupCount -> "http://localhost:15007/foo/\1/bar"
function wildcardToSubstitution(pattern, groupCount) {
  let i = 0;
  return pattern.replace(/\*/g, () => {
    i += 1;
    if (i > groupCount) {
      throw new Error(
        "Local URL has more `*` wildcards than the Original URL — every wildcard on the local side must have a matching one on the original side."
      );
    }
    return `\\${i}`;
  });
}

function buildRedirectRule(rule, id) {
  const { regexFilter, groupCount } = wildcardToRegexFilter(rule.original);
  const regexSubstitution = wildcardToSubstitution(rule.local, groupCount);

  return {
    id,
    priority: 1,
    action: {
      type: "redirect",
      redirect: { regexSubstitution },
    },
    condition: {
      regexFilter,
      resourceTypes: RESOURCE_TYPES,
    },
  };
}

// Browsers strip `Authorization` when a request is redirected cross-origin
// (credential-leak protection) — so the redirect rule above never gets a
// usable Authorization header to the local server. This rule matches the
// *post-redirect* local URL and re-adds it from whatever content.js last
// captured off the page's `store-secure` cookie, or a manual override.
//
// Note: we deliberately do NOT try to rewrite `Origin` back to the real page
// origin here. Chrome also forces `Origin: null` on this same redirect, but
// unlike Authorization, Chrome's CORS check doesn't re-read the wire header —
// it validates the response's Access-Control-Allow-Origin against an internal,
// immutable "this redirect made the origin opaque" state that's fixed at
// redirect time. Rewriting the header changes what the *server* sees (so it
// can echo back a real origin), but the *browser* still compares against
// `null` and rejects any non-null match — confirmed by the exact browser
// error: "'Access-Control-Allow-Origin' header has a value 'http://localhost:4200'
// that is not equal to the supplied origin." The only working fix is on the
// server side: respond with `Access-Control-Allow-Origin: null` when the
// incoming Origin is `null` (see README's CORS section for the local override).
function buildAuthHeaderRule(rule, headerValue, id) {
  const { regexFilter } = wildcardToRegexFilter(rule.local);
  return {
    id,
    priority: 1,
    action: {
      type: "modifyHeaders",
      requestHeaders: [{ header: "Authorization", operation: "set", value: headerValue }],
    },
    condition: {
      regexFilter,
      resourceTypes: RESOURCE_TYPES,
    },
  };
}

// syncRules() does a read-then-write against declarativeNetRequest
// (getDynamicRules -> compute -> updateDynamicRules), but it's triggered from
// several independent listeners (rule edits, the master toggle, a freshly
// captured auth token). Without serializing those, two overlapping calls can
// race: the second commits its update based on a snapshot taken before the
// first one's write landed, silently reverting it. Routing every call through
// this queue guarantees they run one at a time, each seeing the previous
// call's result.
let syncQueue = Promise.resolve();
function queueSyncRules() {
  syncQueue = syncQueue.then(() => syncRules()).catch((err) => console.error("syncRules failed:", err));
  return syncQueue;
}

async function syncRules() {
  const { masterEnabled = true, rules = [], capturedAuthToken = "" } =
    await chrome.storage.local.get(["masterEnabled", "rules", "capturedAuthToken"]);

  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existing.map((r) => r.id);

  const errors = {};
  const addRules = [];

  if (masterEnabled) {
    rules.forEach((rule, index) => {
      if (!rule.enabled || !rule.original || !rule.local) return;
      const id = index + 1;
      try {
        addRules.push(buildRedirectRule(rule, id));
      } catch (err) {
        errors[rule.id] = err.message;
      }

      const headerValue = rule.authHeader || capturedAuthToken;
      if (headerValue) {
        try {
          addRules.push(buildAuthHeaderRule(rule, headerValue, AUTH_RULE_ID_OFFSET + index + 1));
        } catch (err) {
          errors[rule.id] = errors[rule.id] || err.message;
        }
      }
    });
  }

  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds,
      addRules,
    });
  } catch (err) {
    // Surface a rejected rule (e.g. bad regex) against every enabled rule this pass,
    // since updateDynamicRules is all-or-nothing per call.
    rules.forEach((rule) => {
      if (rule.enabled) errors[rule.id] = errors[rule.id] || err.message;
    });
  }

  await chrome.storage.local.set({ ruleErrors: errors });
}

// content.js reports the live token straight off the page's `store-secure`
// cookie — the same source the app's own frontend code reads to build its
// Authorization header — whenever it changes, so buildAuthHeaderRule() above
// always has a fresh value without the user manually copy-pasting one.
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== "storeSecureToken" || !message.token) return;
  chrome.storage.local.get(["capturedAuthToken"]).then(({ capturedAuthToken }) => {
    if (capturedAuthToken === message.token) return; // unchanged, skip a rebuild
    chrome.storage.local.set({
      capturedAuthToken: message.token,
      capturedAuthTokenOrigin: message.origin,
    });
  });
});

async function syncAllCookies() {
  const { masterEnabled = true, rules = [] } = await chrome.storage.local.get([
    "masterEnabled",
    "rules",
  ]);
  if (!masterEnabled) return;

  const cookieErrors = {};
  for (const rule of rules) {
    if (!rule.enabled || !rule.original || !rule.local) continue;
    try {
      await syncCookiesForRule(rule);
    } catch (err) {
      cookieErrors[rule.id] = err.message;
    }
  }
  await chrome.storage.local.set({ cookieSyncErrors: cookieErrors });
}

chrome.runtime.onInstalled.addListener(() => {
  queueSyncRules();
  syncAllCookies();
  chrome.alarms.create(COOKIE_SYNC_ALARM, { periodInMinutes: 1 });
});
chrome.runtime.onStartup.addListener(() => {
  queueSyncRules();
  syncAllCookies();
  chrome.alarms.create(COOKIE_SYNC_ALARM, { periodInMinutes: 1 });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === COOKIE_SYNC_ALARM) syncAllCookies();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.rules || changes.masterEnabled) {
    queueSyncRules();
    syncAllCookies();
  } else if (changes.capturedAuthToken) {
    queueSyncRules();
  }
});
