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
      mine.sort((a,b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "") )).slice(0,8).forEach(doc => {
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
    const currentTitle = pageTitle.textContent.trim() || document.title.replace(/formfill\s*mitra/ig, "").replace(/[|–—-]/g, " ").trim() || "Workspace";
    pageTitle.replaceChildren();
    const brand = document.createElement("a");
    brand.className = "ffm-shell-brand";
    brand.href = "/";
    brand.setAttribute("aria-label", "Form Fill Mitra home");
    const brandImage = document.createElement("img");
    brandImage.src = "/assets/form-fill-mitra-logo.svg";
    brandImage.alt = "Form Fill Mitra";
    brand.appendChild(brandImage);
    const brandText = document.createElement("span");
    brandText.textContent = "Form Fill Mitra";
    brand.appendChild(brandText);
    const titleNode = document.createElement("span");
    titleNode.className = "ffm-shell-current-title";
    titleNode.textContent = currentTitle;
    pageTitle.append(brand, titleNode);

    const toggle = document.createElement("button");
    toggle.className = "ffm-shell-toggle";
    toggle.type = "button";
    toggle.innerHTML = '<span class="ffm-menu-bars" aria-hidden="true"><i></i><i></i></span>';
    toggle.setAttribute("aria-label", "Open navigation menu");
    toggle.setAttribute("aria-expanded", "false");

    header.classList.add("ffm-shell-header");
    header.replaceChildren(toggle, pageTitle);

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
    let accountSummaryLoaded = false;
    document.body.append(backdrop, drawer);

    const close = () => {
      drawer.classList.remove("open");
      backdrop.classList.remove("open");
      toggle.setAttribute("aria-expanded", "false");
      document.body.style.overflow = "";
    };
    const open = () => {
      if (!accountSummaryLoaded) {
        accountSummaryLoaded = true;
        loadAccountSummary(account, user, isAdmin);
      }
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
      .ffm-shell-header{display:grid!important;grid-template-columns:48px minmax(0,1fr)!important;align-items:center!important;gap:16px!important;min-height:68px!important;padding:10px clamp(14px,4vw,36px)!important;background:#EEF8FF!important;border-bottom:1px solid #78E3FD!important;box-shadow:none!important}
      .ffm-shell-page-title{display:flex!important;align-items:center!important;gap:clamp(10px,2vw,22px)!important;min-width:0}
      .ffm-shell-brand{display:flex!important;align-items:center!important;gap:9px!important;flex:0 0 auto!important;color:#071B43!important;text-decoration:none!important;font-weight:850!important;white-space:nowrap!important}
      .ffm-shell-brand img{display:block!important;width:48px!important;height:48px!important;object-fit:contain!important}
      .ffm-shell-brand span{font-size:14px!important;color:#071B43!important}
      .ffm-shell-current-title{min-width:0!important;color:#071B43!important;font-size:14px!important;font-weight:700!important;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .ffm-shell-page-title h1,.ffm-shell-page-title h2{display:none!important}
      .ffm-shell-toggle{grid-column:1;grid-row:1;width:42px;height:42px;border:1px solid #000;border-radius:50%;background:#000;color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center}
      .ffm-menu-bars{display:flex;flex-direction:column;gap:6px;width:19px}.ffm-menu-bars i{display:block;width:19px;height:2px;border-radius:2px;background:#fff}
      .ffm-shell-page-title{grid-column:2;grid-row:1;min-width:0}.ffm-shell-page-title h1,.ffm-shell-page-title h2{margin:0;color:#000!important}.ffm-shell-page-title p{margin:0;color:#000!important;font-size:13px}
      .ffm-header-logout{display:none!important}
      .ffm-shell-backdrop{position:fixed;z-index:90;inset:0;background:rgba(209,245,255,.92);opacity:0;visibility:hidden;transition:opacity .18s ease}
      .ffm-shell-backdrop.open{opacity:1;visibility:visible}
      .ffm-shell-drawer{position:fixed;z-index:91;inset:0 auto 0 0;width:min(330px,90vw);padding:18px;background:#EEF8FF!important;color:#000!important;border-right:1px solid #78E3FD;box-shadow:none;transform:translateX(-105%);transition:transform .2s ease;display:flex;flex-direction:column;overflow-y:auto;overscroll-behavior:contain}
      .ffm-shell-drawer.open{transform:translateX(0)}
      .ffm-shell-drawer-head{display:flex;align-items:center;justify-content:space-between;padding-bottom:16px;border-bottom:1px solid #78E3FD;color:#000}
      .ffm-shell-drawer-head strong{color:#000!important}.ffm-shell-drawer-head button{width:36px;height:36px;border:1px solid #000;border-radius:50%;background:#000;color:#fff;font-size:22px;cursor:pointer}
      .ffm-shell-nav{display:grid;gap:7px;padding-top:16px}
       .ffm-shell-nav a{display:inline-block;width:max-content;max-width:100%;padding:7px 0;border:0;background:transparent;color:#000!important;text-decoration:underline;text-decoration-color:#34F6F2;text-underline-offset:5px;font-weight:700}
       .ffm-shell-nav a:hover,.ffm-shell-nav a.active{background:transparent!important;color:#000!important;text-decoration-thickness:2px}
      .ffm-shell-account{margin-top:16px;padding:14px;border:1px solid #78E3FD;border-radius:14px;background:#D1F5FF;display:grid;gap:7px;overflow-wrap:anywhere;color:#000}
      .ffm-shell-account-title,.ffm-shell-account strong,.ffm-shell-account small,.ffm-account-stats b,.ffm-account-stats span,.ffm-account-docnames li{color:#000!important}
      .ffm-account-stats{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:8px 0}
      .ffm-account-stats div{padding:9px;border:1px solid #78E3FD;border-radius:9px;background:#EEF8FF;display:grid;gap:3px}
      .ffm-account-stats b{font-size:20px}.ffm-account-stats span,.ffm-account-subtitle{font-size:10px;font-weight:800;letter-spacing:.4px;text-transform:uppercase;color:#000}
      .ffm-account-docnames ul{padding:7px 0 0 17px;margin:0;display:grid;gap:5px}.ffm-account-docnames li{font-size:11px;line-height:1.4;overflow-wrap:anywhere}
      .ffm-account-logout{margin-top:10px;width:100%;padding:10px 12px;border:1px solid #000;border-radius:9px;background:#000;color:#fff;font-size:13px;font-weight:800;text-align:left;cursor:pointer}
      .ffm-account-logout:disabled{opacity:.65;cursor:wait}
      .ffm-shell-account-docs{display:block;margin-top:7px;padding:10px;border:0;border-radius:0;background:transparent;color:#000!important;text-decoration:underline;text-decoration-color:#34F6F2;text-underline-offset:4px;font-size:13px;font-weight:750}
      .ffm-shell-bottom{margin-top:auto;border-top:1px solid #78E3FD;padding-top:14px}
      .ffm-shell-bottom button{width:100%;padding:11px;border:1px solid #000;border-radius:10px;background:#000;color:#fff;font-weight:750;text-align:left;cursor:pointer}
      @media(max-width:640px){.ffm-shell-header{grid-template-columns:42px minmax(0,1fr)!important;min-height:62px!important;padding:9px 13px!important}.ffm-shell-toggle{width:40px;height:40px}.ffm-shell-brand img{width:40px!important;height:40px!important}.ffm-shell-brand span{font-size:12px!important}.ffm-shell-current-title{font-size:12px!important}}
    `;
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