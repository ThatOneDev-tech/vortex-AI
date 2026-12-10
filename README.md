# Vortex AI

A private AI chat app with account signup, personalized onboarding, daily usage limits, and Pro subscriptions.

The server loads settings from a local `.env` file when present; environment variables take precedence. The owner email and private setup code for this workspace are already configured in its ignored `.env` file.

## Run locally

Requires Node.js 18 or newer. No packages to install.

```bash
npm start
```

Open `http://localhost:3000`. New accounts start in demo mode until an AI provider is configured.

## Connect an AI provider

Set the provider key on the server (never in browser code). Vortex uses the OpenAI-compatible chat completions API:

```bash
export VORTEX_AI_API_KEY="your-provider-key"
export VORTEX_AI_BASE_URL="https://api.openai.com/v1"
export VORTEX_AI_MODEL="gpt-4o-mini"
npm start
```

The AI uses each account's onboarding answer to tailor responses. Change the model using `VORTEX_AI_MODEL`.

To use the signed-in GitHub Copilot CLI on this machine without a separate provider key:

```bash
export VORTEX_COPILOT_ENABLED=true
npm start
```

## Password reset emails

Password reset links are sent through Resend. Configure a Resend API key, a sender address verified with Resend, and the public URL of your app:

```bash
export RESEND_API_KEY="re_..."
export VORTEX_EMAIL_FROM="Vortex AI <no-reply@your-domain>"
export VORTEX_APP_URL="https://your-domain"
npm start
```

Reset links expire after 30 minutes and can only be used once. The request response does not reveal whether an email address has an account.

## Owner account

Only the configured owner email can receive owner-only access, and creating it also requires a private setup code. The local `.env` already contains both settings for the owner. During signup, enter the setup code from that file. For another installation, configure both on the server before creating the owner account:

```bash
export VORTEX_OWNER_EMAIL="your-email@example.com"
export VORTEX_OWNER_SETUP_TOKEN="a-long-random-private-code"
npm start
```

Enter that setup code on the owner account's signup form. Owner access includes all features and unlimited messages. Keep the setup code private; do not commit it.

## Pro subscriptions

Pro is **$10/month** (1,000 messages/day); Pro Max is **$20/month** (5,000 messages/day). Free accounts get 25 messages/day. Checkout and subscription management use Stripe-hosted pages. Add Stripe **test-mode** credentials to enable checkout:

```bash
export STRIPE_SECRET_KEY="sk_test_..."
export STRIPE_WEBHOOK_SECRET="whsec_..."
export VORTEX_APP_URL="https://your-domain"
npm start
```

In Stripe, add a webhook pointing to `https://your-domain/api/stripe-webhook` with these events:

- `checkout.session.completed`
- `customer.subscription.updated`
- `customer.subscription.deleted`

Set `STRIPE_WEBHOOK_SECRET` to the webhook's signing secret. Test the full purchase and cancellation flow using Stripe test cards before changing to live credentials. The app creates monthly USD prices during Checkout; no Stripe products or price IDs need to be created in advance.

## Account data and deployment

Accounts are stored in the ignored `data/accounts.json` file by default; change the location with `VORTEX_DATA_FILE`. Passwords are hashed with Node's scrypt and login cookies are HTTP-only. Sessions are held in memory, so users need to sign in again after a server restart. This starter app does not include email verification or production-grade rate limiting. Before opening registration publicly, deploy behind HTTPS, configure `NODE_ENV=production`, back up account data, and add production-grade rate limiting and persistent shared sessions.

Run the focused server tests with:

```bash
npm test
```