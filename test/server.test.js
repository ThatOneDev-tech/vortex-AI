const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createServer } = require("../server");

async function startServer(options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vortex-ai-test-"));
  const server = createServer({ dataFile: path.join(directory, "accounts.json"), ...options });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    baseUrl,
    directory,
    close: async () => {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      fs.rmSync(directory, { recursive: true, force: true });
    },
  };
}

async function post(baseUrl, route, payload, cookie) {
  return fetch(`${baseUrl}${route}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(payload),
  });
}

function getCookie(response) {
  return response.headers.get("set-cookie").split(";")[0];
}

test("chat requires an account and onboarding", async (t) => {
  const app = await startServer();
  t.after(() => app.close());

  const unauthorized = await post(app.baseUrl, "/api/chat", { messages: [{ role: "user", content: "Hi" }] });
  assert.equal(unauthorized.status, 401);

  const signup = await post(app.baseUrl, "/api/signup", {
    email: "member@example.com",
    password: "a-secure-password",
  });
  assert.equal(signup.status, 201);
  const cookie = getCookie(signup);

  const beforeOnboarding = await post(app.baseUrl, "/api/chat", {
    messages: [{ role: "user", content: "Hi" }],
  }, cookie);
  assert.equal(beforeOnboarding.status, 403);
  assert.equal((await beforeOnboarding.json()).code, "ONBOARDING_REQUIRED");

  const onboarding = await post(app.baseUrl, "/api/onboarding", {
    useCase: "Learning and research",
  }, cookie);
  assert.equal(onboarding.status, 200);

  const chat = await post(app.baseUrl, "/api/chat", {
    messages: [{ role: "user", content: "Hello" }],
  }, cookie);
  assert.equal(chat.status, 200);
  assert.equal((await chat.json()).mode, "demo");
});

test("chat can use Copilot CLI when enabled", async (t) => {
  const { EventEmitter, PassThrough } = require("node:stream");
  let copilotPrompt = "";
  const app = await startServer({
    copilotEnabled: true,
    spawn: (_command, args) => {
      copilotPrompt = args[1];
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => {};
      process.nextTick(() => {
        child.stdout.end("A live Copilot answer.");
        setImmediate(() => child.emit("close", 0));
      });
      return child;
    },
  });
  t.after(() => app.close());

  const signup = await post(app.baseUrl, "/api/signup", {
    email: "copilot@example.com",
    password: "a-secure-password",
  });
  const cookie = getCookie(signup);
  await post(app.baseUrl, "/api/onboarding", {
    useCase: "Building software",
  }, cookie);

  const chat = await post(app.baseUrl, "/api/chat", {
    messages: [{ role: "user", content: "Explain this code" }],
  }, cookie);
  assert.equal(chat.status, 200);
  const result = await chat.json();
  assert.equal(result.mode, "live");
  assert.equal(result.reply, "A live Copilot answer.");
  assert.equal(result.user.aiMode, "live");
  assert.match(copilotPrompt, /Building software/);
  assert.match(copilotPrompt, /Explain this code/);
});

test("owner setup is gated and owner messages are unlimited", async (t) => {
  const app = await startServer({
    ownerEmail: "owner@example.com",
    ownerSetupToken: "private-setup-code",
  });
  t.after(() => app.close());

  const rejectedSignup = await post(app.baseUrl, "/api/signup", {
    email: "owner@example.com",
    password: "a-secure-password",
  });
  assert.equal(rejectedSignup.status, 403);

  const signup = await post(app.baseUrl, "/api/signup", {
    email: "owner@example.com",
    password: "a-secure-password",
    ownerSetupToken: "private-setup-code",
  });
  assert.equal(signup.status, 201);
  const cookie = getCookie(signup);
  const user = (await signup.json()).user;
  assert.equal(user.owner, true);
  assert.equal(user.dailyLimit, null);

  await post(app.baseUrl, "/api/onboarding", { useCase: "Creative writing" }, cookie);
  for (let index = 0; index < 30; index += 1) {
    const response = await post(app.baseUrl, "/api/chat", {
      messages: [{ role: "user", content: "Hello" }],
    }, cookie);
    assert.equal(response.status, 200);
  }
  const me = await fetch(`${app.baseUrl}/api/me`, { headers: { Cookie: cookie } });
  const owner = (await me.json()).user;
  assert.equal(owner.usage, 0);
  assert.equal(owner.plan, "owner");
});

test("password reset emails are generic and reset links are single-use", async (t) => {
  const sentEmails = [];
  const app = await startServer({
    appUrl: "https://vortex.example",
    resendApiKey: "re_test",
    emailFrom: "Vortex AI <no-reply@vortex.example>",
    fetch: async (url, options) => {
      assert.equal(url, "https://api.resend.com/emails");
      assert.equal(options.headers.Authorization, "Bearer re_test");
      sentEmails.push(JSON.parse(options.body));
      return { ok: true, status: 200 };
    },
  });
  t.after(() => app.close());

  const unknown = await post(app.baseUrl, "/api/password-reset/request", {
    email: "unknown@example.com",
  });
  assert.equal(unknown.status, 200);
  assert.equal(sentEmails.length, 0);

  const signup = await post(app.baseUrl, "/api/signup", {
    email: "member@example.com",
    password: "a-secure-password",
  });
  const request = await post(app.baseUrl, "/api/password-reset/request", {
    email: "member@example.com",
  });
  assert.equal(request.status, 200);
  assert.deepEqual(await request.json(), await unknown.clone().json());
  assert.equal(sentEmails.length, 1);
  assert.deepEqual(sentEmails[0].to, ["member@example.com"]);

  const resetLink = new URL(sentEmails[0].text.match(/https:\/\/vortex\.example\/\?resetToken=[^\s]+/)[0]);
  const token = resetLink.searchParams.get("resetToken");
  assert.ok(token);
  const reset = await post(app.baseUrl, "/api/password-reset/confirm", {
    token,
    password: "a-different-password",
  });
  assert.equal(reset.status, 200);

  const oldPassword = await post(app.baseUrl, "/api/login", {
    email: "member@example.com",
    password: "a-secure-password",
  });
  assert.equal(oldPassword.status, 401);
  const newPassword = await post(app.baseUrl, "/api/login", {
    email: "member@example.com",
    password: "a-different-password",
  });
  assert.equal(newPassword.status, 200);

  const reused = await post(app.baseUrl, "/api/password-reset/confirm", {
    token,
    password: "another-new-password",
  });
  assert.equal(reused.status, 400);
});

test("free usage is capped and Stripe checkout uses configured plan prices", async (t) => {
  let aiRequest;
  const checkoutRequests = [];
  const app = await startServer({
    appUrl: "https://vortex.example",
    aiApiKey: "test-key",
    stripeSecretKey: "sk_test_example",
    fetch: async (url, options) => {
      if (url.endsWith("/chat/completions")) {
        aiRequest = JSON.parse(options.body);
        return { ok: true, json: async () => ({ choices: [{ message: { content: "A useful answer." } }] }) };
      }
      checkoutRequests.push(new URLSearchParams(options.body));
      return { ok: true, json: async () => ({ url: "https://checkout.stripe.test/session" }) };
    },
  });
  t.after(() => app.close());

  const signup = await post(app.baseUrl, "/api/signup", {
    email: "member@example.com",
    password: "a-secure-password",
  });
  const cookie = getCookie(signup);
  const user = (await signup.json()).user;
  await post(app.baseUrl, "/api/onboarding", {
    useCase: "Learning science",
  }, cookie);

  for (let index = 0; index < 25; index += 1) {
    const response = await post(app.baseUrl, "/api/chat", {
      messages: [{ role: "user", content: "Explain this topic" }],
    }, cookie);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.user.usage, index + 1);
  }
  const capped = await post(app.baseUrl, "/api/chat", {
    messages: [{ role: "user", content: "One more" }],
  }, cookie);
  assert.equal(capped.status, 429);

  assert.match(aiRequest.messages[0].content, /Learning science/);
  for (const [plan, expectedCents, expectedName] of [
    ["pro", "1000", "Vortex AI Pro"],
    ["pro_max", "2000", "Vortex AI Pro Max"],
  ]) {
    const checkout = await post(app.baseUrl, "/api/checkout", { plan }, cookie);
    assert.equal(checkout.status, 200);
    const params = checkoutRequests.at(-1);
    assert.equal(params.get("line_items[0][price_data][unit_amount]"), expectedCents);
    assert.equal(params.get("line_items[0][price_data][product_data][name]"), expectedName);
    assert.ok(params.get("metadata[userId]"));
    assert.equal(params.get("metadata[plan]"), plan);
    assert.match(params.get("success_url"), /^https:\/\/vortex\.example\//);
  }
});

test("Stripe webhooks require a valid signature and activate the matching plan", async (t) => {
  const app = await startServer({ stripeWebhookSecret: "whsec_test" });
  t.after(() => app.close());
  const signup = await post(app.baseUrl, "/api/signup", {
    email: "buyer@example.com",
    password: "a-secure-password",
  });
  const cookie = getCookie(signup);
  const user = (await signup.json()).user;
  const event = {
    id: "evt_test",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_test",
        customer: "cus_test",
        subscription: "sub_test",
        metadata: { userId: "pending", plan: "pro" },
      },
    },
  };
  const me = await fetch(`${app.baseUrl}/api/me`, { headers: { Cookie: cookie } });
  const signedInUser = (await me.json()).user;
  const accountData = JSON.parse(await fs.promises.readFile(path.join(app.directory, "accounts.json"), "utf8"));
  event.data.object.metadata.userId = accountData.users[signedInUser.email].id;
  const raw = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = crypto.createHmac("sha256", "whsec_test")
    .update(`${timestamp}.${raw}`)
    .digest("hex");

  const invalid = await post(app.baseUrl, "/api/stripe-webhook", event);
  assert.equal(invalid.status, 400);
  const response = await fetch(`${app.baseUrl}/api/stripe-webhook`, {
    method: "POST",
    headers: { "Stripe-Signature": `t=${timestamp},v1=${signature}` },
    body: raw,
  });
  assert.equal(response.status, 200);
  const updated = await fetch(`${app.baseUrl}/api/me`, { headers: { Cookie: cookie } });
  const plan = (await updated.json()).user;
  assert.equal(plan.plan, "pro");
  assert.equal(plan.hasSubscription, true);
});
