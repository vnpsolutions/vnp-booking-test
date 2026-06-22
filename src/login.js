import { selectors } from "./selectors.js";
import { snap } from "./browser.js";
import { config } from "./config.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log("[login]", ...a);

/** Type into a field with small human-ish delays. */
export async function typeHuman(page, selector, value) {
  await page.waitForSelector(selector, { visible: true, timeout: 30000 });
  await page.click(selector, { clickCount: 3 }); // select existing
  await page.type(selector, value, { delay: 60 + Math.floor(Math.random() * 80) });
}

/**
 * After a password submit booking.com may throw a captcha. With
 * solveCaptchas=true Browserless solves automatically; we also race a manual
 * solve as a fallback, then wait for the page to move on.
 */
export async function handleCaptchaIfPresent(page, captcha) {
  const found = await captcha.waitForFound(8000);
  if (!found) return false;

  log("⚠️  captcha detected — solving via Browserless...");
  await snap(page, "captcha-detected");

  // Either the auto-solver finishes, or we trigger a manual solve.
  const result = await Promise.race([
    captcha.autoSolvedPromise,
    captcha.solve().catch((e) => ({ solved: false, error: e.message })),
  ]);
  log("captcha result:", result);
  await sleep(1500);
  return true;
}

/** Step 2 */
export async function gotoLogin(page) {
  log("navigating to", config.loginUrl);
  await page.goto(config.loginUrl, {
    waitUntil: "domcontentloaded",
    timeout: 90000,
  });
  // booking can be slow / serve an interim bot check before the form settles.
  // Wait explicitly for the username field (or an already-signed-in home).
  await page
    .waitForFunction(
      (sel) =>
        document.querySelector(sel) ||
        document.title.includes("·") ||
        document.title.includes("homepage"),
      { timeout: 60000 },
      selectors.username.input
    )
    .catch(() => {});
}

/**
 * Are we currently signed in? After hitting admin.booking.com a signed-in
 * session lands on a home page; a signed-out one shows the username field.
 */
export async function isLoggedIn(page) {
  await page.goto(config.loginUrl, {
    waitUntil: "domcontentloaded",
    timeout: 90000,
  });
  await sleep(1500);
  const hasLogin = await page.$(selectors.username.input);
  if (hasLogin) return false;
  const title = await page.title();
  // Signed-in pages are titled with the property name or "Group homepage".
  return Boolean(title && title.includes("·"));
}

/** Step 3 */
export async function submitUsername(page, username) {
  log("entering username:", username);
  await typeHuman(page, selectors.username.input, username);
  await snap(page, "01-username");
  await page.click(selectors.username.submit);
}

/** Step 4 (+ captcha handling) */
export async function submitPassword(page, password, captcha) {
  await page.waitForSelector(selectors.password.input, {
    visible: true,
    timeout: 30000,
  });
  log("entering password");
  await typeHuman(page, selectors.password.input, password);
  await snap(page, "02-password");
  await page.click(selectors.password.submit);

  await handleCaptchaIfPresent(page, captcha);
}

/** Step 5 — choose Text message (SMS) */
export async function chooseSmsVerification(page) {
  log("selecting SMS verification");
  await page.waitForSelector(selectors.verification.sms, {
    visible: true,
    timeout: 30000,
  });
  await snap(page, "03-verification-select");
  await page.click(selectors.verification.sms);
}

/** Step 6 — pick the phone number ending in the configured suffix, then send */
export async function selectPhoneAndSend(page, suffix = config.phoneSuffix) {
  await page.waitForSelector(selectors.phone.select, {
    visible: true,
    timeout: 30000,
  });

  // Find the <option> whose visible text ends with the suffix (e.g. "...408").
  const value = await page.$eval(
    selectors.phone.select,
    (sel, suffix) => {
      const opt = [...sel.options].find((o) =>
        o.textContent.replace(/\s+/g, "").endsWith(suffix)
      );
      return opt ? opt.value : null;
    },
    suffix
  );

  if (!value) {
    await snap(page, "04-number-not-found");
    throw new Error(`No phone number ending in "${suffix}" found`);
  }

  log(`selecting phone ending in ${suffix}`);
  await page.select(selectors.phone.select, value);
  await snap(page, "04-number-select");

  // Timestamp the send so Gmail polling only considers fresh mail.
  const sentAtSec = Math.floor(Date.now() / 1000);
  await page.click(selectors.phone.submit);
  return sentAtSec;
}

/** Step 8 — enter the OTP code and verify */
export async function submitCode(page, code) {
  await page.waitForSelector(selectors.code.input, {
    visible: true,
    timeout: 30000,
  });
  log("entering OTP code");
  await typeHuman(page, selectors.code.input, code);
  await snap(page, "05-enter-code");
  await page.click(selectors.code.submit);
}

/**
 * Step 9 — figure out whether we landed on the group home or a single-property
 * home. For a group login, navigate into the property matching bookingId.
 *
 * @returns {Promise<{type:'group'|'single', navigated?:boolean}>}
 */
export async function resolveHome(page, bookingId) {
  // Wait for either home to render.
  await page
    .waitForFunction(
      () => document.title && document.title.includes("·"),
      { timeout: 45000 }
    )
    .catch(() => {});
  await sleep(1500);

  const title = await page.title();
  await snap(page, "06-home");

  const isGroup = title.includes(selectors.groupHome.titleMatch);
  if (!isGroup) {
    log("landed on single-property home:", title);
    return { type: "single" };
  }

  log("landed on group home — locating property", bookingId);
  const linkSel = selectors.groupHome.propertyLinkByHotelId(bookingId);
  const href = await page
    .$eval(linkSel, (a) => a.href)
    .catch(() => null);

  if (!href) {
    await snap(page, "06-property-not-found");
    throw new Error(
      `Property with Booking ID ${bookingId} not found on group home`
    );
  }

  log("opening property:", href);
  await page.goto(href, { waitUntil: "domcontentloaded", timeout: 60000 });
  await snap(page, "07-property-open");
  return { type: "group", navigated: true };
}

/**
 * Full happy-path flow, steps 2–9. `fetchOtp(sentAtSec)` must resolve to the
 * OTP code (injected so this stays decoupled from Gmail).
 */
export async function runLoginFlow(page, captcha, account, fetchOtp) {
  await gotoLogin(page); // 2
  await submitUsername(page, account.username); // 3
  await submitPassword(page, account.password, captcha); // 4 (+captcha)
  await chooseSmsVerification(page); // 5
  const sentAtSec = await selectPhoneAndSend(page); // 6 (sends SMS)
  const code = await fetchOtp(sentAtSec); // 7
  await submitCode(page, code); // 8
  const home = await resolveHome(page, account.bookingId); // 9
  return home;
}