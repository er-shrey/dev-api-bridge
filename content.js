// Reads the same `store-secure` cookie this app's own frontend uses to build its
// Authorization header, and reports it to the background script. This sidesteps
// trying to sniff the header off a redirected network request — the browser's
// own cross-origin-redirect credential stripping makes that unreliable to
// observe at all. (This cookie name/shape is app-specific — see README.)

(function () {
  function getCookie(name) {
    const prefix = name + "=";
    for (let part of document.cookie.split(";")) {
      part = part.trim();
      if (part.indexOf(prefix) === 0) return part.substring(prefix.length);
    }
    return null;
  }

  function extractBearerToken() {
    const raw = getCookie("store-secure");
    if (!raw) return null;
    try {
      const decoded = decodeURIComponent(raw);
      const parsed = JSON.parse(decoded);
      const accessToken = parsed?.session?.access_token;
      return accessToken ? `Bearer ${accessToken}` : null;
    } catch {
      return null;
    }
  }

  let lastSent = null;
  function report() {
    const token = extractBearerToken();
    if (token && token !== lastSent) {
      lastSent = token;
      chrome.runtime.sendMessage({
        type: "storeSecureToken",
        origin: location.origin,
        token,
      });
    }
  }

  report();
  setInterval(report, 5000);
})();
