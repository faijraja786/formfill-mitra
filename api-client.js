import { auth } from "./firebase-init.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";

export const API_BASE = "https://form-fill-mitra-api-oregon.onrender.com";

async function waitForAuthenticatedUser(timeoutMs = 12000) {
  if (auth.currentUser) return auth.currentUser;
  return new Promise(resolve => {
    let unsubscribe = () => {};
    let settled = false;
    const finish = user => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(user || null);
    };
    const timer = setTimeout(() => finish(auth.currentUser), timeoutMs);
    unsubscribe = onAuthStateChanged(auth, finish, () => finish(null));
    // Firebase may deliver its initial state before the unsubscribe function
    // has been assigned; clean up after assignment in that case.
    if (settled) unsubscribe();
  });
}

export async function apiRequest(path, options = {}) {
  const user = auth.currentUser || await waitForAuthenticatedUser();
  if (!user) throw new Error("Your sign-in session could not be confirmed. Please sign in again and retry.");
  const token = await user.getIdToken();
  const headers = new Headers(options.headers || {});
  headers.set("Authorization", "Bearer " + token);
  if (options.body && !(options.body instanceof FormData)) headers.set("Content-Type", "application/json");

  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 45000);
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener("abort", () => controller.abort(), { once: true });
  }
  try {
    const response = await fetch(API_BASE + path, { ...options, headers, signal: controller.signal });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "The request could not be completed.");
    return payload;
  } catch (error) {
    if (timedOut) throw new Error("The server took too long to respond. Your details are still on this device; please retry.");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export async function bootstrapProfile(role, name = "") {
  return apiRequest("/api/profile/bootstrap", {
    method: "POST",
    body: JSON.stringify({ role, name })
  });
}
