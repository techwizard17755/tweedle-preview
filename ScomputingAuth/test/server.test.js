const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { DatabaseSync } = require("node:sqlite");
const { createServer } = require("../server");

const origin = "http://127.0.0.1:3200";

async function withServer(run, options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "scomputing-auth-"));
  const server = createServer({
    dataDir,
    clientOrigins: new Set([origin]),
    redirectOrigins: new Set(["http://127.0.0.1:3003"]),
    ...options,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await run({ baseUrl, dataDir });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

test("signup stores a password hash in SQLite, sets a session, and accepts only registered return origins", async () => {
  await withServer(async ({ baseUrl, dataDir }) => {
    const response = await fetch(`${baseUrl}/api/signup`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Alex Morgan", email: "Alex@example.com", password: "a-strong-password", returnTo: "http://127.0.0.1:3003/" }),
    });
    assert.equal(response.status, 201);
    assert.equal(response.headers.get("access-control-allow-origin"), origin);
    assert.match(response.headers.get("set-cookie"), /HttpOnly/);
    assert.match(response.headers.get("set-cookie"), /SameSite=Strict/);
    const result = await response.json();
    assert.deepEqual(
      { name: result.user.name, email: result.user.email, isAdmin: result.user.isAdmin },
      { name: "Alex Morgan", email: "alex@example.com", isAdmin: false },
    );
    assert.equal(result.returnTo, "http://127.0.0.1:3003/");
    const db = new DatabaseSync(path.join(dataDir, "scomputing.sqlite"));
    const stored = db.prepare("SELECT password_hash AS passwordHash FROM users WHERE email = ?").get("alex@example.com");
    assert.notEqual(stored.passwordHash, "a-strong-password");
    db.close();
    const session = await fetch(`${baseUrl}/api/session`, {
      headers: { Origin: origin, Cookie: response.headers.get("set-cookie").split(";")[0] },
    });
    const sessionResult = await session.json();
    assert.equal(sessionResult.user.name, "Alex Morgan");
    assert.equal(sessionResult.user.email, "alex@example.com");
    assert.equal(sessionResult.user.balance, 0);
  });

  test("admin-only Scoin codes and gifts are ledgered, redeem codes are one-use, and purchases are idempotent", async () => {
    await withServer(async ({ baseUrl, dataDir }) => {
      const signup = async (email, password = "a-strong-password") => {
        const response = await fetch(`${baseUrl}/api/signup`, {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: JSON.stringify({ name: email.split("@")[0], email, password }),
        });
        return { response, cookie: response.headers.get("set-cookie").split(";")[0] };
      };
      const adminAccount = await signup("owner@example.com");
      const userAccount = await signup("member@example.com");
      const asAdmin = (url, options = {}) => fetch(`${baseUrl}${url}`, {
        ...options,
        headers: { Origin: origin, Cookie: adminAccount.cookie, ...(options.headers || {}) },
      });
      const asUser = (url, options = {}) => fetch(`${baseUrl}${url}`, {
        ...options,
        headers: { Origin: origin, Cookie: userAccount.cookie, ...(options.headers || {}) },
      });

      assert.equal((await asAdmin("/api/admin/summary")).status, 403);
      const codesResponse = await fetch(`${baseUrl}/api/admin/codes`, {
        method: "POST",
        headers: { Origin: origin, Cookie: adminAccount.cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ amount: 300, count: 1, expiresInDays: null }),
      });
      assert.equal(codesResponse.status, 403);
    }, { adminEmails: new Set(["configured-owner@example.com"]) });

    await withServer(async ({ baseUrl, dataDir }) => {
      const signup = async (email) => {
        const response = await fetch(`${baseUrl}/api/signup`, {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: JSON.stringify({ name: email.split("@")[0], email, password: "a-strong-password" }),
        });
        return { response, cookie: response.headers.get("set-cookie").split(";")[0] };
      };
      const adminAccount = await signup("owner@example.com");
      const userAccount = await signup("member@example.com");
      const asAdmin = (url, options = {}) => fetch(`${baseUrl}${url}`, {
        ...options,
        headers: { Origin: origin, Cookie: adminAccount.cookie, ...(options.headers || {}) },
      });
      const asUser = (url, options = {}) => fetch(`${baseUrl}${url}`, {
        ...options,
        headers: { Origin: origin, Cookie: userAccount.cookie, ...(options.headers || {}) },
      });

      const codesResponse = await asAdmin("/api/admin/codes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: 300, count: 1, expiresInDays: null }),
      });
      assert.equal(codesResponse.status, 201);
      const issued = await codesResponse.json();
      assert.equal(issued.codes.length, 1);
      const code = issued.codes[0];

      const db = new DatabaseSync(path.join(dataDir, "scomputing.sqlite"));
      const storedCode = db.prepare("SELECT code_hash AS codeHash FROM redeem_codes").get();
      assert.notEqual(storedCode.codeHash, code);
      db.close();

      const redemption = await asUser("/api/redeem", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      assert.equal(redemption.status, 200);
      assert.equal((await redemption.json()).balance, 300);
      const repeatedRedemption = await asUser("/api/redeem", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      assert.equal(repeatedRedemption.status, 409);

      const gift = await asAdmin("/api/admin/gifts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "member@example.com", amount: 100, note: "Launch gift" }),
      });
      assert.equal(gift.status, 201);
      assert.equal((await gift.json()).balance, 400);

      const purchaseOptions = {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": "purchase-test-001" },
        body: JSON.stringify({ productId: "theme-collection" }),
      };
      const purchase = await asUser("/api/store/purchase", purchaseOptions);
      assert.equal(purchase.status, 200);
      assert.equal((await purchase.json()).balance, 150);
      const retried = await asUser("/api/store/purchase", purchaseOptions);
      assert.equal(retried.status, 200);
      assert.equal((await retried.json()).alreadyProcessed, true);

      assert.equal((await asUser("/api/wallet")).status, 200);
      assert.equal((await asUser("/api/admin/summary")).status, 403);
      assert.equal((await asUser("/api/transfer")).status, 404);
      const audit = await asAdmin("/api/admin/audit");
      assert.equal(audit.status, 200);
      assert.equal((await audit.json()).entries.length, 3);
    }, { adminEmails: new Set(["owner@example.com"]) });
  });
});

test("signup rejects duplicate accounts and invalid password lengths", async () => {
  await withServer(async ({ baseUrl }) => {
    const signup = (email, password) => fetch(`${baseUrl}/api/signup`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Alex", email, password }),
    });
    assert.equal((await signup("alex@example.com", "a-strong-password")).status, 201);
    assert.equal((await signup("alex@example.com", "another-strong-password")).status, 409);
    assert.equal((await signup("sam@example.com", "short")).status, 400);
    const malformed = await fetch(`${baseUrl}/api/signup`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: "null",
    });
    assert.equal(malformed.status, 400);
    const simultaneous = await Promise.all([
      signup("race@example.com", "another-strong-password"),
      signup("race@example.com", "another-strong-password"),
    ]);
    assert.deepEqual(simultaneous.map((response) => response.status).sort(), [201, 409]);
  });
});

test("login checks credentials, logout revokes the session, and untrusted origins are rejected", async () => {
  await withServer(async ({ baseUrl }) => {
    await fetch(`${baseUrl}/api/signup`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Alex", email: "alex@example.com", password: "a-strong-password" }),
    });
    const login = await fetch(`${baseUrl}/api/login`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ email: "alex@example.com", password: "wrong-password" }),
    });
    assert.equal(login.status, 401);
    const success = await fetch(`${baseUrl}/api/login`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ email: "alex@example.com", password: "a-strong-password" }),
    });
    assert.equal(success.status, 200);
    const cookie = success.headers.get("set-cookie").split(";")[0];
    const logout = await fetch(`${baseUrl}/api/logout`, {
      method: "POST",
      headers: { Origin: origin, Cookie: cookie },
    });
    assert.equal(logout.status, 200);
    const session = await fetch(`${baseUrl}/api/session`, { headers: { Origin: origin, Cookie: cookie } });
    assert.deepEqual(await session.json(), { user: null });
    const blocked = await fetch(`${baseUrl}/api/session`, { headers: { Origin: "https://example.invalid" } });
    assert.equal(blocked.status, 403);
  });
});

test("authenticated members can create direct and community conversations and exchange persistent messages", async () => {
  await withServer(async ({ baseUrl }) => {
    const signup = async (name, email) => {
      const response = await fetch(`${baseUrl}/api/signup`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, password: "a-strong-password" }),
      });
      assert.equal(response.status, 201);
      return response.headers.get("set-cookie").split(";")[0];
    };
    const ownerCookie = await signup("Alex Morgan", "alex@example.com");
    const memberCookie = await signup("Maya Chen", "maya@example.com");
    const outsiderCookie = await signup("Jordan Lee", "jordan@example.com");
    const request = (cookie, url, options = {}) => fetch(`${baseUrl}${url}`, {
      ...options,
      headers: {
        Origin: origin,
        Cookie: cookie,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.headers || {}),
      },
    });

    assert.equal((await fetch(`${baseUrl}/api/chat/conversations`)).status, 401);
    const direct = await request(ownerCookie, "/api/chat/conversations/direct", {
      method: "POST",
      body: JSON.stringify({ email: "maya@example.com" }),
    });
    assert.equal(direct.status, 201);
    const directConversation = (await direct.json()).conversation;
    assert.equal(directConversation.displayName, "Maya Chen");

    const duplicateDirect = await request(ownerCookie, "/api/chat/conversations/direct", {
      method: "POST",
      body: JSON.stringify({ email: "maya@example.com" }),
    });
    assert.equal(duplicateDirect.status, 200);
    assert.equal((await duplicateDirect.json()).conversation.id, directConversation.id);
    assert.equal((await request(outsiderCookie, `/api/chat/conversations/${directConversation.id}/messages`)).status, 404);
    const outsiderMessage = await request(outsiderCookie, `/api/chat/conversations/${directConversation.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "Not a member" }),
    });
    assert.equal(outsiderMessage.status, 404);

    const streamController = new AbortController();
    const streamResponse = await request(memberCookie, "/api/chat/events", { signal: streamController.signal });
    assert.equal(streamResponse.status, 200);
    assert.match(streamResponse.headers.get("content-type"), /text\/event-stream/);
    const reader = streamResponse.body.getReader();
    const decoder = new TextDecoder();
    let eventData = "";
    const pendingEvent = (async () => {
      while (!eventData.includes("event: message.created")) {
        const { value, done } = await reader.read();
        assert.equal(done, false);
        eventData += decoder.decode(value, { stream: true });
      }
    })();

    const firstMessage = await request(ownerCookie, `/api/chat/conversations/${directConversation.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "Hello Maya" }),
    });
    assert.equal(firstMessage.status, 201);
    const firstMessageResult = (await firstMessage.json()).message;
    assert.equal(firstMessageResult.senderName, "Alex Morgan");
    await pendingEvent;
    assert.match(eventData, /Hello Maya/);
    streamController.abort();
    const directHistory = await request(memberCookie, `/api/chat/conversations/${directConversation.id}/messages`);
    assert.deepEqual((await directHistory.json()).messages.map((message) => message.text), ["Hello Maya"]);

    const communityResponse = await request(ownerCookie, "/api/chat/conversations/community", {
      method: "POST",
      body: JSON.stringify({ name: "Design circle" }),
    });
    assert.equal(communityResponse.status, 201);
    const community = (await communityResponse.json()).conversation;
    assert.equal(community.displayName, "Design circle");
    const invite = await request(ownerCookie, `/api/chat/conversations/${community.id}/members`, {
      method: "POST",
      body: JSON.stringify({ email: "maya@example.com" }),
    });
    assert.equal(invite.status, 201);
    const unauthorizedInvite = await request(memberCookie, `/api/chat/conversations/${community.id}/members`, {
      method: "POST",
      body: JSON.stringify({ email: "jordan@example.com" }),
    });
    assert.equal(unauthorizedInvite.status, 404);
    assert.equal((await request(memberCookie, `/api/chat/conversations/${community.id}/messages`)).status, 200);
    assert.equal((await request(outsiderCookie, `/api/chat/conversations/${community.id}/messages`)).status, 404);

    const invalidMessage = await request(ownerCookie, `/api/chat/conversations/${community.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "   " }),
    });
    assert.equal(invalidMessage.status, 400);
    const sentCommunityMessage = await request(ownerCookie, `/api/chat/conversations/${community.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "Welcome to the community." }),
    });
    assert.equal(sentCommunityMessage.status, 201);
    const ownerConversations = await request(ownerCookie, "/api/chat/conversations");
    assert.equal((await ownerConversations.json()).conversations.length, 2);
  });
});

test("Tweedle is served from the authenticated account origin", async () => {
  await withServer(async ({ baseUrl }) => {
    const health = await fetch(`${baseUrl}/api/healthz`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: "ok" });
    const signedOut = await fetch(`${baseUrl}/tweedle`, { redirect: "manual" });
    assert.equal(signedOut.status, 302);
    assert.match(signedOut.headers.get("location"), /returnTo=%2Ftweedle/);
    const signup = await fetch(`${baseUrl}/api/signup`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Alex Morgan", email: "alex@example.com", password: "a-strong-password" }),
    });
    const cookie = signup.headers.get("set-cookie").split(";")[0];
    const page = await fetch(`${baseUrl}/tweedle`, { headers: { Cookie: cookie } });
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy"), /connect-src 'self'/);
    assert.match(await page.text(), /Tweedle/);
    const script = await fetch(`${baseUrl}/tweedle/app.js`, { headers: { Cookie: cookie } });
    assert.equal(script.status, 200);
    assert.match(await script.text(), /EventSource/);
  });
});

test("the public HTTPS origin forwarded by Render can use the same-origin API", async () => {
  await withServer(async ({ baseUrl }) => {
    const port = new URL(baseUrl).port;
    const response = await new Promise((resolve, reject) => {
      const request = http.request({
        host: "127.0.0.1",
        port,
        path: "/api/signup",
        method: "POST",
        headers: {
          Origin: "https://tweedle.example",
          Host: "tweedle.example",
          "X-Forwarded-Proto": "https",
          "Content-Type": "application/json",
        },
      }, (result) => {
        const chunks = [];
        result.on("data", (chunk) => chunks.push(chunk));
        result.on("end", () => resolve({
          status: result.statusCode,
          headers: result.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        }));
      });
      request.on("error", reject);
      request.end(JSON.stringify({ name: "Alex Morgan", email: "alex@example.com", password: "a-strong-password" }));
    });
    assert.equal(response.status, 201);
    assert.equal(response.headers["access-control-allow-origin"], "https://tweedle.example");
    assert.match(response.headers["set-cookie"].join(";"), /HttpOnly/);
  });
});
