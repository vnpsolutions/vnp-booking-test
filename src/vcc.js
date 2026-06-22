import fs from "node:fs";
import path from "node:path";
import { selectors } from "./selectors.js";
import { config } from "./config.js";
import { snap, attachCaptcha } from "./browser.js";
import { typeHuman, handleCaptchaIfPresent } from "./login.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log("[vcc]", ...a);

/**
 * Navigate to Finance → Virtual Cards Management, "Virtual cards to charge" tab.
 *
 * booking's own nav links go straight to vccs_management.html?route=vccs_to_charge,
 * so we derive that URL from the current property page (carrying ses/hotel_id)
 * rather than driving the flaky JS dropdown.
 */
export async function goToVccCharge(page, account) {
  const cur = new URL(page.url());
  const ses = cur.searchParams.get("ses");
  const hotelId = cur.searchParams.get("hotel_id") || account.bookingId;
  const lang = cur.searchParams.get("lang") || "xu";

  const target = new URL(selectors.vcc.managePath, cur.origin);
  target.searchParams.set("route", "vccs_to_charge");
  if (ses) target.searchParams.set("ses", ses);
  target.searchParams.set("hotel_id", hotelId);
  target.searchParams.set("lang", lang);

  log("opening Virtual Cards Management (charge):", target.toString());
  await page.goto(target.toString(), {
    waitUntil: "domcontentloaded",
    timeout: 90000,
  });

  // Make sure we're on the "Virtual cards to charge" tab.
  const tab = await page.$(selectors.vcc.chargeTab);
  if (tab) await tab.click().catch(() => {});

  await page
    .waitForSelector(selectors.vcc.viewCardLink, {
      visible: true,
      timeout: 30000,
    })
    .catch(() => {});
  await snap(page, "10-vcc-management");
}

/**
 * Scrape every reservation row from the "Virtual cards to charge" table:
 * reservation id (bn), the card-details URL, and the booking-table columns.
 *
 * @returns {Promise<Array<{reservationId:string, viewUrl:string,
 *   chargeBefore:string, amount:string, cardholderName:string}>>}
 */
export async function scrapeChargeList(page) {
  await page
    .waitForSelector(selectors.vcc.tableRows, { timeout: 30000 })
    .catch(() => {});

  const rows = await page.$$eval(selectors.vcc.tableRows, (trs) =>
    trs
      .map((tr) => {
        const cell = (heading) =>
          tr.querySelector(`[data-heading="${heading}"]`)?.innerText.trim() ||
          "";
        const viewLink = tr.querySelector("a.pay-hub__view_cc_link");
        const viewUrl = viewLink?.href || "";
        let reservationId = "";
        if (viewUrl) {
          const m = viewUrl.match(/[?&;]bn=(\d+)/);
          if (m) reservationId = m[1];
        }
        if (!reservationId) {
          // fall back to the "Reservation info" cell text
          reservationId = (cell("Reservation info").match(/\d{6,}/) || [""])[0];
        }
        return {
          reservationId,
          viewUrl,
          chargeBefore: cell("Charge before"),
          amount: cell("Amount"),
          cardholderName: cell("Cardholder"),
        };
      })
      .filter((r) => r.reservationId)
  );

  return rows;
}

/** Swap the bn= reservation id in a card-details URL (separator-agnostic). */
export function buildCardUrl(templateUrl, bn) {
  if (/[?&;]bn=\d+/.test(templateUrl)) {
    return templateUrl.replace(/([?&;]bn=)\d+/, `$1${bn}`);
  }
  // No bn present — append with the same separator style as the URL uses.
  const sep = templateUrl.includes(";") ? ";" : "&";
  return `${templateUrl}${templateUrl.includes("?") ? sep : "?"}bn=${bn}`;
}

/** Randomized human-like pause between card lookups. */
function humanDelay() {
  const { vccMinDelayMs: lo, vccMaxDelayMs: hi } = config;
  const ms = Math.floor(lo + Math.random() * Math.max(0, hi - lo));
  log(`pausing ${(ms / 1000).toFixed(1)}s (human-like)`);
  return sleep(ms);
}

/**
 * Click the first "View card details" link. It opens a new tab that runs the
 * sign-in + OTP gauntlet again before revealing (or refusing) the card.
 *
 * @returns {Promise<import('puppeteer-core').Page>} the new card-details tab
 */
export async function clickViewCardDetails(page, browser) {
  const link = await page.$(selectors.vcc.viewCardLink);
  if (!link) throw new Error('No "View card details" link in the charge list');

  const reservationId = await page
    .$eval(selectors.vcc.viewCardLink, (a) => {
      const u = new URL(a.href);
      return u.searchParams.get("bn");
    })
    .catch(() => null);
  log("clicking View card details (reservation", reservationId + ")");

  const newTarget = new Promise((resolve) =>
    browser.once("targetcreated", (t) => resolve(t))
  );
  await link.click();

  const target = await Promise.race([
    newTarget,
    sleep(15000).then(() => null),
  ]);
  let cardPage = target ? await target.page() : null;

  // Fallback: some setups navigate in place rather than opening a tab.
  if (!cardPage) {
    log("no new tab — navigating in place");
    const href = await page.$eval(selectors.vcc.viewCardLink, (a) => a.href);
    await page.goto(href, { waitUntil: "domcontentloaded", timeout: 90000 });
    cardPage = page;
  }

  await cardPage.setViewport({ width: 1366, height: 900 }).catch(() => {});
  await cardPage
    .waitForNavigation({ waitUntil: "domcontentloaded", timeout: 30000 })
    .catch(() => {});
  return { cardPage, reservationId };
}

/** Click the first button/link/submit whose text matches one of `texts`. */
async function clickByText(page, texts) {
  return page.evaluate((texts) => {
    const els = [
      ...document.querySelectorAll(
        'button, a, input[type="submit"], [role="button"]'
      ),
    ];
    const el = els.find((e) => {
      const t = (e.innerText || e.value || "").trim().toLowerCase();
      return t && texts.some((x) => t === x.toLowerCase() || t.includes(x.toLowerCase()));
    });
    if (el) {
      el.click();
      return true;
    }
    return false;
  }, texts);
}

/**
 * Is the page showing a verification-code form? Covers both the modern
 * #sms_code field and the legacy "Two Factor Authentication" page (generic
 * "Verification code" input + "Verify now" button).
 */
async function findCodeInput(page) {
  return page.evaluate(() => {
    if (document.querySelector("#sms_code")) return "#sms_code";
    const txt = document.body.innerText || "";
    const looksLikeTfa =
      /two factor authentication|verification code/i.test(txt);
    if (!looksLikeTfa) return null;
    const cand = [...document.querySelectorAll("input")].find((i) => {
      const t = (i.type || "text").toLowerCase();
      if (["hidden", "password", "checkbox", "radio", "submit", "button"].includes(t))
        return false;
      if (i.offsetParent === null) return false; // not visible
      const hint = `${i.name} ${i.id} ${i.autocomplete} ${i.getAttribute("inputmode") || ""}`.toLowerCase();
      return (
        /code|otp|sms|one-?time|numeric|pin|token/.test(hint) ||
        t === "number" ||
        t === "tel" ||
        (i.maxLength > 0 && i.maxLength <= 8)
      );
    });
    if (!cand) return null;
    cand.setAttribute("data-vnp-code", "1");
    return '[data-vnp-code="1"]';
  });
}

/**
 * Submit the current form robustly. The legacy card-re-auth pages don't use the
 * modern `button[type=submit]`, so try matching button text first, then several
 * submit-ish selectors, then Enter as a last resort.
 */
async function clickSubmit(page, texts) {
  if (await clickByText(page, texts)) return true;
  for (const sel of [
    'button[type="submit"]',
    'input[type="submit"]',
    "button.bui-button--primary",
    ".bui-button--primary",
  ]) {
    const el = await page.$(sel);
    if (el) {
      await el.click().catch(() => {});
      return true;
    }
  }
  await page.keyboard.press("Enter").catch(() => {});
  return false;
}

/** Type the OTP into whatever code field is present and submit it. */
async function enterCodeRobust(page, code) {
  const sel = await findCodeInput(page);
  if (!sel) throw new Error("No verification-code input found");
  await page.click(sel, { clickCount: 3 }).catch(() => {});
  await page.type(sel, code, { delay: 70 });
  await snap(page, "12-code-typed");
  await clickSubmit(page, selectors.code.submitTexts);
}

// --- legacy-tolerant step handlers (used during card re-auth) ---

async function fillUsername(page, username) {
  log("re-auth: entering username");
  await typeHuman(page, selectors.username.input, username);
  await clickSubmit(page, ["Next", "Sign in", "Continue", "Log in"]);
}

async function fillPassword(page, password, captcha) {
  log("re-auth: entering password");
  await typeHuman(page, selectors.password.input, password);
  await clickSubmit(page, ["Sign in", "Next", "Continue", "Log in"]);
  await handleCaptchaIfPresent(page, captcha);
}

async function chooseSms(page) {
  log("re-auth: choosing SMS verification");
  const link = await page.$(selectors.verification.sms);
  if (link) await link.click();
  else await clickByText(page, ["Text message", "SMS", "Send code via text"]);
}

async function selectPhoneAndSend(page) {
  await page.waitForSelector(selectors.phone.select, {
    visible: true,
    timeout: 30000,
  });
  const value = await page.$eval(
    selectors.phone.select,
    (sel, suffix) => {
      const opt = [...sel.options].find((o) =>
        o.textContent.replace(/\s+/g, "").endsWith(suffix)
      );
      return opt ? opt.value : null;
    },
    config.phoneSuffix
  );
  if (!value) throw new Error(`No phone ending in "${config.phoneSuffix}"`);
  log(`re-auth: selecting phone ending in ${config.phoneSuffix}`);
  await page.select(selectors.phone.select, value);
  const sentAtSec = Math.floor(Date.now() / 1000);
  await clickSubmit(page, ["Send verification code", "Send", "Next", "Continue"]);
  return sentAtSec;
}

/** Identify which sign-in step (if any) the page is currently showing. */
async function detectStep(page) {
  const title = await page.title().catch(() => "");
  if (title.includes(selectors.vcc.detailsTitleMatch)) return "done";
  if (await page.$(selectors.username.input)) return "username";
  if (await page.$(selectors.password.input)) return "password";
  if (await page.$(selectors.verification.sms)) return "verification";
  if (await page.$(selectors.phone.select)) return "phone";
  if (await findCodeInput(page)) return "code";
  return "unknown";
}

/**
 * Re-run the sign-in/OTP gauntlet on the card-details tab. Tolerant of which
 * steps booking demands (it may skip some when the session is warm). Stops when
 * the card-details page renders, or throws on timeout.
 */
export async function reAuthOnCardPage(cardPage, captcha, account, fetchOtp) {
  // booking can demand the sign-in + OTP gauntlet up to TWICE here, so we loop
  // generously and re-detect the current step each iteration.
  let sentAtSec = null; // when we last triggered an SMS via the phone step
  let codeRounds = 0; // how many OTPs we've already entered
  const now = () => Math.floor(Date.now() / 1000);

  for (let i = 0; i < 16; i++) {
    await sleep(1200);
    const step = await detectStep(cardPage);
    log(`re-auth step [${i}]:`, step);
    await snap(cardPage, `12-reauth-${String(i).padStart(2, "0")}-${step}`);

    if (step === "done") return true;
    if (step === "username") await fillUsername(cardPage, account.username);
    else if (step === "password")
      await fillPassword(cardPage, account.password, captcha);
    else if (step === "verification") await chooseSms(cardPage);
    else if (step === "phone") sentAtSec = await selectPhoneAndSend(cardPage);
    else if (step === "code") {
      // For a repeat round the code page often auto-sends a fresh SMS ("Wait N
      // seconds before requesting a new code"), so anchor the Gmail search to
      // *now* rather than the stale first-send timestamp to avoid reusing the
      // old code.
      const since = codeRounds === 0 && sentAtSec ? sentAtSec : now();
      log(`fetching OTP (round ${codeRounds + 1}) since ${since}`);
      const code = await fetchOtp(since);
      await enterCodeRobust(cardPage, code);
      codeRounds++;
    } else if (step === "unknown") {
      // Interstitial / page still settling — give it a moment.
      await cardPage
        .waitForFunction(() => document.readyState === "complete", {
          timeout: 15000,
        })
        .catch(() => {});
    }

    await cardPage
      .waitForNavigation({ waitUntil: "domcontentloaded", timeout: 20000 })
      .catch(() => {});
  }
  return (await detectStep(cardPage)) === "done";
}

/**
 * Read the virtual card from the details page, or detect the bot-blocked
 * "details not available" outcome. Anything that isn't a readable card == fail.
 *
 * @returns {Promise<{success:boolean, card?:object, message?:string}>}
 */
export async function extractCardDetails(cardPage) {
  await snap(cardPage, "13-card-result");

  const result = await cardPage.evaluate(() => {
    const norm = (s) => (s || "").replace(/\s+/g, " ").trim();
    // Card details render as <tr><td>Label:</td><td>Value</td></tr>
    const rows = [...document.querySelectorAll("tr")];
    const grab = (label) => {
      const tr = rows.find((r) =>
        norm(r.querySelector("td")?.textContent)
          .toLowerCase()
          .startsWith(label.toLowerCase())
      );
      if (!tr) return null;
      const tds = tr.querySelectorAll("td");
      return tds[1] ? norm(tds[1].textContent) : null;
    };

    const cardNumber = grab("Card number");
    const card = {
      reservationId: (document.body.innerText.match(
        /Reservation ID:\s*(\d+)/
      ) || [])[1],
      cardType: grab("Card type"),
      availableBalance: grab("Available balance"),
      cardNumber,
      holder: grab("Card holder"),
      expiration: grab("Expiration Date"),
      cvc: grab("CVC Code"),
    };
    return {
      cardNumber,
      card,
      screenText: document.body.innerText, // full on-screen text
    };
  });

  if (result.cardNumber && /\d{4}/.test(result.cardNumber)) {
    return { success: true, card: result.card, screenText: result.screenText };
  }
  return {
    success: false,
    message:
      result.screenText?.replace(/\s+/g, " ").trim().slice(0, 400) ||
      "Card details not available (likely bot-blocked)",
    screenText: result.screenText,
  };
}

/**
 * Harvest EVERY virtual card for a property.
 *
 * Strategy: open the charge list and scrape all reservation rows up front, open
 * the first card (which establishes an authenticated card-details session +
 * `ses` token), then walk the rest by swapping the `bn=` reservation id in the
 * URL — re-running the auth/OTP gauntlet whenever booking demands it, with
 * human-like pacing between each.
 *
 * @returns {Promise<{hotelId:string, reservations:Array, cards:Array}>}
 */
export async function runVccFlow(page, browser, account, fetchOtp) {
  await goToVccCharge(page, account);

  const hotelId =
    new URL(page.url()).searchParams.get("hotel_id") || account.bookingId;

  // 1) Scrape & remember every reservation in the charge table.
  const reservations = await scrapeChargeList(page);
  log(`found ${reservations.length} reservation(s) to charge`);
  persistReservations(hotelId, reservations);
  if (!reservations.length) {
    return { hotelId, reservations, cards: [] };
  }

  // 2) Open the first card to establish the authenticated card session.
  const { cardPage } = await clickViewCardDetails(page, browser);
  await snap(cardPage, "11-card-reauth-start");

  const { captcha, getLiveURL } = await attachCaptcha(cardPage);
  const liveURL = await getLiveURL();
  if (liveURL) {
    console.log("\n👁  Watch the card-details tab live (re-auth + OTP):");
    console.log("   " + liveURL + "\n");
  }

  const limit = config.vccMaxCards > 0 ? config.vccMaxCards : reservations.length;
  const cards = [];

  for (let i = 0; i < Math.min(limit, reservations.length); i++) {
    const res = reservations[i];
    log(`\n=== card ${i + 1}/${reservations.length} — reservation ${res.reservationId} ===`);

    if (i > 0) {
      await humanDelay();
      // Switch reservations by swapping bn= in the (now-authenticated) URL.
      const nextUrl = buildCardUrl(cardPage.url(), res.reservationId);
      log("navigating to", nextUrl);
      await cardPage
        .goto(nextUrl, { waitUntil: "domcontentloaded", timeout: 90000 })
        .catch((e) => log("nav warning:", e.message));
    }

    // Re-auth if booking asks (no-op if it goes straight to the card).
    const reached = await reAuthOnCardPage(cardPage, captcha, account, fetchOtp);
    if (!reached) await snap(cardPage, `12-reauth-incomplete-${res.reservationId}`);

    const outcome = await extractCardDetails(cardPage);
    const row = {
      ...(outcome.card || {}), // cardType, cardNumber, cvc, expiration, holder, availableBalance
      hotelId,
      reservationId: res.reservationId, // authoritative (from the table)
      success: outcome.success,
      amount: res.amount,
      chargeBefore: res.chargeBefore,
      cardholderName: res.cardholderName,
      message: outcome.success ? "" : outcome.message,
      fetchedAt: new Date().toISOString(),
    };
    cards.push(row);

    if (outcome.success) {
      console.log(`💳 ✅ ${res.reservationId}: ${outcome.card.cardNumber}`);
    } else {
      console.log(`💳 ❌ ${res.reservationId}: not available (bot-blocked?)`);
    }
  }

  return { hotelId, reservations, cards };
}

/** Persist the scraped reservation ids so a run can be resumed/inspected. */
function persistReservations(hotelId, reservations) {
  try {
    fs.mkdirSync(config.tokensDir, { recursive: true });
    const file = path.join(config.tokensDir, `reservations-${hotelId}.json`);
    fs.writeFileSync(
      file,
      JSON.stringify(
        { hotelId, savedAt: new Date().toISOString(), reservations },
        null,
        2
      )
    );
    log("saved reservation list →", file);
  } catch (e) {
    log("could not persist reservations:", e.message);
  }
}
