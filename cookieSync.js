// Mirrors cookies from a rule's Original domain onto its Local domain, so a
// redirected request (which the browser still scopes cookies to by *destination*
// domain) shows up locally carrying the same cookies it would have on the
// original domain. Real cookies can't be "forwarded" through a redirect the way
// headers/body are — the browser looks up its cookie jar for the new
// destination — so this actively copies matching cookie values over instead.

function extractOrigin(pattern) {
  const match = pattern.match(/^(https?:\/\/[^/*]+)/);
  return match ? match[1] : null;
}

async function syncCookiesForRule(rule) {
  const originalOrigin = extractOrigin(rule.original);
  const localOrigin = extractOrigin(rule.local);
  if (!originalOrigin || !localOrigin) {
    throw new Error("Could not determine a domain from the Original/Local URL.");
  }

  const originalHost = new URL(originalOrigin).hostname;
  const localIsHttps = localOrigin.startsWith("https://");

  const cookies = await chrome.cookies.getAll({ domain: originalHost });

  let synced = 0;
  for (const cookie of cookies) {
    // SameSite=None cookies require Secure, which the http://localhost target
    // can't satisfy — relax to Lax so the browser will still accept them.
    const sameSite =
      cookie.sameSite === "no_restriction" && !localIsHttps ? "lax" : cookie.sameSite;

    await chrome.cookies.set({
      url: `${localOrigin}${cookie.path || "/"}`,
      name: cookie.name,
      value: cookie.value,
      path: cookie.path,
      secure: localIsHttps ? cookie.secure : false,
      httpOnly: cookie.httpOnly,
      sameSite,
      expirationDate: cookie.expirationDate,
    });
    synced += 1;
  }

  return { synced, originalHost, localOrigin };
}

if (typeof module !== "undefined") {
  module.exports = { extractOrigin, syncCookiesForRule };
}
