const appShell = document.getElementById("appShell");
const accountScreen = document.getElementById("accountScreen");
const accountForm = document.getElementById("accountForm");
const accountEmail = document.getElementById("accountEmail");
const accountEmailLabel = document.getElementById("accountEmailLabel");
const accountPassword = document.getElementById("accountPassword");
const accountPasswordLabel = document.getElementById("accountPasswordLabel");
const accountError = document.getElementById("accountError");
const accountMessage = document.getElementById("accountMessage");
const accountSubmit = document.getElementById("accountSubmit");
const accountTitle = document.getElementById("accountTitle");
const accountIntro = document.getElementById("accountIntro");
const accountFootnote = document.getElementById("accountFootnote");
const authTabs = document.getElementById("authTabs");
const forgotPasswordButton = document.getElementById("forgotPasswordButton");
const backToSignIn = document.getElementById("backToSignIn");
const signinTab = document.getElementById("signinTab");
const signupTab = document.getElementById("signupTab");
const ownerSetupCode = document.getElementById("ownerSetupCode");
const ownerCodeLabel = document.getElementById("ownerCodeLabel");
const chat = document.getElementById("chat");
const welcome = document.getElementById("welcome");
const messages = document.getElementById("messages");
const composer = document.getElementById("composer");
const prompt = document.getElementById("prompt");
const sendButton = document.getElementById("sendButton");
const newChat = document.getElementById("newChat");
const sidebar = document.getElementById("sidebar");
const menuButton = document.getElementById("menuButton");
const usage = document.querySelector(".usage");
const usageCount = document.getElementById("usageCount");
const usageLabel = document.getElementById("usageLabel");
const usageBar = document.getElementById("usageBar");
const profileEmail = document.getElementById("profileEmail");
const profilePlan = document.getElementById("profilePlan");
const modeLabel = document.getElementById("modeLabel");
const onboardingModal = document.getElementById("onboardingModal");
const onboardingSubmit = document.getElementById("onboardingSubmit");
const onboardingError = document.getElementById("onboardingError");
const useCaseDetails = document.getElementById("useCaseDetails");
const plansModal = document.getElementById("plansModal");
const plansDescription = document.getElementById("plansDescription");
const billingError = document.getElementById("billingError");

let conversation = [];
let currentUser = null;
let authMode = "login";
let resetToken = "";
let selectedUseCase = "";
let checkoutInProgress = false;

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The request failed.");
  return data;
}

function showAuth(message = "") {
  currentUser = null;
  appShell.hidden = true;
  accountScreen.hidden = false;
  resetToken = "";
  setAuthMode("login");
  accountError.textContent = message;
  accountError.hidden = !message;
  accountEmail.focus();
}

function setAuthMode(mode) {
  authMode = mode;
  const signup = mode === "signup";
  const forgot = mode === "forgot";
  const reset = mode === "reset";
  const tabsVisible = !forgot && !reset;
  authTabs.hidden = !tabsVisible;
  signinTab.classList.toggle("active", mode === "login");
  signupTab.classList.toggle("active", signup);
  signinTab.setAttribute("aria-selected", String(mode === "login"));
  signupTab.setAttribute("aria-selected", String(signup));
  accountTitle.textContent = forgot
    ? "Reset your password."
    : reset
      ? "Choose a new password."
      : "A little more momentum.";
  accountIntro.textContent = forgot
    ? "Enter your email and we’ll send a link to reset your password."
    : reset
      ? "Your reset link is ready. Choose a new password for your account."
      : "Sign in or create your account to start thinking, creating, and building with Vortex.";
  accountEmail.hidden = reset;
  accountEmailLabel.hidden = reset;
  accountEmail.required = !reset;
  accountPassword.hidden = forgot;
  accountPasswordLabel.hidden = forgot;
  accountPassword.required = !forgot;
  accountPasswordLabel.textContent = reset ? "New password" : "Password";
  accountSubmit.innerHTML = signup
    ? 'Create account <span>→</span>'
    : forgot
      ? 'Send reset link <span>→</span>'
      : reset
        ? 'Change password <span>→</span>'
        : 'Sign in <span>→</span>';
  accountPassword.autocomplete = signup || reset ? "new-password" : "current-password";
  accountPassword.minLength = signup || reset ? 10 : 1;
  ownerSetupCode.hidden = !signup;
  ownerCodeLabel.hidden = !signup;
  forgotPasswordButton.hidden = mode !== "login";
  backToSignIn.hidden = !forgot && !reset;
  accountFootnote.hidden = forgot || reset;
  accountError.hidden = true;
  accountMessage.hidden = true;
  if (reset) accountPassword.focus();
  else accountEmail.focus();
}

function updateUsage() {
  if (!currentUser) return;
  profileEmail.textContent = currentUser.email;
  profilePlan.textContent = currentUser.owner ? "Owner · Unlimited" : `${currentUser.planName} plan`;
  usage.classList.toggle("unlimited", currentUser.dailyLimit === null);
  if (currentUser.dailyLimit === null) {
    usageLabel.textContent = "Owner access";
    usageCount.textContent = "Unlimited";
    usageBar.style.width = "100%";
  } else {
    usageLabel.textContent = "Daily usage";
    usageCount.textContent = `${currentUser.usage} / ${currentUser.dailyLimit}`;
    usageBar.style.width = `${Math.min(100, (currentUser.usage / currentUser.dailyLimit) * 100)}%`;
  }
}

function renderPlans() {
  document.getElementById("ownerBenefit").hidden = !currentUser?.owner;
  document.getElementById("proPlanCard").hidden = Boolean(currentUser?.owner);
  document.getElementById("proMaxPlanCard").hidden = Boolean(currentUser?.owner);
  const manageBilling = document.getElementById("manageBilling");
  manageBilling.hidden = !currentUser?.hasSubscription;
  plansDescription.textContent = currentUser?.owner
    ? "You already have the complete Vortex AI experience."
    : currentUser?.hasSubscription
      ? "Your subscription is active. Manage or change your plan securely in Stripe."
      : "Pick a plan that fits the way you work. Cancel any time.";

  document.querySelectorAll(".plan-button").forEach((button) => {
    button.disabled = Boolean(currentUser?.hasSubscription || currentUser?.owner || checkoutInProgress);
    if (currentUser?.hasSubscription && button.dataset.plan === currentUser.plan) {
      button.innerHTML = "Current plan";
    } else if (currentUser?.hasSubscription) {
      button.innerHTML = "Change in billing portal";
    } else {
      button.innerHTML = `${button.dataset.plan === "pro_max" ? "Get Pro Max" : "Get Pro"} <span>→</span>`;
    }
  });
}

function setUser(user) {
  currentUser = user;
  accountScreen.hidden = true;
  appShell.hidden = false;
  updateUsage();
  if (user.needsOnboarding) onboardingModal.hidden = false;
  else {
    onboardingModal.hidden = true;
    prompt.focus();
  }
  renderPlans();
  modeLabel.textContent = currentUser.aiMode === "live" ? "LIVE" : "DEMO";
  handleCheckoutReturn();
}

function showToast(message) {
  document.querySelector(".billing-toast")?.remove();
  const toast = document.createElement("div");
  toast.className = "billing-toast";
  toast.textContent = message;
  document.body.appendChild(toast);
  window.setTimeout(() => toast.remove(), 6000);
}

async function handleCheckoutReturn() {
  const params = new URLSearchParams(location.search);
  const status = params.get("checkout");
  if (!status) return;
  history.replaceState({}, "", location.pathname);
  if (status === "success") {
    showToast("Payment complete. Your plan is being activated…");
    for (let attempt = 0; attempt < 15; attempt += 1) {
      try {
        const result = await api("/api/me");
        if (result.user?.plan !== "free") {
          setUser(result.user);
          showToast(`${result.user.planName} is ready. Enjoy Vortex AI!`);
          return;
        }
      } catch {
        break;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 2000));
    }
  } else {
    showToast("Checkout canceled. You can choose a plan whenever you’re ready.");
  }
}

function formatMessage(value) {
  const safe = value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;",
  })[character]);
  return safe.split(/\n{2,}/).map((paragraph) => `<p>${paragraph.replace(/\n/g, "<br>")}</p>`).join("");
}

function addMessage(role, content) {
  const row = document.createElement("div");
  row.className = `message ${role}`;
  row.innerHTML = `
    ${role === "assistant" ? '<span class="message-avatar">V</span>' : ""}
    <div class="message-body">${formatMessage(content)}</div>
    ${role === "user" ? '<span class="message-avatar">Y</span>' : ""}
  `;
  messages.appendChild(row);
  chat.scrollTop = chat.scrollHeight;
  return row;
}

function addTyping() {
  const row = document.createElement("div");
  row.className = "message assistant";
  row.innerHTML = '<span class="message-avatar">V</span><div class="message-body"><div class="typing"><i></i><i></i><i></i></div></div>';
  messages.appendChild(row);
  chat.scrollTop = chat.scrollHeight;
  return row;
}

async function sendMessage(text) {
  if (!text.trim() || sendButton.disabled) return;

  welcome.classList.add("hidden");
  prompt.value = "";
  prompt.style.height = "20px";
  conversation.push({ role: "user", content: text.trim() });
  addMessage("user", text.trim());
  sendButton.disabled = true;
  const typing = addTyping();

  try {
    const data = await api("/api/chat", {
      method: "POST",
      body: JSON.stringify({ messages: conversation }),
    });
    typing.remove();
    conversation.push({ role: "assistant", content: data.reply });
    addMessage("assistant", data.reply);
    currentUser = data.user;
    updateUsage();
    if (data.mode === "live") modeLabel.textContent = "LIVE";
  } catch (error) {
    typing.remove();
    addMessage("assistant", error.message);
    if (/sign in/i.test(error.message)) showAuth("Your session expired. Please sign in again.");
  } finally {
    sendButton.disabled = false;
    prompt.focus();
  }
}

async function initialize() {
  const params = new URLSearchParams(location.search);
  resetToken = params.get("resetToken") || "";
  if (resetToken) {
    history.replaceState({}, "", location.pathname);
    accountScreen.hidden = false;
    appShell.hidden = true;
    setAuthMode("reset");
    return;
  }
  try {
    const result = await api("/api/me");
    if (result.user) setUser(result.user);
    else showAuth();
  } catch {
    showAuth("Vortex AI couldn’t connect to the server. Please try again.");
  }
}

signinTab.addEventListener("click", () => setAuthMode("login"));
signupTab.addEventListener("click", () => setAuthMode("signup"));
forgotPasswordButton.addEventListener("click", () => setAuthMode("forgot"));
backToSignIn.addEventListener("click", () => setAuthMode("login"));

accountForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  accountError.hidden = true;
  accountSubmit.disabled = true;
  try {
    if (authMode === "forgot") {
      await api("/api/password-reset/request", {
        method: "POST",
        body: JSON.stringify({ email: accountEmail.value }),
      });
      accountMessage.textContent = "If an account exists for that email, a password reset link will be sent.";
      accountMessage.hidden = false;
    } else if (authMode === "reset") {
      await api("/api/password-reset/confirm", {
        method: "POST",
        body: JSON.stringify({ token: resetToken, password: accountPassword.value }),
      });
      resetToken = "";
      accountPassword.value = "";
      setAuthMode("login");
      accountMessage.textContent = "Your password has been changed. Sign in with your new password.";
      accountMessage.hidden = false;
    } else {
      const result = await api(`/api/${authMode === "signup" ? "signup" : "login"}`, {
        method: "POST",
        body: JSON.stringify({
          email: accountEmail.value,
          password: accountPassword.value,
          ownerSetupToken: ownerSetupCode.value,
        }),
      });
      accountPassword.value = "";
      ownerSetupCode.value = "";
      setUser(result.user);
    }
  } catch (error) {
    accountError.textContent = error.message;
    accountError.hidden = false;
  } finally {
    accountSubmit.disabled = false;
  }
});

document.querySelectorAll("[data-use-case]").forEach((button) => {
  button.addEventListener("click", () => {
    selectedUseCase = button.dataset.useCase;
    document.querySelectorAll("[data-use-case]").forEach((option) => {
      const selected = option === button;
      option.classList.toggle("selected", selected);
      option.setAttribute("aria-pressed", String(selected));
    });
    onboardingSubmit.disabled = false;
    onboardingError.hidden = true;
  });
});

onboardingSubmit.addEventListener("click", async () => {
  if (!selectedUseCase) return;
  onboardingSubmit.disabled = true;
  onboardingError.hidden = true;
  const details = useCaseDetails.value.trim();
  try {
    const result = await api("/api/onboarding", {
      method: "POST",
      body: JSON.stringify({ useCase: details ? `${selectedUseCase}. ${details}` : selectedUseCase }),
    });
    currentUser = result.user;
    onboardingModal.hidden = true;
    updateUsage();
    prompt.focus();
  } catch (error) {
    onboardingError.textContent = error.message;
    onboardingError.hidden = false;
    onboardingSubmit.disabled = false;
  }
});

composer.addEventListener("submit", (event) => {
  event.preventDefault();
  sendMessage(prompt.value);
});

prompt.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    sendMessage(prompt.value);
  }
});

prompt.addEventListener("input", () => {
  prompt.style.height = "20px";
  prompt.style.height = `${Math.min(prompt.scrollHeight, 130)}px`;
});

document.querySelectorAll("[data-prompt]").forEach((button) => {
  button.addEventListener("click", () => sendMessage(button.dataset.prompt));
});

newChat.addEventListener("click", () => {
  conversation = [];
  messages.innerHTML = "";
  welcome.classList.remove("hidden");
  sidebar.classList.remove("open");
  prompt.focus();
});

menuButton.addEventListener("click", () => sidebar.classList.toggle("open"));
document.getElementById("profileButton").addEventListener("click", () => {
  renderPlans();
  plansModal.hidden = false;
  billingError.hidden = true;
});
document.getElementById("closePlans").addEventListener("click", () => { plansModal.hidden = true; });
plansModal.addEventListener("click", (event) => {
  if (event.target === plansModal) plansModal.hidden = true;
});

document.querySelectorAll(".plan-button").forEach((button) => {
  button.addEventListener("click", async () => {
    if (!currentUser || checkoutInProgress) return;
    checkoutInProgress = true;
    billingError.hidden = true;
    renderPlans();
    try {
      const result = await api("/api/checkout", {
        method: "POST",
        body: JSON.stringify({ plan: button.dataset.plan }),
      });
      location.assign(result.url);
    } catch (error) {
      billingError.textContent = error.message;
      billingError.hidden = false;
    } finally {
      checkoutInProgress = false;
      renderPlans();
    }
  });
});

document.getElementById("manageBilling").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  billingError.hidden = true;
  try {
    const result = await api("/api/billing-portal", { method: "POST", body: "{}" });
    location.assign(result.url);
  } catch (error) {
    billingError.textContent = error.message;
    billingError.hidden = false;
    button.disabled = false;
  }
});

document.getElementById("logoutButton").addEventListener("click", async () => {
  await api("/api/logout", { method: "POST", body: "{}" });
  plansModal.hidden = true;
  conversation = [];
  messages.innerHTML = "";
  showAuth();
});

document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    newChat.click();
  }
  if (event.key === "Escape") {
    sidebar.classList.remove("open");
    plansModal.hidden = true;
  }
});

initialize();
