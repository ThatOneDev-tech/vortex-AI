const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");

loadEnvironmentFile();

const port = Number(process.env.PORT || 3000);
const publicDir = path.join(__dirname, "public");
const COOKIE_NAME = "vortex_session";
const SESSION_DURATION = 30 * 24 * 60 * 60 * 1000;
const PASSWORD_RESET_DURATION = 30 * 60 * 1000;
const MAX_BODY_BYTES = 1024 * 1024;
const PLANS = {
  free: { name: "Free", dailyLimit: 25 },
  pro: { name: "Pro", dailyLimit: 1000, price: 1000 },
  pro_max: { name: "Pro Max", dailyLimit: 5000, price: 2000 },
};

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

function createServer(options = {}) {
  const config = {
    dataFile: options.dataFile || process.env.VORTEX_DATA_FILE || path.join(__dirname, "data", "accounts.json"),
    ownerEmail: (options.ownerEmail ?? process.env.VORTEX_OWNER_EMAIL ?? "").trim().toLowerCase(),
    ownerSetupToken: options.ownerSetupToken ?? process.env.VORTEX_OWNER_SETUP_TOKEN ?? "",
    appUrl: options.appUrl ?? process.env.VORTEX_APP_URL ?? `http://localhost:${port}`,
    stripeSecretKey: options.stripeSecretKey ?? process.env.STRIPE_SECRET_KEY ?? "",
    stripeWebhookSecret: options.stripeWebhookSecret ?? process.env.STRIPE_WEBHOOK_SECRET ?? "",
    resendApiKey: options.resendApiKey ?? process.env.RESEND_API_KEY ?? "",
    emailFrom: options.emailFrom ?? process.env.VORTEX_EMAIL_FROM ?? "",
    aiApiKey: options.aiApiKey ?? process.env.VORTEX_AI_API_KEY ?? "",
    aiBaseUrl: options.aiBaseUrl ?? process.env.VORTEX_AI_BASE_URL ?? "https://api.openai.com/v1",
    aiModel: options.aiModel ?? process.env.VORTEX_AI_MODEL ?? "gpt-4o-mini",
    copilotEnabled: options.copilotEnabled ?? process.env.VORTEX_COPILOT_ENABLED === "true",
    spawn: options.spawn ?? spawn,
    secureCookies: options.secureCookies ?? process.env.NODE_ENV === "production",
    fetch: options.fetch ?? globalThis.fetch,
  };
  const appUrl = new URL(config.appUrl);
  if (!["http:", "https:"].includes(appUrl.protocol)) {
    throw new Error("VORTEX_APP_URL must use HTTP or HTTPS.");
  }
  config.appUrl = appUrl.origin;
  if (config.ownerEmail && !config.ownerSetupToken) {
    throw new Error("VORTEX_OWNER_SETUP_TOKEN is required when VORTEX_OWNER_EMAIL is set.");
  }

  const store = loadStore(config.dataFile);
  const sessions = new Map();
  const passwordResetRequests = new Map();

  function persistStore() {
    fs.mkdirSync(path.dirname(config.dataFile), { recursive: true });
    const temporaryFile = `${config.dataFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(temporaryFile, JSON.stringify(store, null, 2), { mode: 0o600 });
    fs.renameSync(temporaryFile, config.dataFile);
  }

  function json(res, status, payload, headers = {}) {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    });
    res.end(JSON.stringify(payload));
  }

  function sessionCookie(token, maxAge = SESSION_DURATION / 1000) {
    return `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${config.secureCookies ? "; Secure" : ""}`;
  }

  function getCurrentUser(req) {
    const cookies = Object.fromEntries(
      (req.headers.cookie || "").split(";").map((part) => {
        const index = part.indexOf("=");
        return index < 0
          ? [part.trim(), ""]
          : [part.slice(0, index).trim(), part.slice(index + 1).trim()];
      })
    );
    const token = cookies[COOKIE_NAME];
    if (!token) return null;
    const session = sessions.get(token);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      sessions.delete(token);
      return null;
    }
    return Object.values(store.users).find((user) => user.id === session.userId) || null;
  }

  function issueSession(user, res) {
    const token = crypto.randomBytes(32).toString("base64url");
    sessions.set(token, { userId: user.id, expiresAt: Date.now() + SESSION_DURATION });
    res.setHeader("Set-Cookie", sessionCookie(token));
  }

  function getPlan(user) {
    return user.owner ? { name: "Owner", key: "owner", dailyLimit: Infinity } : PLANS[user.plan] || PLANS.free;
  }

  function getUsage(user) {
    const today = new Date().toISOString().slice(0, 10);
    if (!user.usage || user.usage.date !== today) user.usage = { date: today, count: 0 };
    return user.usage;
  }

  function publicUser(user) {
    const plan = getPlan(user);
    const usage = getUsage(user);
    return {
      email: user.email,
      plan: plan.key || user.plan || "free",
      planName: plan.name,
      owner: Boolean(user.owner),
      dailyLimit: Number.isFinite(plan.dailyLimit) ? plan.dailyLimit : null,
      usage: usage.count,
      needsOnboarding: !user.useCase,
      hasSubscription: Boolean(user.subscriptionId),
      aiMode: config.aiApiKey || config.copilotEnabled ? "live" : "demo",
    };
  }

  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        const error = new Error("Request body is too large.");
        error.status = 413;
        throw error;
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async function readJson(req) {
    const raw = await readBody(req);
    try {
      return JSON.parse(raw.toString("utf8"));
    } catch {
      const error = new Error("Invalid JSON.");
      error.status = 400;
      throw error;
    }
  }

  function validateSameOrigin(req) {
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) {
      const error = new Error("Cross-origin requests are not allowed.");
      error.status = 403;
      throw error;
    }
    if (req.headers["sec-fetch-site"] === "cross-site") {
      const error = new Error("Cross-origin requests are not allowed.");
      error.status = 403;
      throw error;
    }
  }

  function requireUser(req, res) {
    const user = getCurrentUser(req);
    if (!user) {
      json(res, 401, { error: "Please sign in to continue." });
      return null;
    }
    return user;
  }

  async function handleSignup(req, res) {
    validateSameOrigin(req);
    const payload = await readJson(req);
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    const password = typeof payload.password === "string" ? payload.password : "";

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      json(res, 400, { error: "Enter a valid email address." });
      return;
    }
    if (password.length < 10 || password.length > 128) {
      json(res, 400, { error: "Choose a password between 10 and 128 characters." });
      return;
    }
    if (store.users[email]) {
      json(res, 409, { error: "An account with that email already exists. Sign in instead." });
      return;
    }

    const isOwner = email === config.ownerEmail;
    if (isOwner && !safeEqual(String(payload.ownerSetupToken || ""), config.ownerSetupToken)) {
      json(res, 403, { error: "The owner setup code is missing or incorrect." });
      return;
    }

    const salt = crypto.randomBytes(16);
    const passwordHash = await new Promise((resolve, reject) => {
      crypto.scrypt(password, salt, 64, (error, key) => error ? reject(error) : resolve(key.toString("hex")));
    });
    const user = {
      id: crypto.randomUUID(),
      email,
      salt: salt.toString("hex"),
      passwordHash,
      createdAt: new Date().toISOString(),
      useCase: "",
      owner: isOwner,
      plan: "free",
      usage: { date: new Date().toISOString().slice(0, 10), count: 0 },
      customerId: "",
      subscriptionId: "",
      processedEvents: [],
    };
    store.users[email] = user;
    persistStore();
    issueSession(user, res);
    json(res, 201, { user: publicUser(user) });
  }

  async function handleLogin(req, res) {
    validateSameOrigin(req);
    const payload = await readJson(req);
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    const password = typeof payload.password === "string" ? payload.password : "";
    const user = store.users[email];
    if (!user || password.length > 128) {
      json(res, 401, { error: "Email or password is incorrect." });
      return;
    }
    const candidate = await new Promise((resolve, reject) => {
      crypto.scrypt(password, Buffer.from(user.salt, "hex"), 64, (error, key) => error ? reject(error) : resolve(key));
    });
    if (!safeEqual(candidate, Buffer.from(user.passwordHash, "hex"))) {
      json(res, 401, { error: "Email or password is incorrect." });
      return;
    }
    issueSession(user, res);
    json(res, 200, { user: publicUser(user) });
  }

  async function sendPasswordResetEmail(user, token) {
    const resetUrl = new URL("/", config.appUrl);
    resetUrl.searchParams.set("resetToken", token);
    let response;
    try {
      response = await config.fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.resendApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: config.emailFrom,
          to: [user.email],
          subject: "Reset your Vortex AI password",
          text: `Use this link to reset your Vortex AI password. It expires in 30 minutes:\n\n${resetUrl}\n\nIf you didn’t request this, you can ignore this email.`,
          html: `<p>Use the link below to reset your Vortex AI password. It expires in 30 minutes.</p><p><a href="${resetUrl}">Reset your password</a></p><p>If you didn’t request this, you can ignore this email.</p>`,
        }),
      });
    } catch (error) {
      console.error(`Resend password reset request failed: ${error.message}`);
      return false;
    }
    if (!response.ok) {
      console.error(`Resend password reset request failed with status ${response.status}.`);
      return false;
    }
    return true;
  }

  async function handlePasswordResetRequest(req, res) {
    validateSameOrigin(req);
    if (!config.resendApiKey || !config.emailFrom) {
      const error = new Error("Password reset email is not configured. Set RESEND_API_KEY and VORTEX_EMAIL_FROM.");
      error.status = 503;
      throw error;
    }

    const payload = await readJson(req);
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      json(res, 400, { error: "Enter a valid email address." });
      return;
    }

    const now = Date.now();
    const clientAddress = req.socket.remoteAddress || "unknown";
    const requestKey = `${clientAddress}:${email}`;
    for (const [address, requestedAt] of passwordResetRequests) {
      if (now - requestedAt >= 60_000) passwordResetRequests.delete(address);
    }
    if (now - (passwordResetRequests.get(requestKey) || 0) >= 60_000) {
      passwordResetRequests.set(requestKey, now);
      const user = store.users[email];
      if (user) {
        const token = crypto.randomBytes(32).toString("base64url");
        user.passwordReset = {
          tokenHash: crypto.createHash("sha256").update(token).digest("hex"),
          expiresAt: now + PASSWORD_RESET_DURATION,
        };
        persistStore();
        await sendPasswordResetEmail(user, token);
      }
    }

    json(res, 200, {
      message: "If an account exists for that email, a password reset link will be sent.",
    });
  }

  async function handlePasswordResetConfirm(req, res) {
    validateSameOrigin(req);
    const payload = await readJson(req);
    const token = typeof payload.token === "string" ? payload.token : "";
    const password = typeof payload.password === "string" ? payload.password : "";
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      json(res, 400, { error: "This password reset link is invalid or has expired." });
      return;
    }
    if (password.length < 10 || password.length > 128) {
      json(res, 400, { error: "Choose a password between 10 and 128 characters." });
      return;
    }

    const tokenHash = crypto.createHash("sha256").update(token).digest();
    const user = Object.values(store.users).find((account) =>
      account.passwordReset &&
      account.passwordReset.expiresAt > Date.now() &&
      safeEqual(Buffer.from(account.passwordReset.tokenHash, "hex"), tokenHash)
    );
    if (!user) {
      json(res, 400, { error: "This password reset link is invalid or has expired." });
      return;
    }

    const salt = crypto.randomBytes(16);
    user.salt = salt.toString("hex");
    user.passwordHash = await new Promise((resolve, reject) => {
      crypto.scrypt(password, salt, 64, (error, key) => error ? reject(error) : resolve(key.toString("hex")));
    });
    delete user.passwordReset;
    persistStore();
    for (const [sessionToken, session] of sessions) {
      if (session.userId === user.id) sessions.delete(sessionToken);
    }
    json(res, 200, { message: "Your password has been changed. Please sign in." });
  }

  function runCopilotReply(messages, useCase) {
    const prompt = [
      "You are Vortex AI, a thoughtful, capable assistant.",
      "Be clear, warm, direct, and genuinely useful.",
      "Break complex tasks into practical steps and be honest about uncertainty.",
      `The user primarily uses AI for: ${useCase}`,
      "",
      "Conversation:",
      ...messages.map((message) => `${message.role === "assistant" ? "Assistant" : "User"}: ${message.content}`),
      "Assistant:",
    ].join("\n");

    return new Promise((resolve, reject) => {
      const child = config.spawn("copilot", ["-p", prompt, "--silent"], {
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        reject(new Error("Copilot did not respond before the timeout."));
      }, 120_000);

      child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
      child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          reject(new Error(stderr.trim() || `Copilot exited with code ${code}.`));
          return;
        }
        const reply = stdout.trim();
        if (!reply) {
          reject(new Error("Copilot returned an empty response."));
          return;
        }
        resolve(reply);
      });
    });
  }

  async function handleChat(req, res) {
    validateSameOrigin(req);
    const user = requireUser(req, res);
    if (!user) return;
    if (!user.useCase) {
      json(res, 403, { error: "Tell Vortex what you’ll use it for to get started.", code: "ONBOARDING_REQUIRED" });
      return;
    }

    const payload = await readJson(req);
    const messages = Array.isArray(payload.messages) ? payload.messages.slice(-40) : [];
    if (!messages.length || messages.some((message) =>
      !message || !["user", "assistant"].includes(message.role) ||
      typeof message.content !== "string" || message.content.length > 12000
    )) {
      json(res, 400, { error: "Messages must contain valid user or assistant text." });
      return;
    }

    const plan = getPlan(user);
    const usage = getUsage(user);
    if (Number.isFinite(plan.dailyLimit) && usage.count >= plan.dailyLimit) {
      json(res, 429, { error: "You’ve reached today’s message limit. Upgrade your plan or try again tomorrow.", code: "USAGE_LIMIT" });
      return;
    }
    if (!user.owner) {
      usage.count += 1;
      persistStore();
    }

    function refundReservedMessage() {
      if (!user.owner) {
        usage.count = Math.max(0, usage.count - 1);
        persistStore();
      }
    }

    let reply;
    let mode = "demo";
    if (config.aiApiKey) {
      try {
        const response = await config.fetch(`${config.aiBaseUrl.replace(/\/$/, "")}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${config.aiApiKey}`,
          },
          body: JSON.stringify({
            model: config.aiModel,
            messages: [
              {
                role: "system",
                content: [
                  "You are Vortex AI, a thoughtful, capable assistant.",
                  "Be clear, warm, direct, and genuinely useful. Give the answer first, then explain as needed.",
                  "Break complex tasks into practical steps. Ask a focused follow-up only when essential information is missing.",
                  "Adapt your examples, suggestions, and level of detail to what the user says they use AI for.",
                  "Be honest about uncertainty and limitations. Never invent sources, facts, or actions you did not take.",
                  `The user says they primarily use AI for: ${user.useCase}`,
                ].join(" "),
              },
              ...messages,
            ],
          }),
        });
        if (!response.ok) {
          console.error(`AI provider request failed with status ${response.status}.`);
          refundReservedMessage();
          json(res, 502, { error: "The AI provider could not complete this request. Please try again." });
          return;
        }
        const data = await response.json();
        reply = data.choices?.[0]?.message?.content;
        if (typeof reply !== "string" || !reply.trim()) {
          refundReservedMessage();
          json(res, 502, { error: "The AI provider returned an empty response. Please try again." });
          return;
        }
        mode = "live";
      } catch {
        refundReservedMessage();
        json(res, 502, { error: "Could not reach the AI provider. Please try again." });
        return;
      }
    } else if (config.copilotEnabled) {
      try {
        reply = await runCopilotReply(messages, user.useCase);
        mode = "live";
      } catch (error) {
        refundReservedMessage();
        console.error(`Copilot provider request failed: ${error.message}`);
        json(res, 502, { error: "The AI provider could not complete this request. Please try again." });
        return;
      }
    } else {
      reply = demoReply(messages);
    }

    json(res, 200, { reply, mode, user: publicUser(user) });
  }

  async function stripeRequest(endpoint, params) {
    if (!config.stripeSecretKey) {
      const error = new Error("Payments aren’t configured yet. Add STRIPE_SECRET_KEY to the server environment.");
      error.status = 503;
      throw error;
    }
    const response = await config.fetch(`https://api.stripe.com/v1/${endpoint}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.stripeSecretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(params),
    });
    const data = await response.json();
    if (!response.ok) {
      console.error(`Stripe ${endpoint} request failed with status ${response.status}.`);
      const error = new Error("Stripe could not complete the request. Check the server logs and payment configuration.");
      error.status = 502;
      throw error;
    }
    return data;
  }

  async function handleCheckout(req, res, user) {
    validateSameOrigin(req);
    const payload = await readJson(req);
    const planKey = payload.plan;
    const plan = PLANS[planKey];
    if (!plan?.price || user.owner) {
      json(res, 400, { error: "Choose a valid upgrade plan." });
      return;
    }
    const params = {
      mode: "subscription",
      success_url: `${config.appUrl}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${config.appUrl}/?checkout=cancelled`,
      "line_items[0][price_data][currency]": "usd",
      "line_items[0][price_data][unit_amount]": String(plan.price),
      "line_items[0][price_data][recurring][interval]": "month",
      "line_items[0][price_data][product_data][name]": `Vortex AI ${plan.name}`,
      "line_items[0][quantity]": "1",
      "metadata[userId]": user.id,
      "metadata[plan]": planKey,
      "subscription_data[metadata][userId]": user.id,
      "subscription_data[metadata][plan]": planKey,
    };
    if (user.customerId) params.customer = user.customerId;
    else params.customer_email = user.email;

    const session = await stripeRequest("checkout/sessions", params);
    if (!session.url) {
      json(res, 502, { error: "Stripe did not return a checkout link." });
      return;
    }
    json(res, 200, { url: session.url });
  }

  async function handlePortal(req, res, user) {
    validateSameOrigin(req);
    if (!user.customerId) {
      json(res, 400, { error: "There’s no active Stripe customer to manage yet." });
      return;
    }
    const session = await stripeRequest("billing_portal/sessions", {
      customer: user.customerId,
      return_url: `${config.appUrl}/`,
    });
    json(res, 200, { url: session.url });
  }

  async function handleWebhook(req, res) {
    if (!config.stripeWebhookSecret) {
      json(res, 503, { error: "Stripe webhook is not configured." });
      return;
    }
    const raw = await readBody(req);
    const signatureHeader = req.headers["stripe-signature"] || "";
    const signature = Object.fromEntries(signatureHeader.split(",").map((part) => {
      const separator = part.indexOf("=");
      return separator < 0 ? [part, ""] : [part.slice(0, separator), part.slice(separator + 1)];
    }));
    const timestamp = Number(signature.t);
    if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300) {
      json(res, 400, { error: "Invalid Stripe webhook timestamp." });
      return;
    }
    const expected = crypto.createHmac("sha256", config.stripeWebhookSecret)
      .update(`${signature.t}.${raw}`)
      .digest();
    const signatures = signatureHeader.split(",")
      .filter((part) => part.startsWith("v1="))
      .map((part) => Buffer.from(part.slice(3), "hex"));
    if (!signatures.some((candidate) => safeEqual(candidate, expected))) {
      json(res, 400, { error: "Invalid Stripe webhook signature." });
      return;
    }

    let event;
    try {
      event = JSON.parse(raw.toString("utf8"));
    } catch {
      json(res, 400, { error: "Invalid Stripe webhook JSON." });
      return;
    }
    if (store.processedEvents.includes(event.id)) {
      json(res, 200, { received: true });
      return;
    }

    const object = event.data?.object;
    const metadata = object?.metadata || {};
    let user = Object.values(store.users).find((account) =>
      account.id === metadata.userId || (object?.id && account.subscriptionId === object.id)
    );
    if (event.type === "checkout.session.completed" && user) {
      user.customerId = typeof object.customer === "string" ? object.customer : object.customer?.id || user.customerId;
      user.subscriptionId = typeof object.subscription === "string"
        ? object.subscription
        : object.subscription?.id || user.subscriptionId;
      if (PLANS[metadata.plan]) user.plan = metadata.plan;
    } else if (
      user &&
      ["customer.subscription.updated", "customer.subscription.deleted"].includes(event.type)
    ) {
      const active = event.type === "customer.subscription.updated" &&
        ["active", "trialing"].includes(object.status);
      user.plan = active && PLANS[metadata.plan] ? metadata.plan : "free";
      if (event.type === "customer.subscription.deleted") user.subscriptionId = "";
    }
    store.processedEvents.push(event.id);
    store.processedEvents = store.processedEvents.slice(-1000);
    persistStore();
    json(res, 200, { received: true });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (req.method === "GET" && url.pathname === "/api/me") {
        const user = getCurrentUser(req);
        json(res, 200, { user: user ? publicUser(user) : null });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/signup") {
        await handleSignup(req, res);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/login") {
        await handleLogin(req, res);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/password-reset/request") {
        await handlePasswordResetRequest(req, res);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/password-reset/confirm") {
        await handlePasswordResetConfirm(req, res);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/logout") {
        validateSameOrigin(req);
        const userSession = (req.headers.cookie || "").match(/(?:^|;\s*)vortex_session=([^;]+)/);
        if (userSession) sessions.delete(userSession[1]);
        json(res, 200, { ok: true }, { "Set-Cookie": sessionCookie("", 0) });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/onboarding") {
        validateSameOrigin(req);
        const user = requireUser(req, res);
        if (!user) return;
        const payload = await readJson(req);
        const useCase = typeof payload.useCase === "string" ? payload.useCase.trim() : "";
        if (useCase.length < 3 || useCase.length > 500) {
          json(res, 400, { error: "Tell us a little more about what you’ll use Vortex AI for." });
          return;
        }
        user.useCase = useCase;
        persistStore();
        json(res, 200, { user: publicUser(user) });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/chat") {
        await handleChat(req, res);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/checkout") {
        const user = requireUser(req, res);
        if (!user) return;
        await handleCheckout(req, res, user);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/billing-portal") {
        const user = requireUser(req, res);
        if (!user) return;
        await handlePortal(req, res, user);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/stripe-webhook") {
        await handleWebhook(req, res);
        return;
      }
      if (url.pathname.startsWith("/api/")) {
        json(res, 404, { error: "Not found." });
        return;
      }

      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        res.writeHead(400);
        res.end("Bad request");
        return;
      }
      const filePath = path.resolve(publicDir, `.${pathname === "/" ? "/index.html" : pathname}`);
      if (filePath !== publicDir && !filePath.startsWith(`${publicDir}${path.sep}`)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }
      fs.readFile(filePath, (error, data) => {
        if (error) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not found");
          return;
        }
        res.writeHead(200, {
          "Content-Type": mimeTypes[path.extname(filePath)] || "application/octet-stream",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": ["index.html", "styles.css"].includes(path.basename(filePath))
            ? "no-cache"
            : "public, max-age=3600",
        });
        res.end(data);
      });
    } catch (error) {
      console.error(`Request failed: ${error.message}`);
      if (!res.headersSent) json(res, error.status || 500, {
        error: error.status ? error.message : "The server could not complete this request.",
      });
      else res.end();
    }
  });

  return server;
}

function loadEnvironmentFile() {
  const file = path.join(__dirname, ".env");
  let contents;
  try {
    contents = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || process.env[match[1]] !== undefined) continue;
    const value = match[2].replace(/^(['"])(.*)\1$/, "$2");
    process.env[match[1]] = value;
  }
}

function loadStore(dataFile) {
  try {
    const store = JSON.parse(fs.readFileSync(dataFile, "utf8"));
    if (!store || typeof store.users !== "object" || !Array.isArray(store.processedEvents)) {
      throw new Error(`Account data at ${dataFile} has an invalid format.`);
    }
    return store;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return { users: {}, processedEvents: [] };
  }
}

function safeEqual(first, second) {
  const left = Buffer.isBuffer(first) ? first : Buffer.from(String(first));
  const right = Buffer.isBuffer(second) ? second : Buffer.from(String(second));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function demoReply(messages) {
  const text = messages.at(-1)?.content?.trim() || "";
  const lower = text.toLowerCase();
  if (/hello|hi\b|hey\b/.test(lower)) {
    return "Hello! I’m Vortex AI. Tell me what you’re working on and I’ll help you make progress.";
  }
  if (/plan|roadmap|steps/.test(lower)) {
    return "Let’s make this actionable:\n\n1. Define the outcome and constraints.\n2. Break the work into small, verifiable steps.\n3. Start with the riskiest assumption.\n4. Review the result and adjust.\n\nShare your goal and context, and I’ll tailor a concrete plan.";
  }
  if (/code|app|build|website/.test(lower)) {
    return "I can help you build it. Tell me what the app should do, who it’s for, and any technology or time constraints. I’ll suggest a practical approach and can help write or review the code.";
  }
  if (!text) return "What would you like to explore?";
  return "I’m currently in demo mode and don’t have a live AI model connected. To get full AI responses, configure VORTEX_AI_API_KEY on the server. Your question is ready when you are.";
}

if (require.main === module) {
  const server = createServer();
  server.listen(port, "0.0.0.0", () => {
    console.log(`Vortex AI is running at http://localhost:${port}`);
  });
}

module.exports = { createServer };
