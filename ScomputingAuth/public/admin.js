const feedback = document.querySelector("#admin-feedback");

async function api(url, options = {}) {
  const response = await fetch(url, { credentials: "same-origin", ...options });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "The management service could not complete that request.");
  return result;
}

function showFeedback(message, isError = false) {
  feedback.textContent = message;
  feedback.classList.toggle("error", isError);
}

function createTextCell(text, tag = "td") {
  const cell = document.createElement(tag);
  cell.textContent = text;
  return cell;
}

function renderSummary(summary) {
  const cards = [
    ["Accounts", summary.usersCount.toLocaleString()],
    ["Scoin in wallets", summary.outstanding.toLocaleString()],
    ["Unredeemed codes", summary.codesCount.toLocaleString()],
  ];
  const grid = document.querySelector("#summary-grid");
  grid.replaceChildren();
  for (const [label, value] of cards) {
    const card = document.createElement("div");
    card.className = "summary-card";
    card.append(createTextCell(label, "span"), createTextCell(value, "strong"));
    grid.append(card);
  }
}

function renderProducts(products) {
  const container = document.querySelector("#product-list");
  container.replaceChildren();
  for (const product of products) {
    const row = document.createElement("form");
    row.className = "product-row";
    row.dataset.productId = product.id;
    const details = document.createElement("div");
    const name = createTextCell(product.name, "strong");
    const description = createTextCell(product.durationDays ? `${product.kind} · ${product.durationDays} days` : `${product.kind} · permanent`, "small");
    details.append(name, description);
    const price = document.createElement("input");
    price.type = "number";
    price.name = "coinPrice";
    price.min = "0";
    price.max = "1000000";
    price.value = String(product.coinPrice);
    price.setAttribute("aria-label", `${product.name} Scoin price`);
    const activeLabel = document.createElement("label");
    const active = document.createElement("input");
    active.type = "checkbox";
    active.name = "active";
    active.checked = Boolean(product.active);
    activeLabel.append(active, document.createTextNode("Live"));
    const save = document.createElement("button");
    save.type = "submit";
    save.textContent = "Save";
    row.append(details, price, activeLabel, save);
    row.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      try {
        await api(`/api/admin/products/${encodeURIComponent(product.id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ coinPrice: Number(price.value), active: active.checked }),
        });
        showFeedback(`${product.name} updated.`);
      } catch (error) {
        showFeedback(error.message, true);
      } finally {
        save.disabled = false;
      }
    });
    container.append(row);
  }
}

function renderUsers(users) {
  const body = document.querySelector("#user-list");
  body.replaceChildren();
  for (const user of users) {
    const row = document.createElement("tr");
    row.append(
      createTextCell(`${user.name} · ${user.email}`),
      createTextCell(new Date(user.createdAt).toLocaleDateString()),
      createTextCell(`${user.balance.toLocaleString()} Scoin`),
    );
    body.append(row);
  }
  if (!users.length) {
    const row = document.createElement("tr");
    const empty = createTextCell("No accounts found.");
    empty.colSpan = 3;
    row.append(empty);
    body.append(row);
  }
}

function renderCodes(codes) {
  const body = document.querySelector("#code-list");
  body.replaceChildren();
  for (const code of codes) {
    const row = document.createElement("tr");
    const status = code.redeemedAt ? `Redeemed by ${code.redeemedBy}` : code.expiresAt && code.expiresAt <= Date.now() ? "Expired" : "Available";
    row.append(
      createTextCell(code.id.slice(0, 8)),
      createTextCell(`${code.amount.toLocaleString()} Scoin`),
      createTextCell(code.expiresAt ? new Date(code.expiresAt).toLocaleDateString() : "No expiry"),
      createTextCell(status),
    );
    body.append(row);
  }
  if (!codes.length) {
    const row = document.createElement("tr");
    const empty = createTextCell("No codes created yet.");
    empty.colSpan = 4;
    row.append(empty);
    body.append(row);
  }
}

function renderAudit(entries) {
  const list = document.querySelector("#audit-list");
  list.replaceChildren();
  for (const entry of entries) {
    const row = document.createElement("div");
    row.className = "audit-row";
    const action = createTextCell(`${entry.action.replaceAll(".", " ")} · ${entry.actor}`, "span");
    const details = createTextCell(`${JSON.stringify(entry.details)} · ${new Date(entry.createdAt).toLocaleString()}`, "span");
    row.append(action, details);
    list.append(row);
  }
  if (!entries.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "Administrative actions will appear here.";
    list.append(empty);
  }
}

async function loadAdmin() {
  const [summary, products, users, codes, audit] = await Promise.all([
    api("/api/admin/summary"),
    api("/api/admin/products"),
    api("/api/admin/users"),
    api("/api/admin/codes"),
    api("/api/admin/audit"),
  ]);
  renderSummary(summary);
  renderProducts(products.products);
  renderUsers(users.users);
  renderCodes(codes.codes);
  renderAudit(audit.entries);
}

document.querySelector("#codes-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector("button[type=submit]");
  const values = new FormData(form);
  submit.disabled = true;
  try {
    const result = await api("/api/admin/codes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        amount: Number(values.get("amount")),
        count: Number(values.get("count")),
        expiresInDays: values.get("expiresInDays") || null,
      }),
    });
    document.querySelector("#issued-code-list").value = result.codes.join("\n");
    document.querySelector("#issued-codes").hidden = false;
    showFeedback(`${result.count} one-time code${result.count === 1 ? "" : "s"} created. Copy them now; they cannot be viewed again.`);
    await loadAdmin();
  } catch (error) {
    showFeedback(error.message, true);
  } finally {
    submit.disabled = false;
  }
});

document.querySelector("#copy-codes").addEventListener("click", async () => {
  const codes = document.querySelector("#issued-code-list");
  try {
    await navigator.clipboard.writeText(codes.value);
    showFeedback("Codes copied to clipboard.");
  } catch {
    codes.focus();
    codes.select();
    showFeedback("Select and copy the codes; clipboard access was unavailable.", true);
  }
});

document.querySelector("#gift-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector("button[type=submit]");
  const values = new FormData(form);
  submit.disabled = true;
  try {
    const result = await api("/api/admin/gifts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: values.get("email"),
        amount: Number(values.get("amount")),
        note: values.get("note"),
      }),
    });
    form.reset();
    showFeedback(`${result.amount.toLocaleString()} Scoin gifted to ${result.recipient.email}.`);
    await loadAdmin();
  } catch (error) {
    showFeedback(error.message, true);
  } finally {
    submit.disabled = false;
  }
});

let searchTimer;
document.querySelector("#user-search").addEventListener("input", (event) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    try {
      const users = await api(`/api/admin/users?q=${encodeURIComponent(event.target.value)}`);
      renderUsers(users.users);
    } catch (error) {
      showFeedback(error.message, true);
    }
  }, 200);
});

document.querySelector("#signout-button").addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST" });
    window.location.replace("/");
  } catch (error) {
    showFeedback(error.message, true);
  }
});

loadAdmin().catch((error) => showFeedback(error.message, true));
