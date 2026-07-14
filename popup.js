const masterEnabledEl = document.getElementById("masterEnabled");
const rulesBodyEl = document.getElementById("rulesBody");
const addFormEl = document.getElementById("addForm");
const newNameEl = document.getElementById("newName");
const newOriginalEl = document.getElementById("newOriginal");
const newLocalEl = document.getElementById("newLocal");

function nextId(rules) {
  return rules.reduce((max, r) => Math.max(max, r.id), 0) + 1;
}

async function getState() {
  const {
    masterEnabled = true,
    rules = [],
    ruleErrors = {},
    cookieSyncErrors = {},
    capturedAuthToken = "",
    capturedAuthTokenOrigin = "",
  } = await chrome.storage.local.get([
    "masterEnabled",
    "rules",
    "ruleErrors",
    "cookieSyncErrors",
    "capturedAuthToken",
    "capturedAuthTokenOrigin",
  ]);
  return {
    masterEnabled,
    rules,
    ruleErrors,
    cookieSyncErrors,
    capturedAuthToken,
    capturedAuthTokenOrigin,
  };
}

function truncateToken(value, len = 18) {
  return value.length > len ? `${value.slice(0, len)}…` : value;
}

function renderRow(rule, error, cookieError, capturedValue, capturedOrigin) {
  const tr = document.createElement("tr");

  const onTd = document.createElement("td");
  const onCheckbox = document.createElement("input");
  onCheckbox.type = "checkbox";
  onCheckbox.checked = rule.enabled;
  onCheckbox.addEventListener("change", () => updateRule(rule.id, { enabled: onCheckbox.checked }));
  onTd.appendChild(onCheckbox);
  tr.appendChild(onTd);

  const nameTd = document.createElement("td");
  nameTd.textContent = rule.name || "";
  nameTd.title = "Double-click to edit";
  nameTd.addEventListener("dblclick", () => editCell(nameTd, rule.id, "name"));
  tr.appendChild(nameTd);

  const originalTd = document.createElement("td");
  originalTd.textContent = rule.original;
  originalTd.className = "url-cell";
  originalTd.title = "Double-click to edit";
  originalTd.addEventListener("dblclick", () => editCell(originalTd, rule.id, "original"));
  tr.appendChild(originalTd);

  const localTd = document.createElement("td");
  localTd.textContent = rule.local;
  localTd.className = "url-cell";
  localTd.title = "Double-click to edit";
  localTd.addEventListener("dblclick", () => editCell(localTd, rule.id, "local"));
  tr.appendChild(localTd);

  const authTd = document.createElement("td");
  authTd.className = "auth-cell";
  authTd.title = "Double-click to pin a token manually; clear it to go back to auto-capture";
  if (rule.authHeader) {
    authTd.textContent = `📌 ${truncateToken(rule.authHeader)}`;
    authTd.title += ` — pinned: ${rule.authHeader}`;
  } else if (capturedValue) {
    authTd.textContent = `✓ ${truncateToken(capturedValue)}`;
    authTd.title += ` — auto-captured from ${capturedOrigin}: ${capturedValue}`;
  } else {
    authTd.textContent = "— none yet";
    authTd.title +=
      " — visit a page where you're logged in (has a store-secure cookie) so it can be captured";
    authTd.className += " auth-empty";
  }
  authTd.addEventListener("dblclick", () =>
    editCell(authTd, rule.id, "authHeader", rule.authHeader || "")
  );
  tr.appendChild(authTd);

  const actionsTd = document.createElement("td");
  actionsTd.className = "actions-cell";

  const syncBtn = document.createElement("button");
  syncBtn.textContent = "🍪 Sync";
  syncBtn.className = "sync-btn";
  syncBtn.title = "Copy cookies from the Original domain onto the Local domain";
  syncBtn.addEventListener("click", () => syncCookies(rule, syncBtn));
  actionsTd.appendChild(syncBtn);

  const deleteBtn = document.createElement("button");
  deleteBtn.textContent = "×";
  deleteBtn.className = "delete-btn";
  deleteBtn.addEventListener("click", () => deleteRule(rule.id));
  actionsTd.appendChild(deleteBtn);
  tr.appendChild(actionsTd);

  rulesBodyEl.appendChild(tr);

  if (error || cookieError) {
    const errTr = document.createElement("tr");
    const errTd = document.createElement("td");
    errTd.colSpan = 6;
    errTd.className = "error-cell";
    errTd.textContent = [error, cookieError && `Cookie sync: ${cookieError}`]
      .filter(Boolean)
      .join(" — ");
    errTr.appendChild(errTd);
    rulesBodyEl.appendChild(errTr);
  }
}

async function syncCookies(rule, buttonEl) {
  const originalLabel = buttonEl.textContent;
  buttonEl.disabled = true;
  buttonEl.textContent = "Syncing…";
  try {
    const { synced } = await syncCookiesForRule(rule);
    buttonEl.textContent = `✓ ${synced} synced`;
  } catch (err) {
    buttonEl.textContent = "✗ failed";
    console.error(err);
  } finally {
    setTimeout(() => {
      buttonEl.textContent = originalLabel;
      buttonEl.disabled = false;
    }, 1500);
  }
}

function editCell(td, ruleId, field, rawValue) {
  const currentValue = rawValue !== undefined ? rawValue : td.textContent;
  const input = document.createElement("input");
  input.type = "text";
  input.value = currentValue;
  if (field === "authHeader") {
    input.placeholder = "Bearer eyJ… (leave blank to auto-capture)";
  }
  td.textContent = "";
  td.appendChild(input);
  input.focus();

  const commit = () => updateRule(ruleId, { [field]: input.value });
  input.addEventListener("blur", commit);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") input.blur();
  });
}

async function render() {
  const { masterEnabled, rules, ruleErrors, cookieSyncErrors, capturedAuthToken, capturedAuthTokenOrigin } =
    await getState();
  masterEnabledEl.checked = masterEnabled;
  rulesBodyEl.textContent = "";
  rules.forEach((rule) =>
    renderRow(
      rule,
      ruleErrors[rule.id],
      cookieSyncErrors[rule.id],
      capturedAuthToken,
      capturedAuthTokenOrigin
    )
  );
}

async function updateRule(id, patch) {
  const { rules } = await getState();
  const next = rules.map((r) => (r.id === id ? { ...r, ...patch } : r));
  await chrome.storage.local.set({ rules: next });
  render();
}

async function deleteRule(id) {
  const { rules } = await getState();
  const next = rules.filter((r) => r.id !== id);
  await chrome.storage.local.set({ rules: next });
  render();
}

masterEnabledEl.addEventListener("change", async () => {
  await chrome.storage.local.set({ masterEnabled: masterEnabledEl.checked });
  render();
});

addFormEl.addEventListener("submit", async (e) => {
  e.preventDefault();
  const { rules } = await getState();
  const rule = {
    id: nextId(rules),
    name: newNameEl.value.trim(),
    original: newOriginalEl.value.trim(),
    local: newLocalEl.value.trim(),
    enabled: true,
  };
  await chrome.storage.local.set({ rules: [...rules, rule] });
  addFormEl.reset();
  render();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (
    area === "local" &&
    (changes.rules ||
      changes.ruleErrors ||
      changes.cookieSyncErrors ||
      changes.capturedAuthToken ||
      changes.masterEnabled)
  ) {
    render();
  }
});

render();
