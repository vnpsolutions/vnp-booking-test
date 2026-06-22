# VNP Booking Automation

Browserless-driven automation for the **booking.com Extranet** sign-in flow.
Uses a non-headless [Browserless](https://docs.browserless.io/baas/start) stealth
browser (residential proxy + captcha solving), Puppeteer for control, and Gmail
(OAuth) to read the forwarded OTP codes.

## Setup

```bash
npm install
```

`.env` (already present) must contain:

```
BROWSERLESS_API_KEY=...
OAUTH_CLIENT_ID=...
OAUTH_CLIENT_SECRET=...
```

### One-time Gmail authorization

OTPs forward to Gmail, so authorize once:

```bash
npm run auth
```

This opens a Google consent screen and stores tokens in `tokens/gmail-token.json`.

> In Google Cloud Console, add `http://localhost:53682/oauth2callback` as an
> authorized redirect URI for the OAuth client (change the port with
> `OAUTH_REDIRECT_PORT`).

## Run

```bash
npm start
```

Picks a random account from `booking_test_acc.xlsx`. If that account has a
**warm persistent session**, it reconnects and skips login entirely; otherwise
it runs the full flow:

1. Ensure Gmail is authorized
2. Navigate to `admin.booking.com`
3. Enter username → submit
4. Enter password → submit (auto-detects & solves captcha)
5. Choose **Text message (SMS)** verification
6. Select the phone number ending in `408` → send code
7. Read the OTP from Gmail (subject contains *Extranet code* / *Pin code*)
8. Enter the code → verify
9. Land on group home (→ open the property by Booking ID) or single home
10. **Finance → Virtual Cards Management** (`?route=vccs_to_charge`)
11. On the **Virtual cards to charge** list, click **View card details** (opens a
    new tab that re-runs the sign-in + OTP gauntlet)
12. **Success** → read the virtual card (number, CVC, expiry, balance) from the
    details page; **Failure** → the card isn't shown ("details not available"),
    treated as a **bot-detection** outcome (exit code 2)

Debug screenshots are written to `screenshots/`.

## Persistent sessions

booking.com's bot detection bites hardest **on login**, so we avoid re-logging
in. On success the browser is kept alive via `Browserless.reconnect` and its
endpoint saved per-account under `tokens/sessions/<username>.json`. The next run
for that account reconnects to the warm, already-authenticated browser (cookies
intact) and goes straight to the property.

Sessions are **only terminated on error** (the broken session is closed and its
saved endpoint cleared). On success the browser is detached (`disconnect`), never
closed, so it stays available. `KEEPALIVE_MS` controls how long Browserless holds
the browser between runs (enterprise plans allow the longest windows).

## Configuration (env)

| Var | Default | Purpose |
|-----|---------|---------|
| `HEADLESS` | `false` | Set `true` for headless |
| `PROXY` | `residential` | Browserless proxy type (`""` to disable) |
| `PROXY_COUNTRY` | `us` | Proxy country |
| `SOLVE_CAPTCHAS` | `true` | Browserless auto captcha solving |
| `PHONE_SUFFIX` | `408` | Phone number to select |
| `OTP_MAX_AGE_MINUTES` | `10` | OTP polling timeout |
| `LOGIN_URL` | `https://admin.booking.com/` | Extranet entry point |
| `KEEPALIVE_MS` | `300000` | How long Browserless keeps a browser alive between runs |
| `LIVE_URL_MS` | `600000` | How long the live-watch stream stays open |

## Layout

```
src/
  config.js        env + Browserless WS endpoint builder
  accounts.js      read xlsx, flag group vs single logins, random pick
  google-auth.js   OAuth2 client + token storage
  gmail-auth.js    one-time consent (npm run auth)
  gmail.js         poll Gmail for the OTP code
  browser.js       connect to Browserless + captcha helpers
  selectors.js     stable DOM selectors (ids / names / nw-* / text)
  login.js         the step-by-step flow (steps 2–9)
  index.js         orchestrator
```