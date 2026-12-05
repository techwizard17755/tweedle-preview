const feedback = document.querySelector("#account-feedback");
let walletBalance = 0;

async function api(url, options = {}) {
  const response = await fetch(url, { credentials: "same-origin", ...options });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "The account service could not complete that request.");
  return result;
}

function showFeedback(message, isError = false) {
  feedback.textContent = message;
  feedback.classList.toggle("error", isError);
}

function renderProducts(products) {
  const grid = document.querySelector("#store-grid");
  grid.replaceChildren();
  if (!products.length) {
    grid.innerHTML = '<div class="empty-state">No products are available right now.</div>';
    return;
  }
  for (const product of products) {
    const card = document.createElement("article");
    card.className = "store-card";
    const title = document.createElement("h3");
    title.textContent = product.name;
    const description = document.createElement("p");
    description.textContent = product.description;
    const bottom = document.createElement("div");
    bottom.className = "store-bottom";
    const price = document.createElement("span");
    price.textContent = `${product.coinPrice.toLocaleString()} Scoin`;
    const button = document.createElement("button");
    button.className = "buy-button";
    button.type = "button";
    button.textContent = "Get access";
    button.disabled = walletBalance < product.coinPrice;
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await api("/api/store/purchase", {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
          body: JSON.stringify({ productId: product.id }),
        });
        showFeedback(`${product.name} added to your access.`);
        await loadAccount();
      } catch (error) {
        showFeedback(error.message, true);
        button.disabled = walletBalance < product.coinPrice;
      }
    });
    bottom.append(price, button);
    card.append(title, description, bottom);
    grid.append(card);
  }
}

function renderRows(container, entries, emptyMessage, renderItem) {
  container.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = emptyMessage;
    container.append(empty);
    return;
  }
  for (const entry of entries) container.append(renderItem(entry));
}

async function loadAccount() {
  const [session, wallet, store, access] = await Promise.all([
    api("/api/session"), api("/api/wallet"), api("/api/store"), api("/api/entitlements"),
  ]);
  if (!session.user) {
    window.location.replace("/?returnTo=%2Faccount");
    return;
  }
  document.querySelector("#account-email").textContent = session.user.email;
  document.querySelector("#manage-link").hidden = !session.user.isAdmin;
  walletBalance = wallet.balance;
  document.querySelector("#coin-balance").textContent = walletBalance.toLocaleString();
  renderProducts(store.products);
  renderRows(document.querySelector("#entitlement-list"), access.entitlements, "No active access yet.", (item) => {
    const row = document.createElement("div");
    row.className = "entitlement-row";
    const name = document.createElement("strong");
    name.textContent = item.name;
    const expiry = document.createElement("span");
    expiry.textContent = item.expiresAt ? `Until ${new Date(item.expiresAt).toLocaleDateString()}` : "Permanent";
    row.append(name, expiry);
    return row;
  });
  renderRows(document.querySelector("#ledger-list"), wallet.entries, "Your wallet history will appear here.", (entry) => {
    const row = document.createElement("div");
    row.className = "ledger-row";
    const note = document.createElement("span");
    note.textContent = entry.note || entry.kind;
    const amount = document.createElement("strong");
    amount.className = entry.delta > 0 ? "credit" : "debit";
    amount.textContent = `${entry.delta > 0 ? "+" : ""}${entry.delta.toLocaleString()} Scoin`;
    const date = document.createElement("time");
    date.textContent = new Date(entry.createdAt).toLocaleDateString();
    row.append(note, amount, date);
    return row;
  });
}

document.querySelector("#redeem-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = document.querySelector("#redeem-code");
  try {
    const result = await api("/api/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: input.value }),
    });
    input.value = "";
    showFeedback(`${result.amount.toLocaleString()} Scoin added. Your balance is ${result.balance.toLocaleString()} Scoin.`);
    await loadAccount();
  } catch (error) {
    showFeedback(error.message, true);
  }
});

document.querySelector("#signout-button").addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    window.location.replace("/");
  } catch (error) {
    showFeedback(error.message, true);
  }
});

loadAccount().catch((error) => showFeedback(error.message, true));
