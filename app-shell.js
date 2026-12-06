/* Shared authenticated application shell for internal FormFill Mitra pages. */
async function loadAccountSummary(account, user, isAdmin) {
  const appCount = account.querySelector("#ffm-account-app-count");
  const docCount = account.querySelector("#ffm-account-doc-count");
  const docList = account.querySelector("#ffm-account-docnames");
  const setText = (node, value) => { if (node) node.textContent = String(value); };
  const documentLabels = {
    aadhaar_card:"Aadhaar Card", pan_card:"PAN Card", voter_id:"Voter ID", passport:"Passport",
    driving_license:"Driving Licence", birth_certificate:"Birth Certificate", domicile_certificate:"Domicile Certificate",
    ration_card:"Ration Card", bank_passbook:"Bank Passbook / Account Proof", disability_certificate:"Disability Certificate",
    identity_proof:"Identity Proof", address_proof:"Address Proof", photograph:"Photograph", signature:"Signature",
    education:"Education Document", caste_certificate:"Caste Certificate", income_proof:"Income Supporting Document", other:"Other Document"
  };
  try {
    const [{ apiRequest }] = await Promise.all([import("./api-client.js")]);
    if (isAdmin) {
      const data = await apiRequest("/api/forms");
      setText(appCount, (data.forms || []).length);
      if (appCount && appCount.nextElementSibling) appCount.nextElementSibling.textContent = "Managed forms";
    } else {
      const data = await apiRequest("/api/applications");
      setText(appCount, (data.applications || []).length);
    }
  } catch (error) {
    setText(appCount, "—");
    console.warn("Account application summary unavailable:", error);
  }
  try {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("FormFillMitraDB", 1);
      request.onupgradeneeded = event => {
        if (!event.target.result.objectStoreNames.contains("documents")) event.target.result.createObjectStore("documents", { keyPath: "id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const docs = await new Promise((resolve, reject) => {
      const tx = db.transaction("documents", "readonly");
      const request = tx.objectStore("documents").getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
      tx.oncomplete = () => db.close();
    });
    const mine = docs.filter(doc => doc.ownerUid === user.uid && String(doc.id || "").startsWith("vault_"));
    setText(docCount, mine.length);
    docList.replaceChildren();
    if (!mine.length) {
      const item = document.createElement("li");
      item.textContent = "No documents saved in this browser yet.";
      docList.appendChild(item);
    } else {
      mine.sort((a,b) => String(b.createdAt || "").localeCompare(String(a.createdAt || ""))).slice(0,8).forEach(doc => {
        const item = document.createElement("li");
        const type = documentLabels[doc.documentKey] || "Supporting Document";
        item.textContent = type + " — " + (doc.name || "Untitled file");
        docList.appendChild(item);
      });
      if (mine.length > 8) {
        const more = document.createElement("li");
        more.textContent = "and " + (mine.length - 8) + " more…";
        docList.appendChild(more);
      }
    }
  } catch (error) {
    setText(docCount, "—");
    docList.replaceChildren();
    const item = document.createElement("li");
    item.textContent = "Document list is unavailable in this browser.";
    docList.appendChild(item);
    console.warn("Account document summary unavailable:", error);
  }
}


(async function () {
  const page = location.pathname.split("/").pop() || "index.html";
  if (document.body.dataset.ffmShell === "ready") return;

  document.documentElement.style.visibility = "hidden";

  const clearLocalSession = () => {
    ["isLoggedIn", "loginType", "ffm_admin_user"].forEach(key => localStorage.removeItem(key));
  };
  const savedRole = (localStorage.getItem("loginType") || "personal").toLowerCase();
  const loginPage = savedRole === "professional" ? "professional-login.html" : "personal-login.html";
  const redirect = (url) => location.replace(url);

  try {
    const [{ auth }, { onAuthStateChanged, signOut }, { apiRequest, bootstrapProfile }] = await Promise.all([
      import("./firebase-init.js"),
      import("https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js"),
      import("./api-client.js")
    ]);
    const user = await new Promise(resolve => {
      const unsubscribe = onAuthStateChanged(auth, value => {
        unsubscribe();
        resolve(value);
      }, () => resolve(null));
    });

    if (!user || user.emailVerified !== true) {
      if (user) await signOut(auth).catch(() => {});
      clearLocalSession();
      redirect(loginPage);
      return;
    }

    let profile;
    try {
      try {
        profile = (await apiRequest("/api/me")).profile;
      } catch (error) {
        if (!String(error.message || "").includes("Complete account setup")) throw error;
        profile = (await bootstrapProfile(savedRole, user.displayName || "")).profile;
      }
    } catch (error) {
      console.error("Workspace profile verification failed:", error);
      clearLocalSession();
      redirect(loginPage);
      return;
    }
    const role = String(profile && profile.role || "").toLowerCase();
    if (!["admin", "professional", "personal", "staff"].includes(role) || profile.status === "disabled") {
      await signOut(auth).catch(() => {});
      clearLocalSession();
      redirect(loginPage);
      return;
    }
    const isAdmin = role === "admin";
    const adminOnly = new Set(["ai-assistant.html", "staff-management.html", "task-management.html"]);
    const personalOnly = new Set(["profile.html"]);
    if (page === "form-catalog.html" && role === "admin") { redirect("form-management.html"); return; }
    if (page === "subscription.html" && role === "admin") { redirect("subscription-management.html"); return; }

    if (adminOnly.has(page) && role !== "admin") {
      redirect(role === "professional" ? "professional-dashboard.html" : "personal-dashboard.html");
      return;
    }
    if (personalOnly.has(page) && role !== "personal") {
      redirect(role === "professional" ? "professional-dashboard.html" : "admin-panel.html");
      return;
    }

    localStorage.setItem("isLoggedIn", "true");
    localStorage.setItem("loginType", role);
    if (isAdmin) localStorage.setItem("ffm_admin_user", "Admin");
    else localStorage.removeItem("ffm_admin_user");

    const dashboard = role === "admin" ? "admin-panel.html" : role === "professional" ? "professional-dashboard.html" : "personal-dashboard.html";
    const links = role === "admin"
      ? [["Dashboard","admin-panel.html"],["Form Management","form-management.html"],["Subscription & Payment","subscription-management.html"],["Staff Management","staff-management.html"],["Task Management","task-management.html"],["Activity Monitoring","activity-monitoring.html"],["AI Assistant","ai-assistant.html"]]
      : role === "professional"
        ? [["Dashboard","professional-dashboard.html"],["Applications","my-applications.html"],["Activity Monitoring","activity-monitoring.html"],["Browse Forms","form-catalog.html"],["Subscription","subscription.html"]]
        : [["Dashboard","personal-dashboard.html"],["My Applications","my-applications.html"],["My Documents","document-vault.html"],["My Profile","profile.html"],["Browse Forms","form-catalog.html"],["Subscription","subscription.html"]];

    const header = document.querySelector("header") || (() => {
      const node = document.createElement("header");
      document.body.prepend(node);
      return node;
    })();
    const pageTitle = document.createElement("div");
    pageTitle.className = "ffm-shell-page-title";
    while (header.firstChild) pageTitle.appendChild(header.firstChild);
    pageTitle.querySelectorAll(".logo,.brand,button,a,.logout-btn,.profile-name,.user-name").forEach(node => node.remove());
    pageTitle.querySelectorAll("strong").forEach(node => { if (/formfill\s*mitra/i.test(node.textContent || "")) node.remove(); });
    pageTitle.querySelectorAll("h1,h2").forEach(node => { if (/formfill\s*mitra/i.test(node.textContent || "")) node.remove(); });
    if (!pageTitle.textContent.trim()) pageTitle.textContent = document.title.replace(/formfill\s*mitra/ig, "").replace(/[|–—-]/g, " ").trim() || "Workspace";

    const toggle = document.createElement("button");
    toggle.className = "ffm-shell-toggle";
    toggle.type = "button";
    toggle.innerHTML = '<span class="ffm-menu-bars" aria-hidden="true"><i></i><i></i></span>';
    toggle.setAttribute("aria-label", "Open navigation menu");
    toggle.setAttribute("aria-expanded", "false");

    header.classList.add("ffm-shell-header");
    const headerLogout = document.createElement("button");
    headerLogout.type = "button";
    headerLogout.className = "ffm-header-logout";
    headerLogout.textContent = "Logout";
    headerLogout.addEventListener("click", async () => {
      if (!confirm("Log out of Form Fill Mitra?")) return;
      headerLogout.disabled = true;
      headerLogout.textContent = "Signing out…";
      try {
        await signOut(auth);
        clearLocalSession();
        redirect(loginPage);
      } catch (error) {
        console.error("Sign-out failed:", error);
        headerLogout.disabled = false;
        headerLogout.textContent = "Logout";
        alert("We could not sign you out. Please try again.");
      }
    });
    header.replaceChildren(toggle, pageTitle, headerLogout);

    const backdrop = document.createElement("div");
    backdrop.className = "ffm-shell-backdrop";
    const drawer = document.createElement("aside");
    drawer.className = "ffm-shell-drawer";
    drawer.setAttribute("aria-label", "Main navigation");

    const heading = document.createElement("div");
    heading.className = "ffm-shell-drawer-head";
    heading.innerHTML = '<strong>Navigation</strong><button type="button" aria-label="Close menu">×</button>';
    drawer.appendChild(heading);

    const nav = document.createElement("nav");
    nav.className = "ffm-shell-nav";
    links.forEach(([label, url]) => {
      const link = document.createElement("a");
      link.href = url;
      link.textContent = label;
      if (url === page) link.classList.add("active");
      nav.appendChild(link);
    });
    drawer.appendChild(nav);

    const account = document.createElement("section");
    account.className = "ffm-shell-account";
    account.innerHTML = '<div class="ffm-shell-account-title">Account</div><strong class="ffm-account-name"></strong><small class="ffm-account-email"></small><div class="ffm-account-stats" aria-live="polite"><div><b id="ffm-account-app-count">—</b><span>Applications</span></div><div><b id="ffm-account-doc-count">—</b><span>Saved documents</span></div></div><div class="ffm-account-docnames"><span class="ffm-account-subtitle">Your saved documents</span><ul id="ffm-account-docnames"><li>Loading document list…</li></ul></div>';
    account.querySelector(".ffm-account-name").textContent = user.displayName || profile.displayName || "Signed-in account";
    account.querySelector(".ffm-account-email").textContent = user.email || "Email hidden";
    if (!isAdmin) {
      const documents = document.createElement("a");
      documents.href = "document-vault.html";
      documents.className = "ffm-shell-account-docs";
      documents.textContent = "Manage My Documents";
      account.appendChild(documents);
    }
    const logout = document.createElement("button");
    logout.type = "button";
    logout.className = "ffm-account-logout";
    logout.textContent = "Log out";
    logout.addEventListener("click", async () => {
      if (!confirm("Log out of Form Fill Mitra?")) return;
      logout.disabled = true;
      logout.textContent = "Signing out…";
      try {
        await signOut(auth);
        clearLocalSession();
        redirect(loginPage);
      } catch (error) {
        console.error("Sign-out failed:", error);
        logout.disabled = false;
        logout.textContent = "Log out";
        alert("We could not sign you out. Please try again.");
      }
    });
    account.appendChild(logout);
    drawer.appendChild(account);
    loadAccountSummary(account, user, isAdmin);
    document.body.append(backdrop, drawer);

    const close = () => {
      drawer.classList.remove("open");
      backdrop.classList.remove("open");
      toggle.setAttribute("aria-expanded", "false");
      document.body.style.overflow = "";
    };
    const open = () => {
      drawer.classList.add("open");
      backdrop.classList.add("open");
      toggle.setAttribute("aria-expanded", "true");
      document.body.style.overflow = "hidden";
    };
    toggle.addEventListener("click", open);
    backdrop.addEventListener("click", close);
    heading.querySelector("button").addEventListener("click", close);
    drawer.querySelectorAll("a").forEach(link => link.addEventListener("click", close));
    document.addEventListener("keydown", event => { if (event.key === "Escape") close(); });

    const style = document.createElement("style");
    style.textContent = `
      .ffm-shell-header{display:grid!important;grid-template-columns:48px minmax(0,1fr) auto!important;align-items:center!important;gap:16px!important;min-height:72px!important;padding:12px clamp(16px,4vw,42px)!important;background:#fff!important;border-bottom:1px solid #e2e8f0!important;box-shadow:0 3px 18px rgba(25,72,130,.06)!important}
      .ffm-shell-toggle{grid-column:1;grid-row:1;width:44px;height:44px;border:1px solid #34F6F2;border-radius:50%;background:#78E3FD;color:#000;cursor:pointer;display:flex;align-items:center;justify-content:center}.ffm-menu-bars{display:flex;flex-direction:column;gap:6px;width:19px}.ffm-menu-bars i{display:block;width:19px;height:2px;border-radius:2px;background:#000}
      .ffm-shell-page-title{grid-column:2;grid-row:1;min-width:0}
      .ffm-shell-page-title h1,.ffm-shell-page-title h2{margin:0}.ffm-shell-page-title p{margin:0;color:#64748b;font-size:13px}
      .ffm-shell-brand{display:none!important}
      .ffm-shell-brand span{color:#0284c7}
      .ffm-header-logout{grid-column:3;grid-row:1;min-height:40px;padding:8px 15px;border:1px solid #dc2626;border-radius:9px;background:#dc2626;color:#fff;font-size:14px;font-weight:750;cursor:pointer}
      .ffm-header-logout:hover{background:#b91c1c}
      .ffm-header-logout:disabled{opacity:.65;cursor:wait}
      .ffm-shell-backdrop{position:fixed;z-index:90;inset:0;background:rgba(15,35,65,.34);opacity:0;visibility:hidden;transition:.2s}
      .ffm-shell-backdrop.open{opacity:1;visibility:visible}
      .ffm-shell-drawer{position:fixed;z-index:91;inset:0 auto 0 0;width:min(340px,90vw);padding:20px;background:#fff;box-shadow:12px 0 35px rgba(20,55,100,.16);transform:translateX(-105%);transition:transform .22s ease;display:flex;flex-direction:column;overflow-y:auto;overscroll-behavior:contain}
      .ffm-shell-drawer.open{transform:translateX(0)}
      .ffm-shell-drawer-head{display:flex;align-items:center;justify-content:space-between;padding-bottom:18px;border-bottom:1px solid #e7eef8}
      .ffm-shell-drawer-head button{width:36px;height:36px;border:0;border-radius:9px;background:#f1f5fb;color:#526783;font-size:24px;cursor:pointer}
      .ffm-shell-nav{display:grid;gap:6px;padding-top:18px}
      .ffm-shell-nav a{padding:12px;border-radius:10px;text-decoration:none;color:#091e5a;font-weight:700}
      .ffm-shell-nav a:hover,.ffm-shell-nav a.active{background:#eff6ff;color:#0284c7}
      .ffm-shell-account{margin-top:18px;padding:15px;border:1px solid #d9e3d7;border-radius:14px;background:#eff6ff;display:grid;gap:7px;overflow-wrap:anywhere}
      .ffm-shell-account-title{font-size:10px;font-weight:850;letter-spacing:1.2px;text-transform:uppercase;color:#091e5a}
      .ffm-shell-account strong{font-size:14px;color:#0f172a}.ffm-shell-account small{font-size:12px;color:#475569}.ffm-account-stats{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:8px 0}.ffm-account-stats div{padding:10px;border:1px solid #dbeafe;border-radius:9px;background:#ffffff;display:grid;gap:3px}.ffm-account-stats b{font-size:21px;color:#091e5a}.ffm-account-stats span,.ffm-account-subtitle{font-size:10px;font-weight:800;letter-spacing:.45px;text-transform:uppercase;color:#475569}.ffm-account-docnames ul{padding:7px 0 0 17px;margin:0;display:grid;gap:5px}.ffm-account-docnames li{font-size:11px;line-height:1.4;color:#475569;overflow-wrap:anywhere}.ffm-account-logout{margin-top:10px;width:100%;padding:11px 12px;border:1px solid #f0c9c6;border-radius:9px;background:#fef2f2;color:#b91c1c;font-size:13px;font-weight:800;text-align:left;cursor:pointer}.ffm-account-logout:disabled{opacity:.65;cursor:wait}
      .ffm-shell-account-docs{display:block;margin-top:7px;padding:10px;border-radius:8px;background:#091e5a;color:#ffffff!important;text-decoration:none;font-size:13px;font-weight:750}
      .ffm-shell-bottom{margin-top:auto;border-top:1px solid #e7eef8;padding-top:14px}
      .ffm-shell-bottom button{width:100%;padding:12px;border:0;border-radius:10px;background:#fef2f2;color:#b91c1c;font-weight:750;text-align:left;cursor:pointer}
      @media(max-width:640px){.ffm-shell-header{grid-template-columns:40px minmax(0,1fr) auto auto!important;min-height:66px!important;padding:10px 14px!important}.ffm-shell-brand{font-size:16px}.ffm-shell-page-title h1{font-size:18px}.ffm-header-logout{font-size:12px;min-height:38px;padding:7px 10px}}
    `;
    style.textContent += "\n      .ffm-shell-header{background:#D1F5FF!important;border-color:#B8BEDD!important;box-shadow:0 4px 18px rgba(0,0,0,.05)!important;grid-template-columns:48px minmax(0,1fr) auto!important}\n      .ffm-shell-toggle{width:44px!important;height:44px!important;border-radius:50%!important;background:#78E3FD!important;border:1px solid #34F6F2!important}\n      .ffm-menu-bars{gap:6px!important;width:19px!important}.ffm-menu-bars i{width:19px!important;height:2px!important;background:#000!important}\n      .ffm-shell-page-title,.ffm-shell-page-title *{color:#000!important}\n      .ffm-header-logout{background:#78E3FD!important;color:#000!important;border-color:#34F6F2!important;border-radius:9px!important;font-size:12px!important;padding:7px 11px!important;min-height:34px!important}\n      .ffm-shell-drawer{background:#EEF8FF!important;color:#000!important;border-right:1px solid #B8BEDD!important}\n      .ffm-shell-drawer-head,.ffm-shell-drawer-head strong,.ffm-shell-drawer-head button{color:#000!important;border-color:#B8BEDD!important}\n      .ffm-shell-drawer-head button{background:#78E3FD!important;border-radius:50%!important}\n      .ffm-shell-nav a{color:#000!important;background:#D1F5FF!important;border:1px solid #B8BEDD!important;border-radius:10px!important}\n      .ffm-shell-nav a:hover,.ffm-shell-nav a.active{background:#34F6F2!important;color:#000!important}\n      .ffm-shell-account{background:#D1F5FF!important;border-color:#B8BEDD!important;color:#000!important}\n      .ffm-shell-account *,.ffm-shell-account-title,.ffm-shell-account strong,.ffm-shell-account small,.ffm-account-stats b,.ffm-account-stats span,.ffm-account-docnames li{color:#000!important}\n      .ffm-account-stats div,.ffm-shell-account-docs{background:#EEF8FF!important;border-color:#B8BEDD!important;color:#000!important}\n      .ffm-account-logout{background:#78E3FD!important;color:#000!important;border-color:#34F6F2!important}\n      .ffm-shell-backdrop{background:rgba(0,0,0,.28)!important}\n      @media(max-width:640px){.ffm-shell-header{grid-template-columns:42px minmax(0,1fr) auto!important}.ffm-shell-toggle{width:40px!important;height:40px!important}.ffm-shell-page-title h1{font-size:17px!important}.ffm-header-logout{font-size:11px!important;padding:6px 9px!important}}\n";
    document.head.appendChild(style);
    document.body.dataset.ffmShell = "ready";
    document.documentElement.style.visibility = "";
  } catch (error) {
    console.error("Application access check failed:", error);
    document.documentElement.style.visibility = "";
    alert("We could not verify your sign-in session. Please sign in again.");
    clearLocalSession();
    redirect(loginPage);
  }
})();