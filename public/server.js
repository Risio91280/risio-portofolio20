
require("dotenv").config();

const express = require("express");
const session = require("express-session");
const SQLiteStoreFactory = require("connect-sqlite3");
const Database = require("better-sqlite3");
const bcrypt = require("bcryptjs");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

if (
  !process.env.ADMIN_USERNAME ||
  !process.env.ADMIN_PASSWORD ||
  process.env.ADMIN_PASSWORD === "CHANGE_MOI_AVANT_DE_LANCER" ||
  !process.env.SESSION_SECRET ||
  process.env.SESSION_SECRET.startsWith("CHANGE_")
) {
  console.error("Configure les identifiants et SESSION_SECRET.");
  process.exit(1);
}

const app = express();

app.set("trust proxy", 1);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === "production";

fs.mkdirSync(path.join(__dirname, "data"), { recursive: true });

const db = new Database(
  path.join(__dirname, "data", "portfolio.sqlite")
);

db.pragma("journal_mode = WAL");

db.exec(`
  CREATE TABLE IF NOT EXISTS conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token TEXT UNIQUE NOT NULL,
    visitor_name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL,
    sender TEXT NOT NULL CHECK(sender IN ('visitor', 'admin')),
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(conversation_id) REFERENCES conversations(id)
  );

  CREATE TABLE IF NOT EXISTS content (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_ref TEXT NOT NULL UNIQUE,
    checkout_session_id TEXT UNIQUE,
    service_name TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
    currency TEXT NOT NULL DEFAULT 'eur',
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'paid', 'failed', 'cancelled')),
    buyer_email TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS promotions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    starts_at TEXT,
    ends_at TEXT,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS promo_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL COLLATE NOCASE UNIQUE,
    discount_type TEXT NOT NULL CHECK(discount_type IN ('percent', 'fixed')),
    discount_value REAL NOT NULL CHECK(discount_value > 0),
    max_uses INTEGER CHECK(max_uses IS NULL OR max_uses > 0),
    uses_count INTEGER NOT NULL DEFAULT 0 CHECK(uses_count >= 0),
    expires_at TEXT,
    is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);

const initialContent = {
  name: "Risio",
  tagline: "Création web, Discord et Minecraft",
  description: "Je conçois des projets numériques, des expériences Minecraft et des outils Discord.",
  email: "risio.1contact@gmail.com",
  discord: "risioytb",
  availability: "Disponible selon mes disponibilités",

  services: [
    { name: "Configuration Discord simple", price: "5 €", description: "Mise en place des salons et rôles." },
    { name: "Configuration Discord complète", price: "15 €", description: "Organisation complète d'un serveur." },
    { name: "Bot Discord simple", price: "10 €", description: "Bot avec commandes personnalisées simples." },
    { name: "Bot Discord personnalisé", price: "25 €", description: "Fonctionnalités adaptées à ton projet." },
    { name: "Configuration serveur Minecraft", price: "15 €", description: "Configuration et permissions." },
    { name: "Serveur Minecraft complet", price: "35 €", description: "Mise en place d'un serveur complet." },
    { name: "Plugin Minecraft simple", price: "10 €", description: "Plugin avec fonctionnalité ciblée." },
    { name: "Plugin Minecraft personnalisé", price: "25 €", description: "Plugin adapté à un besoin précis." },
    { name: "Site vitrine", price: "20 €", description: "Site web de présentation." },
    { name: "Portfolio professionnel", price: "25 €", description: "Portfolio personnalisé." },
    { name: "Petite application web", price: "30 €", description: "Application web simple." }
  ],

  projects: [
    { name: "ChunkWars", category: "Minecraft", description: "Concept de mini-jeu en équipes autour de noyaux et d'îles." },
    { name: "RisioBot", category: "Discord", description: "Projet de bot Discord avec modération, tickets et outils communautaires." },
    { name: "Risio IA", category: "Web", description: "Projet d'assistant orienté création et développement." },
    { name: "Ender Studio", category: "Minecraft", description: "Concept de services autour des serveurs et créations Minecraft." }
  ],

  skills: [
    "HTML",
    "CSS",
    "JavaScript",
    "Node.js",
    "Discord.js",
    "Minecraft"
  ]
};

const savedContent = db.prepare(
  "SELECT id FROM content WHERE id = 1"
).get();

if (!savedContent) {
  db.prepare(
    "INSERT INTO content (id, json) VALUES (1, ?)"
  ).run(JSON.stringify(initialContent));
}

const SQLiteStore = SQLiteStoreFactory(session);

app.disable("x-powered-by");

app.use(helmet({
  contentSecurityPolicy: false
}));

app.post("/api/stripe/webhook", express.raw({ type: "application/json" }), (req, res) => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  const signatureHeader = req.get("stripe-signature") || "";
  if (!secret) return res.status(503).send("Webhook non configuré.");

  const parts = signatureHeader.split(",").map(part => part.split("="));
  const timestamp = Number(parts.find(([key]) => key === "t")?.[1]);
  const signatures = parts.filter(([key]) => key === "v1").map(([, value]) => value);
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300 || !signatures.length || !Buffer.isBuffer(req.body)) {
    return res.status(400).send("Signature invalide.");
  }

  const expected = crypto.createHmac("sha256", secret)
    .update(Buffer.concat([Buffer.from(String(timestamp) + "."), req.body]))
    .digest();
  const valid = signatures.some(signature => {
    if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
    const received = Buffer.from(signature, "hex");
    return received.length === expected.length && crypto.timingSafeEqual(received, expected);
  });
  if (!valid) return res.status(400).send("Signature invalide.");

  let event;
  try {
    event = JSON.parse(req.body.toString("utf8"));
  } catch {
    return res.status(400).send("Événement invalide.");
  }

  const checkout = event.data?.object;
  const orderRef = checkout?.metadata?.order_ref;
  if (orderRef && event.type === "checkout.session.completed" && checkout.payment_status === "paid") {
    db.prepare("UPDATE orders SET status = 'paid', buyer_email = ?, checkout_session_id = COALESCE(checkout_session_id, ?) WHERE order_ref = ?")
      .run(checkout.customer_details?.email || checkout.customer_email || null, checkout.id, orderRef);
  } else if (orderRef && event.type === "checkout.session.async_payment_succeeded") {
    db.prepare("UPDATE orders SET status = 'paid', buyer_email = ?, checkout_session_id = COALESCE(checkout_session_id, ?) WHERE order_ref = ?")
      .run(checkout.customer_details?.email || checkout.customer_email || null, checkout.id, orderRef);
  } else if (orderRef && event.type === "checkout.session.async_payment_failed") {
    db.prepare("UPDATE orders SET status = 'failed', checkout_session_id = COALESCE(checkout_session_id, ?) WHERE order_ref = ?")
      .run(checkout.id, orderRef);
  } else if (orderRef && event.type === "checkout.session.expired") {
    db.prepare("UPDATE orders SET status = 'cancelled', checkout_session_id = COALESCE(checkout_session_id, ?) WHERE order_ref = ? AND status = 'pending'")
      .run(checkout.id, orderRef);
  }

  res.json({ received: true });
});

app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: false }));

// SESSION ADMINISTRATEUR
app.use(session({
  store: new SQLiteStore({
    db: "sessions.sqlite",
    dir: path.join(__dirname, "data")
  }),

  name: "risio.sid",
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,

  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: isProduction,
    maxAge: 1000 * 60 * 60 * 8
  }
}));

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: "Trop de tentatives. Réessaie dans quelques minutes."
  }
});

const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false
});

const paymentLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: "draft-8",
  legacyHeaders: false
});

const adminPasswordHash = bcrypt.hashSync(
  process.env.ADMIN_PASSWORD,
  12
);

function requireAdmin(req, res, next) {
  if (!req.session.isAdmin) {
    return res.status(401).json({
      error: "Connexion administrateur requise."
    });
  }

  next();
}

function requireAdminPage(req, res, next) {
  if (!req.session.isAdmin) {
    return res.redirect("/admin");
  }

  next();
}

function cleanText(value, max = 2000) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function isOptionalDate(value) {
  if (value === undefined || value === null || value === "") return true;
  if (typeof value !== "string" || !/^\\d{4}-\\d{2}-\\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00.000Z");
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function getOptionalDate(value) {
  return value === "" || value === undefined || value === null ? null : value;
}

function getContent() {
  return JSON.parse(
    db.prepare("SELECT json FROM content WHERE id = 1").get().json
  );
}

function getConversationByToken(token) {
  return db.prepare(
    "SELECT * FROM conversations WHERE token = ?"
  ).get(token);
}

// CONTENU DU PORTFOLIO
app.get("/api/content", (req, res) => {
  res.json(getContent());
});

app.get("/api/payment/status", (req, res) => {
  const testKey = (process.env.STRIPE_SECRET_KEY || "").startsWith("sk_test_");
  res.json({ available: Boolean(testKey && process.env.STRIPE_WEBHOOK_SECRET) });
});

app.get("/api/checkout/status", (req, res) => {
  const sessionId = cleanText(req.query.session_id, 255);
  if (!sessionId) return res.status(400).json({ error: "Session de paiement manquante." });
  const order = db.prepare("SELECT status FROM orders WHERE checkout_session_id = ?").get(sessionId);
  if (!order) return res.status(404).json({ error: "Commande introuvable." });
  res.json({ status: order.status });
});

// CRÉER UNE CONVERSATION
app.post("/api/chat", chatLimiter, (req, res) => {
  const name = cleanText(req.body.name, 50);
  const body = cleanText(req.body.message, 2000);

  if (!name || !body) {
    return res.status(400).json({
      error: "Pseudo et message obligatoires."
    });
  }

  const token = crypto.randomBytes(32).toString("hex");

  const result = db.prepare(
    "INSERT INTO conversations (token, visitor_name) VALUES (?, ?)"
  ).run(token, name);

  db.prepare(
    "INSERT INTO messages (conversation_id, sender, body) VALUES (?, 'visitor', ?)"
  ).run(result.lastInsertRowid, body);

  res.status(201).json({ token });
});

// RÉCUPÉRER UNE CONVERSATION
app.get("/api/chat/:token", (req, res) => {
  const conversation = getConversationByToken(req.params.token);

  if (!conversation) {
    return res.status(404).json({
      error: "Conversation introuvable."
    });
  }

  const messages = db.prepare(
    "SELECT sender, body, created_at FROM messages WHERE conversation_id = ? ORDER BY id"
  ).all(conversation.id);

  res.json({
    name: conversation.visitor_name,
    messages
  });
});

// MESSAGE VISITEUR
app.post("/api/chat/:token", chatLimiter, (req, res) => {
  const conversation = getConversationByToken(req.params.token);

  if (!conversation) {
    return res.status(404).json({
      error: "Conversation introuvable."
    });
  }

  const body = cleanText(req.body.message, 2000);

  if (!body) {
    return res.status(400).json({
      error: "Message vide."
    });
  }

  db.prepare(
    "INSERT INTO messages (conversation_id, sender, body) VALUES (?, 'visitor', ?)"
  ).run(conversation.id, body);

  res.status(201).json({ ok: true });
});

// CONNEXION ADMINISTRATEUR
app.post("/api/admin/login", loginLimiter, async (req, res) => {
  const username = cleanText(req.body.username, 80);

  const password =
    typeof req.body.password === "string"
      ? req.body.password
      : "";

  const validUser =
    username === process.env.ADMIN_USERNAME;

  const validPassword =
    await bcrypt.compare(password, adminPasswordHash);

  if (!validUser || !validPassword) {
    return res.status(401).json({
      error: "Identifiant ou mot de passe incorrect."
    });
  }

  req.session.regenerate((err) => {
    if (err) {
      console.error("Erreur regeneration session :", err);

      return res.status(500).json({
        error: "Erreur de session."
      });
    }

    req.session.isAdmin = true;

    req.session.save((saveErr) => {
      if (saveErr) {
        console.error("Erreur sauvegarde session :", saveErr);

        return res.status(500).json({
          error: "Impossible de sauvegarder la session."
        });
      }

      res.json({ ok: true });
    });
  });
});

// DÉCONNEXION ADMINISTRATEUR
app.post("/api/admin/logout", requireAdmin, (req, res) => {
  req.session.destroy((err) => {
    if (err) {
      return res.status(500).json({
        error: "Impossible de fermer la session."
      });
    }

    res.clearCookie("risio.sid", {
      httpOnly: true,
      sameSite: "lax",
      secure: isProduction,
      path: "/"
    });

    res.json({ ok: true });
  });
});

// VÉRIFIER LA CONNEXION
app.get("/api/admin/me", (req, res) => {
  res.json({
    authenticated: Boolean(req.session.isAdmin)
  });
});

// LISTE DES CONVERSATIONS
app.get("/api/admin/conversations", requireAdmin, (req, res) => {
  const conversations = db.prepare(`
    SELECT c.id, c.visitor_name, c.created_at,
      (SELECT body FROM messages WHERE conversation_id = c.id ORDER BY id DESC LIMIT 1) AS last_message,
      (SELECT COUNT(*) FROM messages WHERE conversation_id = c.id AND sender = 'visitor') AS visitor_messages
    FROM conversations c
    ORDER BY c.id DESC
  `).all();

  res.json(conversations);
});

// LIRE UNE CONVERSATION
app.get("/api/admin/conversations/:id", requireAdmin, (req, res) => {
  const id = Number(req.params.id);

  const conversation = db.prepare(
    "SELECT id, visitor_name FROM conversations WHERE id = ?"
  ).get(id);

  if (!conversation) {
    return res.status(404).json({
      error: "Introuvable."
    });
  }

  const messages = db.prepare(
    "SELECT sender, body, created_at FROM messages WHERE conversation_id = ? ORDER BY id"
  ).all(id);

  res.json({
    conversation,
    messages
  });
});

// RÉPONDRE À UN VISITEUR
app.post("/api/admin/conversations/:id/reply", requireAdmin, (req, res) => {
  const id = Number(req.params.id);

  const conversation = db.prepare(
    "SELECT id FROM conversations WHERE id = ?"
  ).get(id);

  const body = cleanText(req.body.message, 2000);

  if (!conversation) {
    return res.status(404).json({
      error: "Conversation introuvable."
    });
  }

  if (!body) {
    return res.status(400).json({
      error: "Réponse vide."
    });
  }

  db.prepare(
    "INSERT INTO messages (conversation_id, sender, body) VALUES (?, 'admin', ?)"
  ).run(id, body);

  res.status(201).json({ ok: true });
});

// SUPPRIMER UNE CONVERSATION
app.delete("/api/admin/conversations/:id", requireAdmin, (req, res) => {
  const id = Number(req.params.id);

  db.prepare(
    "DELETE FROM messages WHERE conversation_id = ?"
  ).run(id);

  db.prepare(
    "DELETE FROM conversations WHERE id = ?"
  ).run(id);

  res.json({ ok: true });
});

// MODIFIER LE CONTENU
app.post("/api/checkout/session", paymentLimiter, async (req, res) => {
  const secretKey = process.env.STRIPE_SECRET_KEY || "";
  if (!secretKey.startsWith("sk_test_") || !process.env.STRIPE_WEBHOOK_SECRET) {
    return res.status(503).json({ error: "Le paiement de test n’est pas encore configuré." });
  }

  const serviceIndex = Number(req.body.serviceIndex);
  const services = getContent().services || [];
  if (!Number.isSafeInteger(serviceIndex) || serviceIndex < 0 || serviceIndex >= services.length) {
    return res.status(400).json({ error: "Service introuvable." });
  }

  const service = services[serviceIndex];
  const match = String(service.price || "").trim().replace(/\\s/g, "").match(/^(\\d+(?:[.,]\\d{1,2})?)(?:€|EUR)?$/i);
  const euroAmount = match ? Number(match[1].replace(",", ".")) : NaN;
  const amountCents = Number.isFinite(euroAmount) ? Math.round(euroAmount * 100) : 0;
  if (amountCents < 50 || amountCents > 99999999) {
    return res.status(400).json({ error: "Ce service doit avoir un tarif fixe en euros pour être payé en ligne." });
  }

  const orderRef = crypto.randomUUID();
  db.prepare("INSERT INTO orders (order_ref, service_name, amount_cents) VALUES (?, ?, ?)")
    .run(orderRef, cleanText(service.name, 120) || "Service Risio", amountCents);

  const siteUrl = (process.env.SITE_URL || "https://risio-portofolio.onrender.com").replace(/\\/+$/, "");
  const form = new URLSearchParams();
  form.set("mode", "payment");
  form.set("line_items[0][price_data][currency]", "eur");
  form.set("line_items[0][price_data][unit_amount]", String(amountCents));
  form.set("line_items[0][price_data][product_data][name]", cleanText(service.name, 120) || "Service Risio");
  form.set("line_items[0][price_data][product_data][description]", cleanText(service.description, 500));
  form.set("line_items[0][quantity]", "1");
  form.set("client_reference_id", orderRef);
  form.set("metadata[order_ref]", orderRef);
  form.set("success_url", siteUrl + "/?checkout=success&session_id={CHECKOUT_SESSION_ID}");
  form.set("cancel_url", siteUrl + "/?checkout=cancelled");

  try {
    const stripeResponse = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + secretKey,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: form
    });
    const session = await stripeResponse.json();
    if (!stripeResponse.ok || !session.url || !session.id) {
      db.prepare("UPDATE orders SET status = 'failed' WHERE order_ref = ?").run(orderRef);
      console.error("Stripe Checkout error:", session.error?.type || stripeResponse.status);
      return res.status(502).json({ error: "Impossible de préparer le paiement. Réessaie plus tard." });
    }

    db.prepare("UPDATE orders SET checkout_session_id = ? WHERE order_ref = ?").run(session.id, orderRef);
    res.status(201).json({ url: session.url });
  } catch (error) {
    db.prepare("UPDATE orders SET status = 'failed' WHERE order_ref = ?").run(orderRef);
    console.error("Stripe Checkout unavailable:", error.message);
    res.status(502).json({ error: "Le service de paiement est momentanément indisponible." });
  }
});

app.put("/api/admin/content", requireAdmin, (req, res) => {
  const content = req.body.content;

  if (
    !content ||
    typeof content !== "object" ||
    Array.isArray(content)
  ) {
    return res.status(400).json({
      error: "Contenu invalide."
    });
  }

  const json = JSON.stringify(content);

  if (json.length > 50000) {
    return res.status(400).json({
      error: "Contenu trop volumineux."
    });
  }

  db.prepare(
    "UPDATE content SET json = ? WHERE id = 1"
  ).run(json);

  res.json({ ok: true });
});

// GESTION DES PROMOTIONS
app.get("/api/admin/promotions", requireAdmin, (req, res) => {
  const rows = db.prepare("SELECT * FROM promotions ORDER BY id DESC").all();
  res.json(rows);
});

app.post("/api/admin/promotions", requireAdmin, (req, res) => {
  const title = cleanText(req.body.title, 100);
  const description = cleanText(req.body.description, 500);
  const startsAt = req.body.starts_at;
  const endsAt = req.body.ends_at;

  if (!title) return res.status(400).json({ error: "Le nom de la promotion est obligatoire." });
  if (!isOptionalDate(startsAt) || !isOptionalDate(endsAt)) {
    return res.status(400).json({ error: "Date invalide." });
  }
  if (startsAt && endsAt && endsAt < startsAt) {
    return res.status(400).json({ error: "La date de fin doit être après la date de début." });
  }

  const result = db.prepare(
    "INSERT INTO promotions (title, description, starts_at, ends_at) VALUES (?, ?, ?, ?)"
  ).run(title, description, getOptionalDate(startsAt), getOptionalDate(endsAt));

  res.status(201).json({ id: result.lastInsertRowid });
});

app.patch("/api/admin/promotions/:id", requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const isActive = req.body.is_active;
  if (!Number.isSafeInteger(id) || id < 1 || typeof isActive !== "boolean") {
    return res.status(400).json({ error: "Modification invalide." });
  }
  const result = db.prepare("UPDATE promotions SET is_active = ? WHERE id = ?").run(isActive ? 1 : 0, id);
  if (!result.changes) return res.status(404).json({ error: "Promotion introuvable." });
  res.json({ ok: true });
});

// GESTION DES CODES PROMO
app.get("/api/admin/promo-codes", requireAdmin, (req, res) => {
  const rows = db.prepare("SELECT * FROM promo_codes ORDER BY id DESC").all();
  res.json(rows);
});

app.post("/api/admin/promo-codes", requireAdmin, (req, res) => {
  const code = cleanText(req.body.code, 24).toUpperCase();
  const discountType = req.body.discount_type;
  const discountValue = Number(req.body.discount_value);
  const maxUses = req.body.max_uses === "" || req.body.max_uses === undefined || req.body.max_uses === null
    ? null
    : Number(req.body.max_uses);
  const expiresAt = req.body.expires_at;

  if (!/^[A-Z0-9_-]{3,24}$/.test(code)) {
    return res.status(400).json({ error: "Le code doit contenir 3 à 24 caractères (lettres, chiffres, tiret ou underscore)." });
  }
  if (!["percent", "fixed"].includes(discountType)) {
    return res.status(400).json({ error: "Choisis un type de réduction valide." });
  }
  if (!Number.isFinite(discountValue) || discountValue <= 0 || (discountType === "percent" && discountValue > 100)) {
    return res.status(400).json({ error: "Valeur de réduction invalide." });
  }
  if (maxUses !== null && (!Number.isSafeInteger(maxUses) || maxUses < 1)) {
    return res.status(400).json({ error: "Le nombre d’utilisations doit être un entier positif." });
  }
  if (!isOptionalDate(expiresAt)) {
    return res.status(400).json({ error: "Date d’expiration invalide." });
  }

  try {
    const result = db.prepare(
      "INSERT INTO promo_codes (code, discount_type, discount_value, max_uses, expires_at) VALUES (?, ?, ?, ?, ?)"
    ).run(code, discountType, discountValue, maxUses, getOptionalDate(expiresAt));
    res.status(201).json({ id: result.lastInsertRowid });
  } catch (error) {
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
      return res.status(409).json({ error: "Ce code promo existe déjà." });
    }
    throw error;
  }
});

app.patch("/api/admin/promo-codes/:id", requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const isActive = req.body.is_active;
  if (!Number.isSafeInteger(id) || id < 1 || typeof isActive !== "boolean") {
    return res.status(400).json({ error: "Modification invalide." });
  }
  const result = db.prepare("UPDATE promo_codes SET is_active = ? WHERE id = ?").run(isActive ? 1 : 0, id);
  if (!result.changes) return res.status(404).json({ error: "Code promo introuvable." });
  res.json({ ok: true });
});

app.get("/api/admin/orders", requireAdmin, (req, res) => {
  const rows = db.prepare(
    "SELECT id, service_name, amount_cents, currency, status, buyer_email, created_at FROM orders ORDER BY id DESC LIMIT 200"
  ).all();
  res.json(rows);
});

// FICHIERS PUBLICS
app.get("/admin-panel", requireAdminPage, (req, res) => {
  res.sendFile(
    path.join(__dirname, "public", "admin-panel.html")
  );
});

app.get("/admin-panel.html", requireAdminPage, (req, res) => {
  res.sendFile(
    path.join(__dirname, "public", "admin-panel.html")
  );
});

app.use(express.static(path.join(__dirname, "public")));

app.get("/admin", (req, res) => {
  res.sendFile(
    path.join(__dirname, "public", "admin.html")
  );
});

app.get("/", (req, res) => {
  res.sendFile(
    path.join(__dirname, "public", "index.html")
  );
});

// DÉMARRAGE
app.listen(PORT, () => {
  console.log(`Portfolio Risio lancé sur le port ${PORT}`);
  console.log("Administration disponible sur /admin");
});



