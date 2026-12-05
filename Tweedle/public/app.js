let conversations = [];
let currentUser = null;
let activeId = localStorage.getItem("tweedle.active");
let toastTimer;
let messageLoadToken = 0;
const messagesEl = document.querySelector("#messages");
const input = document.querySelector("#message-input");
const detailsPanel = document.querySelector("#details-panel");
const modal = document.querySelector("#modal-backdrop");

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function initials(name) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("").toUpperCase();
}

function avatarClass(id) {
  const colors = ["plum", "teal", "coral", "blue", "copper", "green", "violet"];
  const hash = Array.from(String(id)).reduce((total, char) => total + char.charCodeAt(0), 0);
  return `avatar-${colors[hash % colors.length]}`;
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  const result = response.headers.get("content-type")?.includes("application/json")
    ? await response.json()
    : {};
  if (response.status === 401) {
    window.location.assign(`/?returnTo=${encodeURIComponent("/tweedle")}`);
    throw new Error("Sign in to continue.");
  }
  if (!response.ok) throw new Error(result.error || "The request could not be completed.");
  return result;
}

function activeConversation() {
  return conversations.find((conversation) => conversation.id === activeId) || null;
}

function showToast(message) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 3500);
}

function showModal(title, copy, actions = []) {
  document.querySelector("#modal-title").textContent = title;
  document.querySelector("#modal-copy").textContent = copy;
  const actionContainer = document.querySelector("#modal-actions");
  actionContainer.className = "modal-actions";
  actionContainer.replaceChildren(...actions.map((action) => {
    const button = document.createElement(action.href ? "a" : "button");
    button.className = `modal-action${action.primary ? " primary" : ""}`;
    button.textContent = action.label;
    if (action.href) button.href = action.href;
    else button.addEventListener("click", action.onClick || (() => modal.classList.add("hidden")));
    return button;
  }));
  modal.classList.remove("hidden");
}

function renderConversationList(filter = "") {
  const list = document.querySelector("#conversation-list");
  const matching = conversations
    .filter((conversation) => conversation.kind === "direct")
    .filter((conversation) => `${conversation.displayName} ${conversation.lastMessage || ""}`.toLowerCase().includes(filter.toLowerCase()));
  list.innerHTML = matching.length ? matching.map((conversation) => `
    <button class="conversation-row ${conversation.id === activeId ? "active" : ""}" data-conversation="${escapeHtml(conversation.id)}">
      <span class="mini-avatar ${avatarClass(conversation.id)}">${escapeHtml(initials(conversation.displayName))}<i class="presence-dot"></i></span>
      <span class="conversation-info"><strong>${escapeHtml(conversation.displayName)}</strong><small>${escapeHtml(conversation.lastMessage || "Start a conversation")}</small></span>
    </button>`).join("") : `<p class="empty-list">${filter ? "No matching conversations." : "Your direct messages will appear here."}</p>`;
  list.querySelectorAll("[data-conversation]").forEach((button) => {
    button.addEventListener("click", () => selectConversation(button.dataset.conversation));
  });
}

function renderCommunityList(filter = "") {
  const list = document.querySelector("#community-list");
  const matching = conversations
    .filter((conversation) => conversation.kind === "community")
    .filter((conversation) => conversation.displayName.toLowerCase().includes(filter.toLowerCase()));
  list.innerHTML = matching.length ? matching.map((conversation) => `
    <button class="community-link ${conversation.id === activeId ? "active" : ""}" data-conversation="${escapeHtml(conversation.id)}">
      <span class="community-glyph lilac">✳</span> ${escapeHtml(conversation.displayName)}
    </button>`).join("") : `<p class="empty-list">${filter ? "No matching communities." : "Create a community to get started."}</p>`;
  list.querySelectorAll("[data-conversation]").forEach((button) => {
    button.addEventListener("click", () => selectConversation(button.dataset.conversation));
  });
}

function renderConversationListViews() {
  const filter = document.querySelector("#chat-search").value;
  renderConversationList(filter);
  renderCommunityList(filter);
}

function renderMessages(conversation, messages) {
  const name = conversation.displayName;
  const isCommunity = conversation.kind === "community";
  const avatar = initials(name) || "T";
  const color = avatarClass(conversation.id);
  document.querySelector("#active-avatar").textContent = avatar;
  document.querySelector("#active-avatar").className = `conversation-avatar ${color}`;
  document.querySelector("#active-name").textContent = name;
  document.querySelector("#active-subtitle").textContent = isCommunity
    ? `${conversation.memberCount} ${conversation.memberCount === 1 ? "member" : "members"}`
    : "Direct message";
  document.querySelector("#breadcrumb-current").textContent = isCommunity ? name : "Messages";
  input.placeholder = `Message ${isCommunity ? "#" : ""}${name}…`;
  document.querySelector("#detail-avatar").textContent = avatar;
  document.querySelector("#detail-avatar").className = `detail-avatar ${color}`;
  document.querySelector("#detail-name").textContent = name;
  document.querySelector("#detail-handle").textContent = isCommunity
    ? `${conversation.memberCount} ${conversation.memberCount === 1 ? "member" : "members"}`
    : "Scomputing ID member";
  document.querySelector("#invite-member").classList.toggle("hidden", !isCommunity || conversation.createdBy !== currentUser.id);
  input.disabled = false;
  document.querySelector("#send-button").disabled = false;
  const memberCount = Number(conversation.memberCount) || 0;
  document.querySelector("#team-button").innerHTML = `<span>${memberCount}</span>`;
  document.querySelector("#team-button").setAttribute("aria-label", `${memberCount} conversation members`);
  const content = messages.length ? messages : [{
    senderName: "Tweedle", senderId: "", text: "This conversation is ready. Send a message to get things started.", createdAt: null,
  }];
  messagesEl.innerHTML = content.map((message) => {
    const own = message.senderId === currentUser.id;
    const time = message.createdAt
      ? new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" }).format(new Date(message.createdAt))
      : "";
    return `<article class="message ${own ? "own" : ""}">
      <div class="message-avatar ${avatarClass(message.senderId || conversation.id)}">${escapeHtml(initials(message.senderName) || "T")}</div>
      <div class="message-body"><div class="message-meta"><strong>${escapeHtml(message.senderName)}</strong>${time ? `<time>${escapeHtml(time)}</time>` : ""}</div>
        <div class="bubble"><p>${escapeHtml(message.text)}</p></div>
      </div>
    </article>`;
  }).join("");
  document.querySelector("#message-area").scrollTop = document.querySelector("#message-area").scrollHeight;
  renderConversationListViews();
}

async function refreshConversations() {
  const result = await api("/api/chat/conversations");
  conversations = result.conversations;
  if (!conversations.some((conversation) => conversation.id === activeId)) {
    activeId = conversations[0]?.id || null;
    if (activeId) localStorage.setItem("tweedle.active", activeId);
    else localStorage.removeItem("tweedle.active");
  }
  renderConversationListViews();
  if (activeId) await refreshMessages();
  else renderEmptyConversation();
}

function renderEmptyConversation() {
  document.querySelector("#active-avatar").textContent = "t";
  document.querySelector("#active-avatar").className = "conversation-avatar avatar-violet";
  document.querySelector("#active-name").textContent = "Your conversations";
  document.querySelector("#active-subtitle").textContent = "Start a direct message or create a community";
  document.querySelector("#breadcrumb-current").textContent = "Messages";
  document.querySelector("#detail-name").textContent = "Tweedle";
  document.querySelector("#detail-handle").textContent = "Your Scomputing ID";
  document.querySelector("#detail-avatar").textContent = "t";
  document.querySelector("#detail-avatar").className = "detail-avatar avatar-violet";
  document.querySelector("#invite-member").classList.add("hidden");
  input.disabled = true;
  input.placeholder = "Create or select a conversation to send a message";
  document.querySelector("#send-button").disabled = true;
  document.querySelector("#team-button").innerHTML = "<span>0</span>";
  document.querySelector("#team-button").setAttribute("aria-label", "No conversation members");
  messagesEl.innerHTML = `<p class="empty-conversation">No conversations yet. Use + next to Direct messages or Your communities to get started.</p>`;
}

async function refreshMessages() {
  const loadToken = ++messageLoadToken;
  const conversation = activeConversation();
  if (!conversation) {
    renderEmptyConversation();
    return;
  }
  const result = await api(`/api/chat/conversations/${encodeURIComponent(conversation.id)}/messages`);
  if (loadToken !== messageLoadToken || conversation.id !== activeId) return;
  renderMessages(conversation, result.messages);
}

async function selectConversation(id) {
  activeId = id;
  localStorage.setItem("tweedle.active", id);
  document.querySelector("#sidebar").classList.remove("open");
  await refreshMessages();
}

async function createDirectMessage() {
  const email = window.prompt("Enter the email address of the Scomputing ID member.");
  if (!email?.trim()) return;
  try {
    const result = await api("/api/chat/conversations/direct", {
      method: "POST",
      body: JSON.stringify({ email: email.trim() }),
    });
    await refreshConversations();
    await selectConversation(result.conversation.id);
  } catch (error) {
    showToast(error.message);
  }
}

async function createCommunity() {
  const name = window.prompt("Choose a name for your community.");
  if (!name?.trim()) return;
  try {
    const result = await api("/api/chat/conversations/community", {
      method: "POST",
      body: JSON.stringify({ name: name.trim() }),
    });
    await refreshConversations();
    await selectConversation(result.conversation.id);
    showToast("Community created. Only invited members can see it.");
  } catch (error) {
    showToast(error.message);
  }
}

async function inviteCommunityMember() {
  const conversation = activeConversation();
  if (!conversation || conversation.kind !== "community") return;
  const email = window.prompt("Enter the email address of the Scomputing ID member to invite.");
  if (!email?.trim()) return;
  try {
    await api(`/api/chat/conversations/${encodeURIComponent(conversation.id)}/members`, {
      method: "POST",
      body: JSON.stringify({ email: email.trim() }),
    });
    await refreshConversations();
    showToast("Member added to the community.");
  } catch (error) {
    showToast(error.message);
  }
}

document.querySelector("#composer-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = input.value.trim();
  const conversation = activeConversation();
  if (!text || !conversation) return;
  const sendButton = document.querySelector("#send-button");
  sendButton.disabled = true;
  try {
    await api(`/api/chat/conversations/${encodeURIComponent(conversation.id)}/messages`, {
      method: "POST",
      body: JSON.stringify({ text }),
    });
    input.value = "";
    input.style.height = "auto";
    await refreshConversations();
  } catch (error) {
    showToast(error.message);
  } finally {
    sendButton.disabled = false;
  }
});

input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    document.querySelector("#composer-form").requestSubmit();
  }
});
input.addEventListener("input", () => {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
});
document.querySelector("#chat-search").addEventListener("input", renderConversationListViews);
document.querySelector("#attach-button").addEventListener("click", () => showToast("File sharing is not enabled yet."));
document.querySelector("#emoji-button").addEventListener("click", () => {
  input.value += " ✨";
  input.focus();
});
document.querySelector("#voice-call").addEventListener("click", () => showToast("Voice calls are not enabled yet."));
document.querySelector("#video-call").addEventListener("click", () => showToast("Video calls are not enabled yet."));
document.querySelector("#theme-button").addEventListener("click", () => {
  const themes = ["dark", "light", "ocean", "sunset", "forest"];
  const current = document.documentElement.dataset.theme || "dark";
  const next = themes[(themes.indexOf(current) + 1) % themes.length];
  document.documentElement.dataset.theme = next;
  localStorage.setItem("tweedle.theme", next);
  showToast(`Theme changed to ${next}.`);
});
document.querySelector("#details-toggle").addEventListener("click", () => detailsPanel.classList.toggle("open"));
document.querySelector("#close-details").addEventListener("click", () => detailsPanel.classList.remove("open"));
document.querySelector("#mobile-menu").addEventListener("click", () => document.querySelector("#sidebar").classList.toggle("open"));
document.querySelector("#sso-button").addEventListener("click", () => {
  showModal("Scomputing ID", `Signed in as ${currentUser.name} (${currentUser.email}).`, [
    { label: "Account & Scoin", href: "/account" },
    { label: "Sign out", onClick: async () => {
      try {
        await api("/api/logout", { method: "POST", body: JSON.stringify({}) });
        window.location.assign("/");
      } catch (error) {
        showToast(error.message);
      }
    } },
    { label: "Done", primary: true },
  ]);
});
document.querySelector("#new-message").addEventListener("click", createDirectMessage);
document.querySelector("#new-community").addEventListener("click", createCommunity);
document.querySelector("#invite-member").addEventListener("click", inviteCommunityMember);
document.querySelectorAll(".space-link").forEach((button) => button.addEventListener("click", () => {
  document.querySelectorAll(".space-link").forEach((link) => link.classList.remove("selected"));
  button.classList.add("selected");
  if (button.dataset.view !== "messages" && button.dataset.view !== "communities") {
    showToast(`${button.textContent.trim()} is not available yet.`);
  }
}));
document.querySelector("#conversation-search").addEventListener("click", async () => {
  const conversation = activeConversation();
  const query = window.prompt("Search messages in this conversation.");
  if (!conversation || !query?.trim()) return;
  try {
    const result = await api(`/api/chat/conversations/${encodeURIComponent(conversation.id)}/messages?limit=100`);
    const matches = result.messages.filter((message) => message.text.toLowerCase().includes(query.trim().toLowerCase())).length;
    showToast(matches ? `${matches} matching message${matches === 1 ? "" : "s"} found in the latest 100 messages.` : "No messages matched in the latest 100 messages.");
  } catch (error) {
    showToast(error.message);
  }
});
document.querySelector("#view-files").addEventListener("click", () => showToast("File sharing is not enabled yet."));
document.querySelector("#view-pins").addEventListener("click", () => showToast("Pinned messages are not enabled yet."));
document.querySelector("#view-profile").addEventListener("click", () => showToast("Member profiles are coming soon."));
document.querySelector("#edit-about").addEventListener("click", () => showToast("Profile editing is coming soon."));
document.querySelector("#workspace-switch").addEventListener("click", () => showToast("This is your Scomputing workspace."));
document.querySelector("#workspace-menu").addEventListener("click", () => showToast("Workspace settings are coming soon."));
document.querySelector("#add-space").addEventListener("click", createCommunity);
document.querySelector("#team-button").addEventListener("click", () => {
  const conversation = activeConversation();
  showToast(conversation ? `${conversation.memberCount} member${conversation.memberCount === 1 ? "" : "s"} in this conversation.` : "Start a conversation to see its members.");
});
document.querySelector("#profile-menu").addEventListener("click", () => {
  showModal(currentUser.name, currentUser.email, [
    { label: "Account & Scoin", href: "/account", primary: true },
    { label: "Close" },
  ]);
});
document.querySelector("#modal-close").addEventListener("click", () => modal.classList.add("hidden"));
modal.addEventListener("click", (event) => { if (event.target === modal) modal.classList.add("hidden"); });
document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    document.querySelector("#chat-search").focus();
  }
  if (event.key === "Escape") modal.classList.add("hidden");
});

const savedTheme = localStorage.getItem("tweedle.theme");
if (savedTheme) document.documentElement.dataset.theme = savedTheme;
fetch("/api/session", { credentials: "same-origin" })
  .then(async (response) => {
    if (!response.ok) throw new Error("Unable to check your Scomputing ID session.");
    const result = await response.json();
    if (!result.user) {
      window.location.assign(`/?returnTo=${encodeURIComponent("/tweedle")}`);
      return;
    }
    currentUser = result.user;
    document.querySelector(".profile-copy strong").textContent = currentUser.name;
    document.querySelector(".profile-copy small").textContent = "Scomputing ID";
    document.querySelector("#profile-avatar").textContent = initials(currentUser.name);
    document.querySelector("#sso-button").textContent = "S ID · signed in";
    await refreshConversations();
    const events = new EventSource("/api/chat/events");
    events.addEventListener("open", () => {
      document.querySelector(".connection-status").innerHTML = "<i></i> Live";
      refreshConversations().catch((error) => showToast(error.message));
    });
    events.addEventListener("error", () => {
      document.querySelector(".connection-status").textContent = "Reconnecting…";
    });
    events.addEventListener("message.created", () => {
      refreshConversations().catch((error) => showToast(error.message));
    });
    events.addEventListener("conversation.created", () => {
      refreshConversations().catch((error) => showToast(error.message));
    });
  })
  .catch((error) => {
    showToast(error.message);
    if (!window.location.pathname.startsWith("/")) window.location.assign("/");
  });
