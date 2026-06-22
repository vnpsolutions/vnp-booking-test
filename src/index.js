import { config } from "./config.js";
import { pickRandomAccount } from "./accounts.js";
import { connectFresh, reconnect, snap } from "./browser.js";
import { waitForOtpCode } from "./gmail.js";
import { runLoginFlow, isLoggedIn, resolveHome } from "./login.js";
import { runVccFlow } from "./vcc.js";
import { writeVccRows } from "./excel.js";
import { hasStoredToken } from "./google-auth.js";
import { loadSession, saveSession, clearSession } from "./session-store.js";

async function main() {
  // Step 1 — ensure Gmail is authorized (OTPs forward here).
  if (!hasStoredToken()) {
    console.error(
      "❌ Gmail not authorized. Run `npm run auth` once before starting."
    );
    process.exit(1);
  }

  const account = pickRandomAccount();
  console.log(
    `\n▶ Account: ${account.username} | Booking ID: ${account.bookingId} | ${
      account.isGroup ? "GROUP login" : "SINGLE login"
    }\n`
  );

  // --- Acquire a session: resume the account's warm browser, else log in fresh.
  let session = null; // instrumented { browser, page, captcha, keepAlive, ... }
  let resumed = false;

  const saved = loadSession(account.username);
  if (saved?.browserWSEndpoint) {
    console.log("↻ Found saved session — attempting to resume...");
    const reconnected = await reconnect(saved.browserWSEndpoint);
    if (reconnected && (await isLoggedIn(reconnected.page))) {
      console.log("✅ Resumed authenticated session — skipping login.");
      session = reconnected;
      resumed = true;
    } else if (reconnected) {
      console.log("⚠️  Session alive but signed out — closing, fresh login.");
      await reconnected.browser.close().catch(() => {});
      clearSession(account.username);
    } else {
      clearSession(account.username);
    }
  }

  if (!session) session = await connectFresh();
  const { browser, page, captcha, getLiveURL, keepAlive } = session;

  // Print the live session URL so you can watch (and intervene in) the flow.
  const liveURL = await getLiveURL();
  if (liveURL) {
    console.log("\n👁  Watch live (click/type to assist):");
    console.log("   " + liveURL + "\n");
  }

  let ok = false;
  try {
    let home;
    if (resumed) {
      // Already authenticated: just resolve the home / open the property.
      home = await resolveHome(page, account.bookingId);
    } else {
      home = await runLoginFlow(page, captcha, account, (sentAtSec) =>
        waitForOtpCode({
          sinceEpochSec: sentAtSec,
          timeoutMs: config.otpMaxAgeMinutes * 60 * 1000,
        })
      );
    }

    console.log(`✅ Reached ${home.type} home for property ${account.bookingId}.`);

    // Finance → Virtual Cards Management → harvest every card → Excel.
    const { hotelId, reservations, cards } = await runVccFlow(
      page,
      browser,
      account,
      (sentAtSec) =>
        waitForOtpCode({
          sinceEpochSec: sentAtSec,
          timeoutMs: config.otpMaxAgeMinutes * 60 * 1000,
        })
    );

    const hits = cards.filter((c) => c.success);
    console.log(
      `\n💳 Harvested ${hits.length}/${cards.length} card(s) ` +
        `from ${reservations.length} reservation(s) (hotel ${hotelId}).`
    );
    if (cards.length) {
      console.table(
        cards.map((c) => ({
          reservation: c.reservationId,
          ok: c.success,
          card: c.cardNumber || "",
          cvc: c.cvc || "",
          exp: c.expiration || "",
          amount: c.amount || "",
        }))
      );
      const file = writeVccRows(cards);
      console.log(`📄 Wrote results → ${file}`);
    }
    if (hits.length === 0 && cards.length > 0) process.exitCode = 2; // all bot-blocked

    await snap(page, "99-done");
    // Completed without a browser error → keep the warm session alive.
    ok = true;
  } catch (err) {
    console.error("\n❌ Flow failed:", err.message);
    await snap(page, "99-error");
    process.exitCode = 1;
  } finally {
    if (ok) {
      // Keep the browser alive for reuse — only ever end on error/close.
      try {
        const endpoint = await keepAlive();
        saveSession(account.username, endpoint);
        await browser.disconnect();
        console.log(
          `💤 Session kept alive (~${Math.round(
            config.keepAliveMs / 1000
          )}s window) and saved for ${account.username}.`
        );
      } catch (e) {
        console.warn("keepAlive failed, disconnecting anyway:", e.message);
        await browser.disconnect().catch(() => {});
      }
    } else {
      // Errored: terminate this session so we don't reuse a broken one.
      await browser.close().catch(() => browser.disconnect().catch(() => {}));
      clearSession(account.username);
    }
  }
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
