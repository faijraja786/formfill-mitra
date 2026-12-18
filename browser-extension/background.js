const MAX_PENDING_AGE_MS = 3 * 60 * 60 * 1000;

async function tryAutofill(tabId, url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return;
    const { ffmPendingAutofill: pending } = await chrome.storage.local.get("ffmPendingAutofill");
    if (!pending || !pending.createdAt || Date.now() - pending.createdAt > MAX_PENDING_AGE_MS) {
      if (pending) await chrome.storage.local.remove("ffmPendingAutofill");
      return;
    }
    // Never auto-inject on manual-only or unverified forms. Popup consent is
    // the only allowed exception for a deliberately unverified test attempt.
    if (pending.portalSupport === "manual_only" ||
        (pending.autofillVerifiedForDevice !== true && pending.allowUnverifiedAttempt !== true)) return;
    const target = new URL(pending.portalEntryUrl || pending.officialLink);
    const canonical = value => {
      const url = new URL(value);
      if (url.protocol !== "https:") throw new Error("HTTPS required");
      url.hash = "";
      url.searchParams.sort();
      return url.toString();
    };
    // Same-origin pages are not interchangeable: only the exact route that
    // was scanned and device-tested may receive applicant data.
    if (canonical(parsed.href) !== canonical(target.href)) return;
    const originPattern = parsed.origin + "/*";
    const granted = await chrome.permissions.contains({ origins: [originPattern] });
    if (!granted) return;
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["portal-autofill.js"]
    });
  } catch (_) {
    // Unsupported pages, inaccessible tabs, or denied permissions are no-ops.
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" && tab.url) {
    tryAutofill(tabId, tab.url);
  }
});
