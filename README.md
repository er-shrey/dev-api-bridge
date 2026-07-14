# API Local Forward

A Chrome extension that redirects specific API calls from a remote environment
(e.g. `dev2`) to a locally running backend, so you can test FE changes against
an in-progress local service without pushing to a shared environment first.

It works by installing `chrome.declarativeNetRequest` redirect rules — the
request's method and body are preserved (unlike a normal HTTP redirect), so
`POST`/`PATCH`/`PUT` calls with a JSON body work correctly.

![Popup showing an enabled rule with an auto-captured auth token](screenshots/popup-demo.png)

## Install (unpacked)

1. Go to `chrome://extensions`
2. Enable **Developer mode** (top-right toggle)
3. Click **Load unpacked** → select this folder
4. Pin the extension and click its icon to open the rule manager

## Adding a rule

Each rule has an **Original URL** (what the FE actually calls) and a **Local
URL** (your local service). Use `*` as a wildcard — every `*` on the original
side must have a matching `*` in the same position on the local side.

Example, forwarding a single order-detail GET call:

```
Original: https://api.example.com/v1/orders/*/summary
Local:    http://localhost:15007/v1/orders/*/summary
```

Toggle a rule off with its row checkbox, or use the header **Enabled** switch
to kill all forwarding at once (across every tab) without deleting your rules.

> A per-tab version of this toggle (off by default, auto-disabling on tab
> close/navigation) was tried and pulled back out — it turned out
> `declarativeNetRequest`'s `tabIds` condition only works on session-scoped
> rules, not the dynamic rules this extension uses, and reworking around that
> is deferred to a future version. For now, enabling is global, same as
> before.

## CORS, Authorization, and cookies don't survive the redirect

You'd expect a redirect to just change the destination and leave everything
else — method, body, headers — untouched. That's mostly true, but browsers
apply extra protections specifically on *cross-origin* redirects (like
`api.example.com` → `localhost`):

- **`Authorization` gets stripped.** Per the fetch spec, browsers strip
  `Authorization` on any cross-origin redirect to stop a malicious redirect
  from stealing credentials meant for the original domain — this shows up as
  a 401 even though your token is perfectly valid. **This extension fixes it**:
  a content script (`content.js`) runs on every page you visit and reads a
  cookie your app's own frontend uses to build its `Authorization` header
  (configured by cookie name in `content.js` — see the Notes section below),
  and reports the resulting `Bearer <token>` value to the background script.
  The background script re-adds it via a `declarativeNetRequest` `modifyHeaders`
  rule scoped to the *post-redirect* Local URL. This stays current
  automatically as long as you have any tab open where you're logged in — no
  copy-pasting. The **Auth** column shows `✓ <token>` once captured, or
  `— none yet` if no logged-in page has been seen yet. Double-click it to pin
  a specific token manually instead (useful for testing with a token from a
  different user/role) — clear it to go back to auto-capture.

- **`Origin` gets rewritten to `null` — and this extension can't fix it.**
  Browsers also rewrite `Origin` to `null` on the post-redirect request. We
  initially tried rewriting it back via the same `modifyHeaders` rule used for
  Authorization, but that doesn't work: **Chrome's CORS check doesn't re-read
  the wire-level `Origin` header** — it validates the response's
  `Access-Control-Allow-Origin` against an internal, immutable notion of the
  request's origin that gets fixed to the opaque value `null` at redirect time.
  Rewriting the header changes what the *server* sees, so the server can
  confidently echo back a real origin — but the *browser* still compares
  against `null` and rejects any non-`null` match. Confirmed by the exact
  Chrome error:
  > `Access to XMLHttpRequest ... has been blocked by CORS policy: The
  > 'Access-Control-Allow-Origin' header has a value 'http://localhost:4200'
  > that is not equal to the supplied origin.`

  **The only real fix is server-side**: respond with
  `Access-Control-Allow-Origin: null` when the incoming `Origin` is `null` —
  `null` is a legitimate, spec-defined ACAO value for exactly this opaque-origin
  case. If your local server does exact-match origin checking (rather than a
  wildcard `*`), add the literal string `null` to its allowed-origins list —
  **for your local run only**, e.g. via an environment-specific override, not
  by editing shared/checked-in config (allowing `null` broadly there would be
  a real security regression for a shared environment, since untrusted
  contexts like sandboxed iframes also present `Origin: null`). For example,
  with a Spring Boot backend:

  ```bash
  ./gradlew bootRun --args="--cors.allowed-origins=http://localhost:3000,http://localhost:4200,null"
  ```

- **Cookies don't follow.** The browser attaches cookies based on the
  request's *destination* domain, so a cookie scoped to `api.example.com`
  is never in `localhost`'s cookie jar and won't be sent, redirect or not.
  Each rule has a **🍪 Sync** button that copies matching cookies from the
  Original domain onto the Local domain (via `chrome.cookies`); this also runs
  automatically once a minute for every enabled rule so short-lived session
  cookies stay fresh.

`http://localhost` is exempt from Chrome's mixed-content blocking, so an
HTTPS remote page calling an HTTP localhost service is fine regardless of the
above.

## Notes

- Rules are stored in `chrome.storage.local`, so they persist across browser
  restarts but are local to the machine/profile you installed this on.
- This is a developer tool for local use — it requests `<all_urls>` host
  permission (for redirects to any domain you configure) and injects a content
  script on every page (to read the auth cookie). Don't publish it to the
  Chrome Web Store as-is.
- `content.js` reads a cookie named `store-secure` and expects it to be a
  URI-encoded JSON blob shaped like `{ session: { access_token: "..." } }`,
  building `Authorization: Bearer <access_token>` from it — this matches one
  specific app's auth convention. If you reuse this extension against a
  different app, update the cookie name and parsing logic in `content.js` to
  match how *that* app stores its token (or just skip auto-capture and pin a
  token manually per rule instead).
