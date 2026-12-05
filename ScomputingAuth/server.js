const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { promisify } = require("node:util");
const { DatabaseSync } = require("node:sqlite");

const scrypt = promisify(crypto.scrypt);
const SESSION_COOKIE = "scomputing_session";
const SESSION_MAX_AGE = 12 * 60 * 60;
const MAX_BODY_BYTES = 16 * 1024;
const DEFAULT_CLIENT_ORIGINS = [
  "http://127.0.0.1:3001",
  "http://localhost:3001",
  "http://127.0.0.1:3003",
  "http://localhost:3003",
];
const DEFAULT_REDIRECT_ORIGINS = [...DEFAULT_CLIENT_ORIGINS];
const PUBLIC_DIR = path.join(__dirname, "public");
const TWEEDLE_PUBLIC_DIR = path.resolve(
  __dirname,
  process.env.TWEEDLE_PUBLIC_DIR || path.join("..", "Tweedle", "public"),
);

function parseOriginList(value, defaults) {
  const entries = value ? value.split(",").map((origin) => origin.trim()).filter(Boolean) : defaults;
  return new Set(entries.map((origin) => {
    const parsed = new URL(origin);
    if (parsed.origin !== origin || !["http:", "https:"].includes(parsed.protocol)) {
      throw new Error(`Invalid origin in configuration: ${origin}`);
    }
    return parsed.origin;
  }));
}

function getSessionId(request) {
  const cookie = request.headers.cookie || "";
  return cookie.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
}

function getUserFromRequest(request, db) {
  const sessionId = getSessionId(request);
  if (!sessionId) return null;
  const session = db.prepare(`
    SELECT users.id, users.name, users.email, sessions.expires_at AS expiresAt
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.id = ?
  `).get(sessionId);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
    return null;
  }
  return session;
}

function inTransaction(db, callback) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = callback();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function codeHash(code) {
  return crypto.createHash("sha256").update(code.replace(/[\s-]/g, "").toUpperCase()).digest("hex");
}

function sendJson(response, status, body, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > MAX_BODY_BYTES) {
      const error = new Error("Request body is too large.");
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      const error = new Error("Request body must be a JSON object.");
      error.status = 400;
      throw error;
    }
    return body;
  } catch {
    const error = new Error("Request body must be a valid JSON object.");
    error.status = 400;
    throw error;
  }
}

function createServer(options = {}) {
  const dataDir = options.dataDir || process.env.SCOMPUTING_AUTH_DATA_DIR || path.join(__dirname, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = options.databasePath || path.join(dataDir, "scomputing.sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS scoin_ledger (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      delta INTEGER NOT NULL CHECK (delta != 0),
      kind TEXT NOT NULL,
      reference_id TEXT,
      actor_user_id TEXT REFERENCES users(id),
      note TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS scoin_ledger_user_time ON scoin_ledger(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS redeem_codes (
      id TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL UNIQUE,
      amount INTEGER NOT NULL CHECK (amount > 0),
      expires_at INTEGER,
      created_by TEXT NOT NULL REFERENCES users(id),
      redeemed_by TEXT REFERENCES users(id),
      created_at INTEGER NOT NULL,
      redeemed_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('plan', 'item')),
      coin_price INTEGER NOT NULL CHECK (coin_price >= 0),
      duration_days INTEGER,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
    );
    CREATE TABLE IF NOT EXISTS purchases (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      product_id TEXT NOT NULL REFERENCES products(id),
      amount INTEGER NOT NULL CHECK (amount >= 0),
      idempotency_key TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS entitlements (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      product_id TEXT NOT NULL REFERENCES products(id),
      purchase_id TEXT NOT NULL REFERENCES purchases(id),
      starts_at INTEGER NOT NULL,
      expires_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS entitlements_user_time ON entitlements(user_id, expires_at);
    CREATE TABLE IF NOT EXISTS admin_audit (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT NOT NULL REFERENCES users(id),
      action TEXT NOT NULL,
      details_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('direct', 'community')),
      name TEXT,
      direct_key TEXT UNIQUE,
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS conversation_members (
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
      joined_at INTEGER NOT NULL,
      PRIMARY KEY (conversation_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS conversation_members_user ON conversation_members(user_id, joined_at DESC);
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      sender_id TEXT NOT NULL REFERENCES users(id),
      body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS messages_conversation_time ON messages(conversation_id, created_at DESC);
  `);
  const now = Date.now();
  const seedProducts = [
    ["plus-30", "Plus · 30 days", "A month of extra personalization and expanded storage.", "plan", 500, 30],
    ["pro-30", "Pro · 30 days", "A month of premium workspace features.", "plan", 1200, 30],
    ["studio-30", "Studio · 30 days", "A month of advanced tools for creators and teams.", "plan", 2500, 30],
    ["theme-collection", "Theme collection", "A permanent collection of additional app themes.", "item", 250, null],
    ["sticker-pack", "Sticker pack", "A permanent pack of expressive chat stickers.", "item", 150, null],
  ];
  const seedProduct = db.prepare(`
    INSERT OR IGNORE INTO products (id, name, description, kind, coin_price, duration_days)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const product of seedProducts) seedProduct.run(...product);
  const configuredAdminEmails = options.adminEmails ?? process.env.SCOMPUTING_AUTH_ADMIN_EMAILS ?? "";
  const adminEmailList = typeof configuredAdminEmails === "string"
    ? configuredAdminEmails.split(",")
    : Array.from(configuredAdminEmails);
  const adminEmails = new Set(adminEmailList.map((email) => String(email).trim().toLowerCase()).filter(Boolean));
  const clientOrigins = options.clientOrigins || parseOriginList(
    process.env.SCOMPUTING_AUTH_CLIENT_ORIGINS,
    DEFAULT_CLIENT_ORIGINS,
  );
  const redirectOrigins = options.redirectOrigins || parseOriginList(
    process.env.SCOMPUTING_AUTH_REDIRECT_ORIGINS,
    DEFAULT_REDIRECT_ORIGINS,
  );
  const eventStreams = new Map();
  const heartbeat = setInterval(() => {
    for (const [userId, streams] of eventStreams) {
      for (const stream of streams) {
        if (!getUserFromRequest(stream.request, db)) {
          stream.response.end();
          streams.delete(stream);
        } else {
          stream.response.write(": keep-alive\n\n");
        }
      }
      if (streams.size === 0) eventStreams.delete(userId);
    }
  }, 25000);
  heartbeat.unref();

  function isAllowedOrigin(origin, request) {
    if (!origin) return false;
    if (clientOrigins.has(origin)) return true;
    const host = request.headers.host;
    const forwardedProtocol = request.headers["x-forwarded-proto"];
    const protocol = typeof forwardedProtocol === "string"
      ? forwardedProtocol.split(",")[0].trim()
      : request.socket.encrypted ? "https" : "http";
    return host && ["http", "https"].includes(protocol) && origin === `${protocol}://${host}`;
  }

  function corsHeaders(origin) {
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Vary": "Origin",
    };
  }

  function safeReturnTo(value) {
    if (!value) return "/";
    if (typeof value === "string" && value.startsWith("/") && !value.startsWith("//")) return value;
    try {
      const parsed = new URL(value);
      if (!redirectOrigins.has(parsed.origin) || !["http:", "https:"].includes(parsed.protocol)) return "/";
      return `${parsed.origin}${parsed.pathname}${parsed.search}${parsed.hash}`;
    } catch {
      return "/";
    }
  }

  function createSession(userId) {
    const sessionId = crypto.randomBytes(32).toString("hex");
    db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
      .run(sessionId, userId, Date.now() + SESSION_MAX_AGE * 1000);
    return sessionId;
  }

  function requireUser(request, response, headers) {
    const user = getUserFromRequest(request, db);
    if (!user) sendJson(response, 401, { error: "Sign in to continue." }, headers);
    return user;
  }

  function requireAdmin(request, response, headers) {
    const user = requireUser(request, response, headers);
    if (user && !adminEmails.has(user.email.toLowerCase())) {
      sendJson(response, 403, { error: "Administrator access is required." }, headers);
      return null;
    }
    return user;
  }

  function addAudit(actorId, action, details) {
    db.prepare(`
      INSERT INTO admin_audit (id, actor_user_id, action, details_json, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(crypto.randomUUID(), actorId, action, JSON.stringify(details), Date.now());
  }

  function getConversationForMember(conversationId, userId) {
    return db.prepare(`
      SELECT conversations.id, conversations.kind, conversations.name, conversations.created_by AS createdBy,
        conversations.created_at AS createdAt
      FROM conversations
      JOIN conversation_members ON conversation_members.conversation_id = conversations.id
      WHERE conversations.id = ? AND conversation_members.user_id = ?
    `).get(conversationId, userId);
  }

  function getConversationList(userId) {
    return db.prepare(`
      SELECT conversations.id, conversations.kind, conversations.name,
        conversations.created_by AS createdBy, conversations.created_at AS createdAt,
        other_user.name AS otherName,
        (SELECT messages.body FROM messages WHERE messages.conversation_id = conversations.id
          ORDER BY messages.created_at DESC, messages.id DESC LIMIT 1) AS lastMessage,
        (SELECT messages.created_at FROM messages WHERE messages.conversation_id = conversations.id
          ORDER BY messages.created_at DESC, messages.id DESC LIMIT 1) AS lastMessageAt,
        (SELECT COUNT(*) FROM conversation_members WHERE conversation_members.conversation_id = conversations.id) AS memberCount
      FROM conversations
      JOIN conversation_members AS own_member
        ON own_member.conversation_id = conversations.id AND own_member.user_id = ?
      LEFT JOIN conversation_members AS other_member
        ON other_member.conversation_id = conversations.id AND conversations.kind = 'direct'
        AND other_member.user_id != own_member.user_id
      LEFT JOIN users AS other_user ON other_user.id = other_member.user_id
      ORDER BY COALESCE(lastMessageAt, conversations.created_at) DESC, conversations.id DESC
    `).all(userId).map((conversation) => ({
      ...conversation,
      displayName: conversation.kind === "direct" ? conversation.otherName : conversation.name,
    }));
  }

  function getMessageById(messageId) {
    return db.prepare(`
      SELECT messages.id, messages.conversation_id AS conversationId, messages.sender_id AS senderId,
        users.name AS senderName, messages.body AS text, messages.created_at AS createdAt
      FROM messages JOIN users ON users.id = messages.sender_id
      WHERE messages.id = ?
    `).get(messageId);
  }

  function broadcastToConversation(conversationId, event, data) {
    const members = db.prepare("SELECT user_id AS userId FROM conversation_members WHERE conversation_id = ?").all(conversationId);
    const serialized = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const { userId } of members) {
      for (const stream of eventStreams.get(userId) || []) stream.response.write(serialized);
    }
  }

  function setCookie(sessionId, maxAge = SESSION_MAX_AGE) {
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    return `${SESSION_COOKIE}=${sessionId}; HttpOnly; Path=/; SameSite=Strict; Max-Age=${maxAge}${secure}`;
  }

  const server = http.createServer(async (request, response) => {
    const origin = request.headers.origin;
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const headers = isAllowedOrigin(origin, request) ? corsHeaders(origin) : {};

    if (request.method === "OPTIONS" && pathname.startsWith("/api/")) {
      if (!headers["Access-Control-Allow-Origin"]) {
        response.writeHead(403).end();
        return;
      }
      response.writeHead(204, headers).end();
      return;
    }

    if (pathname.startsWith("/api/") && !headers["Access-Control-Allow-Origin"]
      && !(request.method === "GET" && !origin)) {
      sendJson(response, 403, { error: "Origin is not allowed." });
      return;
    }

    try {
      if (request.method === "GET" && pathname === "/api/healthz") {
        db.prepare("SELECT 1").get();
        sendJson(response, 200, { status: "ok" }, headers);
        return;
      }

      if (request.method === "GET" && pathname === "/api/chat/events") {
        const user = requireUser(request, response, headers);
        if (!user) return;
        const streams = eventStreams.get(user.id) || new Set();
        const stream = { request, response };
        streams.add(stream);
        eventStreams.set(user.id, streams);
        response.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          "Connection": "keep-alive",
          "X-Accel-Buffering": "no",
          "X-Content-Type-Options": "nosniff",
          ...headers,
        });
        response.write("retry: 3000\n\n");
        response.on("close", () => {
          streams.delete(stream);
          if (streams.size === 0) eventStreams.delete(user.id);
        });
        return;
      }

      if (request.method === "GET" && pathname === "/api/chat/conversations") {
        const user = requireUser(request, response, headers);
        if (!user) return;
        sendJson(response, 200, { conversations: getConversationList(user.id) }, headers);
        return;
      }

      const messagesRoute = pathname.match(/^\/api\/chat\/conversations\/([0-9a-f-]{36})\/messages$/i);
      if (messagesRoute && request.method === "GET") {
        const user = requireUser(request, response, headers);
        if (!user) return;
        const conversationId = messagesRoute[1];
        if (!getConversationForMember(conversationId, user.id)) {
          sendJson(response, 404, { error: "Conversation not found." }, headers);
          return;
        }
        const limitValue = Number(new URL(request.url, "http://127.0.0.1").searchParams.get("limit") || 100);
        if (!Number.isInteger(limitValue) || limitValue < 1 || limitValue > 100) {
          sendJson(response, 400, { error: "Message limit must be between 1 and 100." }, headers);
          return;
        }
        const messages = db.prepare(`
          SELECT messages.id, messages.conversation_id AS conversationId, messages.sender_id AS senderId,
            users.name AS senderName, messages.body AS text, messages.created_at AS createdAt
          FROM messages JOIN users ON users.id = messages.sender_id
          WHERE messages.conversation_id = ?
          ORDER BY messages.created_at DESC, messages.id DESC LIMIT ?
        `).all(conversationId, limitValue).reverse();
        sendJson(response, 200, { messages }, headers);
        return;
      }

      if (messagesRoute && request.method === "POST") {
        const user = requireUser(request, response, headers);
        if (!user) return;
        const conversationId = messagesRoute[1];
        if (!getConversationForMember(conversationId, user.id)) {
          sendJson(response, 404, { error: "Conversation not found." }, headers);
          return;
        }
        const body = await readJson(request);
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (text.length < 1 || text.length > 4000) {
          sendJson(response, 400, { error: "Messages must contain between 1 and 4000 characters." }, headers);
          return;
        }
        const messageId = crypto.randomUUID();
        db.prepare("INSERT INTO messages (id, conversation_id, sender_id, body, created_at) VALUES (?, ?, ?, ?, ?)")
          .run(messageId, conversationId, user.id, text, Date.now());
        const message = getMessageById(messageId);
        broadcastToConversation(conversationId, "message.created", message);
        sendJson(response, 201, { message }, headers);
        return;
      }

      if (request.method === "POST" && pathname === "/api/chat/conversations/direct") {
        const user = requireUser(request, response, headers);
        if (!user) return;
        const body = await readJson(request);
        const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
        const target = db.prepare("SELECT id FROM users WHERE email = ? COLLATE NOCASE").get(email);
        if (!target || target.id === user.id) {
          sendJson(response, 404, { error: "Choose an existing account other than your own." }, headers);
          return;
        }
        const directKey = [user.id, target.id].sort().join(":");
        let created = false;
        const conversationId = inTransaction(db, () => {
          const existing = db.prepare("SELECT id FROM conversations WHERE direct_key = ?").get(directKey);
          if (existing) return existing.id;
          const id = crypto.randomUUID();
          const now = Date.now();
          db.prepare("INSERT INTO conversations (id, kind, direct_key, created_by, created_at) VALUES (?, 'direct', ?, ?, ?)")
            .run(id, directKey, user.id, now);
          const addMember = db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)");
          addMember.run(id, user.id, "owner", now);
          addMember.run(id, target.id, "member", now);
          created = true;
          return id;
        });
        if (created) broadcastToConversation(conversationId, "conversation.created", { conversationId });
        const conversation = getConversationList(user.id).find((entry) => entry.id === conversationId);
        sendJson(response, created ? 201 : 200, { conversation }, headers);
        return;
      }

      if (request.method === "POST" && pathname === "/api/chat/conversations/community") {
        const user = requireUser(request, response, headers);
        if (!user) return;
        const body = await readJson(request);
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (name.length < 2 || name.length > 60) {
          sendJson(response, 400, { error: "Community names must contain between 2 and 60 characters." }, headers);
          return;
        }
        const id = crypto.randomUUID();
        const now = Date.now();
        inTransaction(db, () => {
          db.prepare("INSERT INTO conversations (id, kind, name, created_by, created_at) VALUES (?, 'community', ?, ?, ?)")
            .run(id, name, user.id, now);
          db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)")
            .run(id, user.id, now);
        });
        broadcastToConversation(id, "conversation.created", { conversationId: id });
        const conversation = getConversationList(user.id).find((entry) => entry.id === id);
        sendJson(response, 201, { conversation }, headers);
        return;
      }

      const inviteRoute = pathname.match(/^\/api\/chat\/conversations\/([0-9a-f-]{36})\/members$/i);
      if (inviteRoute && request.method === "POST") {
        const user = requireUser(request, response, headers);
        if (!user) return;
        const conversationId = inviteRoute[1];
        const conversation = getConversationForMember(conversationId, user.id);
        if (!conversation || conversation.kind !== "community" || conversation.createdBy !== user.id) {
          sendJson(response, 404, { error: "Community not found." }, headers);
          return;
        }
        const body = await readJson(request);
        const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
        const invitee = db.prepare("SELECT id FROM users WHERE email = ? COLLATE NOCASE").get(email);
        if (!invitee || invitee.id === user.id) {
          sendJson(response, 404, { error: "Choose an existing account other than your own." }, headers);
          return;
        }
        const result = db.prepare(`
          INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, joined_at)
          VALUES (?, ?, 'member', ?)
        `).run(conversationId, invitee.id, Date.now());
        if (result.changes) broadcastToConversation(conversationId, "conversation.created", { conversationId });
        sendJson(response, result.changes ? 201 : 200, { added: Boolean(result.changes) }, headers);
        return;
      }

      if (request.method === "GET" && pathname === "/api/session") {
        const user = getUserFromRequest(request, db);
        const balance = user ? db.prepare("SELECT COALESCE(SUM(delta), 0) AS balance FROM scoin_ledger WHERE user_id = ?").get(user.id).balance : 0;
        sendJson(response, 200, {
          user: user ? { id: user.id, name: user.name, email: user.email, isAdmin: adminEmails.has(user.email.toLowerCase()), balance } : null,
        }, headers);
        return;
      }

      if (request.method === "POST" && pathname === "/api/signup") {
        const body = await readJson(request);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          sendJson(response, 400, { error: "Request body must be a JSON object." }, headers);
          return;
        }
        const name = typeof body.name === "string" ? body.name.trim() : "";
        const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
        const password = typeof body.password === "string" ? body.password : "";
        if (name.length < 1 || name.length > 60) {
          sendJson(response, 400, { error: "Name must be between 1 and 60 characters." }, headers);
          return;
        }
        if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          sendJson(response, 400, { error: "Enter a valid email address." }, headers);
          return;
        }
        if (password.length < 12 || password.length > 128) {
          sendJson(response, 400, { error: "Password must be between 12 and 128 characters." }, headers);
          return;
        }
        if (db.prepare("SELECT 1 FROM users WHERE email = ? COLLATE NOCASE").get(email)) {
          sendJson(response, 409, { error: "An account with that email already exists." }, headers);
          return;
        }
        const salt = crypto.randomBytes(16).toString("hex");
        const hash = await scrypt(password, salt, 64);
        if (db.prepare("SELECT 1 FROM users WHERE email = ? COLLATE NOCASE").get(email)) {
          sendJson(response, 409, { error: "An account with that email already exists." }, headers);
          return;
        }
        const user = { id: crypto.randomUUID(), name, email };
        db.prepare(`
          INSERT INTO users (id, name, email, salt, password_hash, created_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(user.id, user.name, user.email, salt, hash.toString("hex"), Date.now());
        const sessionId = createSession(user.id);
        sendJson(response, 201, {
          user: { ...user, isAdmin: adminEmails.has(email) },
          returnTo: safeReturnTo(body.returnTo),
        }, {
          ...headers,
          "Set-Cookie": setCookie(sessionId),
        });
        return;
      }

      if (request.method === "POST" && pathname === "/api/login") {
        const body = await readJson(request);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          sendJson(response, 400, { error: "Request body must be a JSON object." }, headers);
          return;
        }
        const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
        const password = typeof body.password === "string" ? body.password : "";
        const user = db.prepare(`
          SELECT id, name, email, salt, password_hash AS hash
          FROM users WHERE email = ? COLLATE NOCASE
        `).get(email);
        if (!user || password.length > 128) {
          sendJson(response, 401, { error: "Email or password is incorrect." }, headers);
          return;
        }
        const candidate = await scrypt(password, user.salt, 64);
        const expected = Buffer.from(user.hash, "hex");
        if (candidate.length !== expected.length || !crypto.timingSafeEqual(candidate, expected)) {
          sendJson(response, 401, { error: "Email or password is incorrect." }, headers);
          return;
        }
        const sessionId = createSession(user.id);
        sendJson(response, 200, {
          user: { id: user.id, name: user.name, email: user.email, isAdmin: adminEmails.has(user.email.toLowerCase()) },
          returnTo: safeReturnTo(body.returnTo),
        }, {
          ...headers,
          "Set-Cookie": setCookie(sessionId),
        });
        return;
      }

      if (request.method === "POST" && pathname === "/api/logout") {
        const sessionId = getSessionId(request);
        if (sessionId) db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
        sendJson(response, 200, { user: null }, {
          ...headers,
          "Set-Cookie": setCookie("", 0),
        });
        return;
      }

      if (request.method === "GET" && pathname === "/api/wallet") {
        const user = requireUser(request, response, headers);
        if (!user) return;
        const balance = db.prepare("SELECT COALESCE(SUM(delta), 0) AS balance FROM scoin_ledger WHERE user_id = ?").get(user.id).balance;
        const entries = db.prepare(`
          SELECT delta, kind, note, created_at AS createdAt
          FROM scoin_ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT 50
        `).all(user.id);
        sendJson(response, 200, { balance, entries }, headers);
        return;
      }

      if (request.method === "GET" && pathname === "/api/store") {
        const products = db.prepare(`
          SELECT id, name, description, kind, coin_price AS coinPrice, duration_days AS durationDays
          FROM products WHERE active = 1 ORDER BY kind, coin_price
        `).all();
        sendJson(response, 200, { products }, headers);
        return;
      }

      if (request.method === "GET" && pathname === "/api/entitlements") {
        const user = requireUser(request, response, headers);
        if (!user) return;
        const entitlements = db.prepare(`
          SELECT products.id AS productId, products.name, products.kind,
            entitlements.starts_at AS startsAt, entitlements.expires_at AS expiresAt
          FROM entitlements JOIN products ON products.id = entitlements.product_id
          WHERE entitlements.user_id = ?
            AND (entitlements.expires_at IS NULL OR entitlements.expires_at > ?)
          ORDER BY entitlements.starts_at DESC
        `).all(user.id, Date.now());
        sendJson(response, 200, { entitlements }, headers);
        return;
      }

      if (request.method === "POST" && pathname === "/api/redeem") {
        const user = requireUser(request, response, headers);
        if (!user) return;
        const body = await readJson(request);
        const code = typeof body.code === "string" ? body.code.trim() : "";
        if (code.length < 16 || code.length > 64) {
          sendJson(response, 400, { error: "Enter a valid Scoin code." }, headers);
          return;
        }
        const result = inTransaction(db, () => {
          const redeemCode = db.prepare(`
            SELECT id, amount, expires_at AS expiresAt, redeemed_at AS redeemedAt
            FROM redeem_codes WHERE code_hash = ?
          `).get(codeHash(code));
          if (!redeemCode) throw Object.assign(new Error("That Scoin code is not valid."), { status: 404 });
          if (redeemCode.redeemedAt) throw Object.assign(new Error("That Scoin code has already been redeemed."), { status: 409 });
          if (redeemCode.expiresAt !== null && redeemCode.expiresAt <= Date.now()) {
            throw Object.assign(new Error("That Scoin code has expired."), { status: 410 });
          }
          const redeemedAt = Date.now();
          const updated = db.prepare(`
            UPDATE redeem_codes SET redeemed_by = ?, redeemed_at = ?
            WHERE id = ? AND redeemed_at IS NULL
          `).run(user.id, redeemedAt, redeemCode.id);
          if (updated.changes !== 1) throw Object.assign(new Error("That Scoin code has already been redeemed."), { status: 409 });
          db.prepare(`
            INSERT INTO scoin_ledger (id, user_id, delta, kind, reference_id, actor_user_id, note, created_at)
            VALUES (?, ?, ?, 'redemption', ?, ?, 'Redeemed a Scoin code', ?)
          `).run(crypto.randomUUID(), user.id, redeemCode.amount, redeemCode.id, user.id, redeemedAt);
          addAudit(user.id, "code.redeemed", { codeId: redeemCode.id, amount: redeemCode.amount });
          const balance = db.prepare("SELECT SUM(delta) AS balance FROM scoin_ledger WHERE user_id = ?").get(user.id).balance;
          return { amount: redeemCode.amount, balance };
        });
        sendJson(response, 200, result, headers);
        return;
      }

      if (request.method === "POST" && pathname === "/api/store/purchase") {
        const user = requireUser(request, response, headers);
        if (!user) return;
        const body = await readJson(request);
        const productId = typeof body.productId === "string" ? body.productId : "";
        const idempotencyKey = request.headers["idempotency-key"];
        if (!productId || typeof idempotencyKey !== "string" || !/^[\w-]{8,80}$/.test(idempotencyKey)) {
          sendJson(response, 400, { error: "A product and valid purchase request ID are required." }, headers);
          return;
        }
        const result = inTransaction(db, () => {
          const priorPurchase = db.prepare(`
            SELECT id, user_id AS userId, product_id AS productId
            FROM purchases WHERE idempotency_key = ?
          `).get(idempotencyKey);
          if (priorPurchase) {
            if (priorPurchase.userId !== user.id) throw Object.assign(new Error("That purchase request ID is already in use."), { status: 409 });
            return { purchaseId: priorPurchase.id, productId: priorPurchase.productId, alreadyProcessed: true };
          }
          const product = db.prepare(`
            SELECT id, name, kind, coin_price AS coinPrice, duration_days AS durationDays
            FROM products WHERE id = ? AND active = 1
          `).get(productId);
          if (!product) throw Object.assign(new Error("That product is unavailable."), { status: 404 });
          const startedAt = Date.now();
          if (product.kind === "plan") {
            const activePlan = db.prepare(`
              SELECT 1 FROM entitlements JOIN products ON products.id = entitlements.product_id
              WHERE entitlements.user_id = ? AND products.kind = 'plan'
                AND (entitlements.expires_at IS NULL OR entitlements.expires_at > ?)
              LIMIT 1
            `).get(user.id, startedAt);
            if (activePlan) throw Object.assign(new Error("Your current plan is still active. You can choose a new plan after it expires."), { status: 409 });
          }
          const balance = db.prepare("SELECT COALESCE(SUM(delta), 0) AS balance FROM scoin_ledger WHERE user_id = ?").get(user.id).balance;
          if (balance < product.coinPrice) throw Object.assign(new Error("You do not have enough Scoin for this purchase."), { status: 402 });
          const purchaseId = crypto.randomUUID();
          const expiresAt = product.durationDays ? startedAt + product.durationDays * 24 * 60 * 60 * 1000 : null;
          db.prepare(`
            INSERT INTO purchases (id, user_id, product_id, amount, idempotency_key, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(purchaseId, user.id, product.id, product.coinPrice, idempotencyKey, startedAt);
          db.prepare(`
            INSERT INTO scoin_ledger (id, user_id, delta, kind, reference_id, actor_user_id, note, created_at)
            VALUES (?, ?, ?, 'purchase', ?, ?, ?, ?)
          `).run(crypto.randomUUID(), user.id, -product.coinPrice, purchaseId, user.id, `Purchased ${product.name}`, startedAt);
          db.prepare(`
            INSERT INTO entitlements (id, user_id, product_id, purchase_id, starts_at, expires_at)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(crypto.randomUUID(), user.id, product.id, purchaseId, startedAt, expiresAt);
          const newBalance = balance - product.coinPrice;
          return { purchaseId, productId: product.id, expiresAt, balance: newBalance, alreadyProcessed: false };
        });
        sendJson(response, 200, result, headers);
        return;
      }

      if (request.method === "GET" && pathname.startsWith("/api/admin/")) {
        const admin = requireAdmin(request, response, headers);
        if (!admin) return;
        if (pathname === "/api/admin/summary") {
          const usersCount = db.prepare("SELECT COUNT(*) AS count FROM users").get().count;
          const codesCount = db.prepare("SELECT COUNT(*) AS count FROM redeem_codes WHERE redeemed_at IS NULL AND (expires_at IS NULL OR expires_at > ?)").get(Date.now()).count;
          const outstanding = db.prepare("SELECT COALESCE(SUM(delta), 0) AS amount FROM scoin_ledger").get().amount;
          sendJson(response, 200, { usersCount, codesCount, outstanding }, headers);
          return;
        }
        if (pathname === "/api/admin/users") {
          const query = new URL(request.url, "http://127.0.0.1").searchParams.get("q") || "";
          const users = db.prepare(`
            SELECT users.id, users.name, users.email, users.created_at AS createdAt,
              COALESCE((SELECT SUM(delta) FROM scoin_ledger WHERE user_id = users.id), 0) AS balance
            FROM users
            WHERE users.email LIKE ? OR users.name LIKE ?
            ORDER BY users.created_at DESC LIMIT 100
          `).all(`%${query.slice(0, 80)}%`, `%${query.slice(0, 80)}%`);
          sendJson(response, 200, { users }, headers);
          return;
        }
        if (pathname === "/api/admin/codes") {
          const codes = db.prepare(`
            SELECT redeem_codes.id, redeem_codes.amount, redeem_codes.expires_at AS expiresAt,
              redeem_codes.created_at AS createdAt, redeem_codes.redeemed_at AS redeemedAt,
              users.email AS redeemedBy
            FROM redeem_codes LEFT JOIN users ON users.id = redeem_codes.redeemed_by
            ORDER BY redeem_codes.created_at DESC LIMIT 100
          `).all();
          sendJson(response, 200, { codes }, headers);
          return;
        }
        if (pathname === "/api/admin/products") {
          const products = db.prepare(`
            SELECT id, name, description, kind, coin_price AS coinPrice, duration_days AS durationDays, active
            FROM products ORDER BY kind, coin_price
          `).all();
          sendJson(response, 200, { products }, headers);
          return;
        }
        if (pathname === "/api/admin/audit") {
          const entries = db.prepare(`
            SELECT admin_audit.action, admin_audit.details_json AS details,
              admin_audit.created_at AS createdAt, users.email AS actor
            FROM admin_audit JOIN users ON users.id = admin_audit.actor_user_id
            ORDER BY admin_audit.created_at DESC LIMIT 100
          `).all().map((entry) => ({ ...entry, details: JSON.parse(entry.details) }));
          sendJson(response, 200, { entries }, headers);
          return;
        }
      }

      if (request.method === "POST" && pathname === "/api/admin/codes") {
        const admin = requireAdmin(request, response, headers);
        if (!admin) return;
        const body = await readJson(request);
        const amount = Number(body.amount);
        const count = Number(body.count);
        const expiresInDays = body.expiresInDays === "" || body.expiresInDays === null ? null : Number(body.expiresInDays);
        if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000000
          || !Number.isSafeInteger(count) || count < 1 || count > 100
          || (expiresInDays !== null && (!Number.isSafeInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 3650))) {
          sendJson(response, 400, { error: "Choose an amount from 1 to 1,000,000 Scoin, a batch of 1–100 codes, and an optional expiry from 1 to 3,650 days." }, headers);
          return;
        }
        const expiresAt = expiresInDays === null ? null : Date.now() + expiresInDays * 24 * 60 * 60 * 1000;
        const codes = inTransaction(db, () => {
          const issued = [];
          for (let index = 0; index < count; index += 1) {
            const raw = crypto.randomBytes(16).toString("hex").toUpperCase();
            const code = raw.match(/.{1,4}/g).join("-");
            const id = crypto.randomUUID();
            db.prepare(`
              INSERT INTO redeem_codes (id, code_hash, amount, expires_at, created_by, created_at)
              VALUES (?, ?, ?, ?, ?, ?)
            `).run(id, codeHash(code), amount, expiresAt, admin.id, Date.now());
            issued.push(code);
          }
          addAudit(admin.id, "codes.created", { amount, count, expiresAt });
          return issued;
        });
        sendJson(response, 201, { amount, count: codes.length, expiresAt, codes }, headers);
        return;
      }

      if (request.method === "POST" && pathname === "/api/admin/gifts") {
        const admin = requireAdmin(request, response, headers);
        if (!admin) return;
        const body = await readJson(request);
        const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
        const amount = Number(body.amount);
        const note = typeof body.note === "string" ? body.note.trim().slice(0, 160) : "";
        if (!email || !Number.isSafeInteger(amount) || amount < 1 || amount > 1000000 || !note) {
          sendJson(response, 400, { error: "Enter a recipient email, an amount from 1 to 1,000,000 Scoin, and a reason." }, headers);
          return;
        }
        const result = inTransaction(db, () => {
          const recipient = db.prepare("SELECT id, name, email FROM users WHERE email = ? COLLATE NOCASE").get(email);
          if (!recipient) throw Object.assign(new Error("No Scomputing account matches that email."), { status: 404 });
          const referenceId = crypto.randomUUID();
          const createdAt = Date.now();
          db.prepare(`
            INSERT INTO scoin_ledger (id, user_id, delta, kind, reference_id, actor_user_id, note, created_at)
            VALUES (?, ?, ?, 'admin_gift', ?, ?, ?, ?)
          `).run(crypto.randomUUID(), recipient.id, amount, referenceId, admin.id, note, createdAt);
          addAudit(admin.id, "scoin.gifted", { recipient: recipient.email, amount, note, referenceId });
          const balance = db.prepare("SELECT SUM(delta) AS balance FROM scoin_ledger WHERE user_id = ?").get(recipient.id).balance;
          return { recipient: { name: recipient.name, email: recipient.email }, amount, balance };
        });
        sendJson(response, 201, result, headers);
        return;
      }

      if (request.method === "PATCH" && /^\/api\/admin\/products\/[a-z0-9-]+$/.test(pathname)) {
        const admin = requireAdmin(request, response, headers);
        if (!admin) return;
        const body = await readJson(request);
        const productId = pathname.split("/").pop();
        const product = db.prepare("SELECT id FROM products WHERE id = ?").get(productId);
        const coinPrice = Number(body.coinPrice);
        const active = body.active === true ? 1 : body.active === false ? 0 : null;
        if (!product || !Number.isSafeInteger(coinPrice) || coinPrice < 0 || coinPrice > 1000000 || active === null) {
          sendJson(response, 400, { error: "Choose a valid product, price, and availability." }, headers);
          return;
        }
        db.prepare("UPDATE products SET coin_price = ?, active = ? WHERE id = ?").run(coinPrice, active, productId);
        addAudit(admin.id, "product.updated", { productId, coinPrice, active: Boolean(active) });
        sendJson(response, 200, { productId, coinPrice, active: Boolean(active) }, headers);
        return;
      }

      if (request.method === "GET" && !pathname.startsWith("/api/")) {
        const user = getUserFromRequest(request, db);
        const isAccountRoute = ["/account", "/account/"].includes(pathname);
        const isAdminRoute = ["/admin", "/admin/"].includes(pathname);
        const isTweedleRoute = pathname === "/tweedle" || pathname.startsWith("/tweedle/");
        if (isAccountRoute && !user) {
          response.writeHead(302, { Location: `/?returnTo=${encodeURIComponent("/account")}` }).end();
          return;
        }
        if (isAdminRoute && (!user || !adminEmails.has(user.email.toLowerCase()))) {
          response.writeHead(user ? 403 : 302, user ? {} : { Location: "/" }).end(user ? "Administrator access is required." : "");
          return;
        }
        if (isTweedleRoute && !user) {
          response.writeHead(302, { Location: `/?returnTo=${encodeURIComponent("/tweedle")}` }).end();
          return;
        }
        const routes = {
          "/": "/index.html",
          "/account": "/account.html",
          "/account/": "/account.html",
          "/admin": "/admin.html",
          "/admin/": "/admin.html",
        };
        const tweedlePath = isTweedleRoute
          ? pathname === "/tweedle" || pathname === "/tweedle/" ? "/index.html" : pathname.slice("/tweedle".length)
          : null;
        const requestedPath = isTweedleRoute ? tweedlePath : routes[pathname] || pathname;
        const publicRoot = isTweedleRoute ? TWEEDLE_PUBLIC_DIR : PUBLIC_DIR;
        const filePath = path.resolve(publicRoot, `.${requestedPath}`);
        if (!filePath.startsWith(`${publicRoot}${path.sep}`) && filePath !== path.join(publicRoot, "index.html")) {
          response.writeHead(403).end("Forbidden");
          return;
        }
        const fileName = path.basename(filePath);
        const adminAsset = ["admin.html", "admin.js", "admin.css"].includes(fileName);
        const accountAsset = ["account.html", "account.js", "account.css"].includes(fileName);
        if (adminAsset && (!user || !adminEmails.has(user.email.toLowerCase()))) {
          response.writeHead(user ? 403 : 302, user ? {} : { Location: "/" }).end(user ? "Administrator access is required." : "");
          return;
        }
        if (accountAsset && !user) {
          response.writeHead(302, { Location: `/?returnTo=${encodeURIComponent("/account")}` }).end();
          return;
        }
        const allowedFiles = isTweedleRoute
          ? ["index.html", "styles.css", "app.js"]
          : ["index.html", "styles.css", "auth.js", "account.html", "account.css", "account.js", "admin.html", "admin.css", "admin.js"];
        if (!allowedFiles.includes(fileName)) {
          response.writeHead(404).end("Not found");
          return;
        }
        fs.readFile(filePath, (error, content) => {
          if (error) {
            response.writeHead(error.code === "ENOENT" ? 404 : 500).end("Not found");
            return;
          }
          const extension = path.extname(filePath);
          const types = { ".css": "text/css; charset=utf-8", ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8" };
          response.writeHead(200, {
            "Content-Type": types[extension] || "application/octet-stream",
            "Cache-Control": "no-store",
            "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
            "Referrer-Policy": "no-referrer",
          });
          response.end(content);
        });
        return;
      }

      sendJson(response, 404, { error: "Not found." }, headers);
    } catch (error) {
      if (error.status) {
        sendJson(response, error.status, { error: error.message }, headers);
        return;
      }
      console.error("Scomputing ID request failed:", error.message);
      sendJson(response, 500, { error: "The account service could not complete that request." }, headers);
    }
  });

  server.on("close", () => db.close());
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3200);
  const host = process.env.HOST || (process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1");
  createServer().listen(port, host, () => {
    console.log(`Scomputing ID is listening on ${host}:${port}`);
  });
}

module.exports = { createServer };
