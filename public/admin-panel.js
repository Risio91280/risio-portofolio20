(() => {
  const $ = (id) => document.getElementById(id);
  let conversations = [];
  let content = {};
  let currentConversation = null;
  const titles = { overview: "Vue d’ensemble", promotions: "Promotions", codes: "Codes promo", conversations: "Conversations", account: "Compte & sécurité", services: "Services & prix", projects: "Projets", orders: "Commandes", statistics: "Statistiques" };

  async function api(url, options = {}) {
    const response = await fetch(url, { ...options, credentials: "same-origin", headers: { "Content-Type": "application/json", ...(options.headers || {}) } });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) { window.location.assign("/admin"); throw new Error("Session expirée. Connecte-toi à nouveau."); }
    if (!response.ok) throw new Error(data.error || "Une erreur est survenue.");
    return data;
  }
  function message(text = "") { $("notice").textContent = text; }
  function show(view) {
    document.querySelectorAll(".view").forEach(el => el.classList.toggle("hidden", el.id !== `view-${view}`));
    document.querySelectorAll(".nav-item").forEach(el => el.classList.toggle("active", el.dataset.view === view));
    $("pageTitle").textContent = titles[view]; $("crumbTitle").textContent = titles[view];
    $("pageSubtitle").textContent = view === "overview" ? "Gère ton portfolio depuis un seul espace." : `Gestion de ${titles[view].toLowerCase()} dans Risio Studio.`;
    document.querySelector(".sidebar").classList.remove("open"); message("");
    if (view === "conversations") loadConversations();
    if (view === "promotions") loadPromotions();
    if (view === "codes") loadPromoCodes();
    if (view === "orders") loadOrders();
    if (view === "services" || view === "projects") renderEditor(view);
  }
  function safeText(value) { return String(value ?? ""); }
  function stats() {
    const visitors = conversations.reduce((sum, c) => sum + Number(c.visitor_messages || 0), 0);
    const services = Array.isArray(content.services) ? content.services.length : 0;
    const projects = Array.isArray(content.projects) ? content.projects.length : 0;
    [["statConversations", conversations.length], ["statConversations2", conversations.length], ["statMessages", visitors], ["statMessages2", visitors], ["statServices", services], ["statServices2", services], ["statProjects", projects], ["statProjects2", projects]].forEach(([id, value]) => { $(id).textContent = value; });
    $("chatCount").textContent = conversations.length;
  }
  async function loadAll() {
    try {
      const [chatData, portfolio] = await Promise.all([api("/api/admin/conversations"), api("/api/content")]);
      conversations = chatData; content = portfolio; stats();
    } catch (error) { message(error.message); }
  }
  async function loadConversations() {
    $("conversationList").textContent = "Chargement…";
    try {
      conversations = await api("/api/admin/conversations"); stats();
      const list = $("conversationList"); list.replaceChildren();
      if (!conversations.length) { list.textContent = "Aucune conversation pour le moment."; return; }
      conversations.forEach(c => {
        const row = document.createElement("div"); row.className = "conversation";
        const info = document.createElement("div"); const name = document.createElement("strong"); name.textContent = c.visitor_name;
        const preview = document.createElement("small"); preview.textContent = c.last_message || "Aucun message"; info.append(name, preview);
        const open = document.createElement("button"); open.textContent = "Ouvrir"; open.addEventListener("click", () => openConversation(c.id, c.visitor_name)); row.append(info, open); list.append(row);
      });
    } catch (error) { $("conversationList").textContent = error.message; }
  }
  async function openConversation(id, name) {
    currentConversation = id; $("conversationDetail").classList.remove("hidden"); $("conversationTitle").textContent = `Discussion avec ${name}`;
    const log = $("chatLog"); log.textContent = "Chargement…";
    try {
      const data = await api(`/api/admin/conversations/${id}`); log.replaceChildren();
      data.messages.forEach(m => { const card = document.createElement("article"); card.className = `chat-message ${m.sender === "visitor" ? "visitor" : ""}`; const sender = document.createElement("small"); sender.textContent = m.sender === "visitor" ? name : "Risio"; const body = document.createElement("p"); body.textContent = m.body; card.append(sender, body); log.append(card); });
      log.scrollTop = log.scrollHeight;
    } catch (error) { log.textContent = error.message; }
  }
  async function saveContent() {
    try { await api("/api/admin/content", { method: "PUT", body: JSON.stringify({ content }) }); message("Modifications enregistrées."); await loadAll(); }
    catch (error) { message(error.message); }
  }
  function renderEditor(kind) {
    const isProject = kind === "projects"; const key = isProject ? "projects" : "services"; const host = $(isProject ? "projectRows" : "serviceRows"); host.replaceChildren();
    const rows = Array.isArray(content[key]) ? content[key] : [];
    rows.forEach((item, index) => {
      const row = document.createElement("div"); row.className = `edit-row ${isProject ? "project" : ""}`;
      const fields = isProject ? [["name", "Nom"], ["category", "Catégorie"], ["description", "Description"]] : [["name", "Service"], ["price", "Prix"], ["description", "Description"]];
      fields.forEach(([field, placeholder]) => { const input = document.createElement(field === "description" ? "textarea" : "input"); input.placeholder = placeholder; input.value = safeText(item[field]); input.setAttribute("aria-label", placeholder); input.addEventListener("input", () => { item[field] = input.value; }); row.append(input); });
      const remove = document.createElement("button"); remove.type = "button"; remove.className = "remove-row"; remove.textContent = "Retirer"; remove.addEventListener("click", () => { rows.splice(index, 1); renderEditor(kind); }); row.append(remove); host.append(row);
    });
    if (!rows.length) host.textContent = "Aucun élément enregistré.";
  }

  let promotions = [];
  let promoCodes = [];
  function formatDate(value) {
    if (!value) return "Sans date";
    return new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(value + "T00:00:00Z"));
  }
  function makeRecordRow({ title, description, details, active, buttonText, onToggle }) {
    const row = document.createElement("article"); row.className = "record-row";
    const info = document.createElement("div");
    const name = document.createElement("strong"); name.textContent = title;
    const desc = document.createElement("p"); desc.textContent = description || details || "";
    const meta = document.createElement("div"); meta.className = "record-meta"; meta.textContent = details || "";
    info.append(name, desc); if (details && description) info.append(meta);
    const actions = document.createElement("div"); actions.className = "record-actions";
    const status = document.createElement("span"); status.className = "record-status" + (active ? "" : " off"); status.textContent = active ? "Actif" : "Inactif";
    const toggle = document.createElement("button"); toggle.type = "button"; toggle.className = active ? "" : "off"; toggle.textContent = buttonText;
    toggle.addEventListener("click", onToggle);
    actions.append(status, toggle); row.append(info, actions); return row;
  }
  async function loadPromotions() {
    const host = $("promotionList"); host.textContent = "Chargement…";
    try {
      promotions = await api("/api/admin/promotions"); host.replaceChildren();
      if (!promotions.length) { host.textContent = "Aucune promotion pour le moment."; return; }
      promotions.forEach(item => {
        const period = [item.starts_at ? "Dès le " + formatDate(item.starts_at) : "", item.ends_at ? "Jusqu’au " + formatDate(item.ends_at) : ""].filter(Boolean).join(" · ") || "Aucune période définie";
        host.append(makeRecordRow({ title: item.title, description: item.description, details: period, active: Boolean(item.is_active), buttonText: item.is_active ? "Désactiver" : "Activer", onToggle: async () => {
          try { await api("/api/admin/promotions/" + item.id, { method: "PATCH", body: JSON.stringify({ is_active: !item.is_active }) }); await loadPromotions(); message("Promotion mise à jour."); } catch (error) { message(error.message); }
        }}));
      });
    } catch (error) { host.textContent = error.message; }
  }
  async function loadPromoCodes() {
    const host = $("promoCodeList"); host.textContent = "Chargement…";
    try {
      promoCodes = await api("/api/admin/promo-codes"); host.replaceChildren();
      if (!promoCodes.length) { host.textContent = "Aucun code promo pour le moment."; return; }
      promoCodes.forEach(item => {
        const reduction = item.discount_type === "percent" ? item.discount_value + "%" : item.discount_value + " €";
        const limits = [item.max_uses ? item.uses_count + " / " + item.max_uses + " utilisations" : "Sans limite d’utilisations", item.expires_at ? "Expire le " + formatDate(item.expires_at) : ""].filter(Boolean).join(" · ");
        host.append(makeRecordRow({ title: item.code, description: "Réduction : " + reduction, details: limits, active: Boolean(item.is_active), buttonText: item.is_active ? "Désactiver" : "Activer", onToggle: async () => {
          try { await api("/api/admin/promo-codes/" + item.id, { method: "PATCH", body: JSON.stringify({ is_active: !item.is_active }) }); await loadPromoCodes(); message("Code promo mis à jour."); } catch (error) { message(error.message); }
        }}));
      });
    } catch (error) { host.textContent = error.message; }
  }
  $("promotionForm").addEventListener("submit", async event => {
    event.preventDefault();
    const starts = $("promotionStart").value, ends = $("promotionEnd").value;
    if (starts && ends && ends < starts) { message("La date de fin doit être après la date de début."); return; }
    try {
      await api("/api/admin/promotions", { method: "POST", body: JSON.stringify({ title: $("promotionTitle").value, description: $("promotionDescription").value, starts_at: starts, ends_at: ends }) });
      $("promotionForm").reset(); message("Promotion ajoutée."); await loadPromotions();
    } catch (error) { message(error.message); }
  });
  $("promoCodeForm").addEventListener("submit", async event => {
    event.preventDefault();
    try {
      await api("/api/admin/promo-codes", { method: "POST", body: JSON.stringify({ code: $("promoCode").value, discount_type: $("promoDiscountType").value, discount_value: $("promoDiscountValue").value, max_uses: $("promoMaxUses").value || null, expires_at: $("promoExpiresAt").value || null }) });
      $("promoCodeForm").reset(); message("Code promo ajouté."); await loadPromoCodes();
    } catch (error) { message(error.message); }
  });
  $("refreshPromotions").addEventListener("click", loadPromotions);
  $("refreshPromoCodes").addEventListener("click", loadPromoCodes);

  async function loadOrders() {
    const host = $("orderList");
    host.textContent = "Chargement…";
    try {
      const orders = await api("/api/admin/orders");
      host.replaceChildren();
      if (!orders.length) { host.textContent = "Aucune commande pour le moment."; return; }
      const labels = { pending: "En attente", paid: "Payée", failed: "Échec", cancelled: "Annulée" };
      orders.forEach(order => {
        const date = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short" }).format(new Date(order.created_at + "Z"));
        const row = document.createElement("article"); row.className = "record-row";
        const info = document.createElement("div");
        const title = document.createElement("strong"); title.textContent = order.service_name;
        const details = document.createElement("p"); details.textContent = order.buyer_email || "E-mail disponible après paiement";
        const meta = document.createElement("div"); meta.className = "record-meta";
        meta.textContent = date + " · " + (order.amount_cents / 100).toFixed(2).replace(".", ",") + " €";
        info.append(title, details, meta);
        const state = document.createElement("span"); state.className = "record-status" + (order.status === "paid" ? "" : " off"); state.textContent = labels[order.status] || order.status;
        row.append(info, state); host.append(row);
      });
    } catch (error) { host.textContent = error.message; }
  }
  $("refreshOrders").addEventListener("click", loadOrders);

  document.querySelectorAll(".nav-item").forEach(button => button.addEventListener("click", () => show(button.dataset.view)));
  document.querySelectorAll("[data-go]").forEach(button => button.addEventListener("click", () => show(button.dataset.go)));
  $("menuToggle").addEventListener("click", () => document.querySelector(".sidebar").classList.toggle("open"));
  $("today").textContent = new Intl.DateTimeFormat("fr-FR", { dateStyle: "long" }).format(new Date());
  $("refreshChats").addEventListener("click", loadConversations);
  $("replyForm").addEventListener("submit", async event => { event.preventDefault(); if (!currentConversation) return; try { await api(`/api/admin/conversations/${currentConversation}/reply`, { method: "POST", body: JSON.stringify({ message: $("replyText").value }) }); $("replyText").value = ""; message("Réponse envoyée."); const c = conversations.find(item => item.id === currentConversation); await openConversation(currentConversation, c?.visitor_name || "visiteur"); await loadConversations(); } catch (error) { message(error.message); } });
  $("deleteConversation").addEventListener("click", async () => { if (!currentConversation || !window.confirm("Supprimer définitivement cette conversation ?")) return; try { await api(`/api/admin/conversations/${currentConversation}`, { method: "DELETE" }); currentConversation = null; $("conversationDetail").classList.add("hidden"); message("Conversation supprimée."); await loadConversations(); } catch (error) { message(error.message); } });
  $("addService").addEventListener("click", () => { content.services ||= []; content.services.push({ name: "", price: "", description: "" }); renderEditor("services"); });
  $("addProject").addEventListener("click", () => { content.projects ||= []; content.projects.push({ name: "", category: "", description: "" }); renderEditor("projects"); });
  $("saveServices").addEventListener("click", saveContent); $("saveProjects").addEventListener("click", saveContent);
  $("logout").addEventListener("click", async () => { try { await api("/api/admin/logout", { method: "POST", body: "{}" }); } finally { window.location.assign("/admin"); } });
  loadAll();
})();



