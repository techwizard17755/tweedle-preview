const form = document.querySelector("#auth-form");
const nameField = document.querySelector("#name-field");
const nameInput = document.querySelector("#name");
const emailInput = document.querySelector("#email");
const passwordInput = document.querySelector("#password");
const submitButton = document.querySelector("#submit-button");
const errorBox = document.querySelector("#form-error");
let mode = "signup";

function setMode(nextMode) {
  mode = nextMode;
  const signingUp = mode === "signup";
  document.querySelector("#form-title").textContent = signingUp ? "Create your account" : "Welcome back";
  document.querySelector("#form-intro").textContent = signingUp
    ? "Start with one account for your Scomputing apps."
    : "Sign in to continue to your Scomputing apps.";
  nameField.hidden = !signingUp;
  nameInput.required = signingUp;
  passwordInput.autocomplete = signingUp ? "new-password" : "current-password";
  document.querySelector("#password-hint").hidden = !signingUp;
  submitButton.innerHTML = signingUp ? "Create Scomputing ID <span>→</span>" : "Sign in <span>→</span>";
  document.querySelector("#switch-prompt").textContent = signingUp ? "Already have an account?" : "New to Scomputing?";
  document.querySelector("#mode-switch").textContent = signingUp ? "Sign in" : "Create an account";
  errorBox.hidden = true;
}

document.querySelector("#mode-switch").addEventListener("click", () => setMode(mode === "signup" ? "login" : "signup"));

function showSignedIn(user) {
  document.querySelector("#auth-form").hidden = true;
  document.querySelector(".switch-copy").hidden = true;
  document.querySelector(".card-footer").hidden = true;
  document.querySelector("#form-title").hidden = true;
  document.querySelector("#form-intro").hidden = true;
  document.querySelector("#signed-in-panel").hidden = false;
  document.querySelector("#signed-in-name").textContent = `${user.name} · ${user.email}`;
  document.querySelector("#manage-link").hidden = !user.isAdmin;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  errorBox.hidden = true;
  submitButton.disabled = true;
  const returnTo = new URLSearchParams(window.location.search).get("returnTo") || "";
  const payload = {
    name: nameInput.value,
    email: emailInput.value,
    password: passwordInput.value,
    returnTo,
  };
  try {
    const response = await fetch(`/api/${mode}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not complete sign-in.");
    window.location.replace(result.returnTo || "/");
  } catch (error) {
    errorBox.textContent = error.message || "The account service is unavailable.";
    errorBox.hidden = false;
  } finally {
    submitButton.disabled = false;
  }
});

setMode("signup");
fetch("/api/session", { credentials: "same-origin" })
  .then((response) => {
    if (!response.ok) throw new Error("Could not check the account session.");
    return response.json();
  })
  .then((result) => {
    if (result.user) showSignedIn(result.user);
  })
  .catch((error) => {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  });

document.querySelector("#signout-button").addEventListener("click", async () => {
  try {
    const response = await fetch("/api/logout", { method: "POST", credentials: "same-origin" });
    if (!response.ok) throw new Error("Could not sign out.");
    document.querySelector("#signed-in-panel").hidden = true;
    document.querySelector("#auth-form").hidden = false;
    document.querySelector(".switch-copy").hidden = false;
    document.querySelector(".card-footer").hidden = false;
    document.querySelector("#form-title").hidden = false;
    document.querySelector("#form-intro").hidden = false;
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  }
});
