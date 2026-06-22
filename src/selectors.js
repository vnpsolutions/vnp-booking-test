/**
 * Stable selectors for the booking.com Extranet sign-in flow.
 *
 * booking.com ships hashed/obfuscated CSS class names that rotate on every
 * deploy, so we deliberately avoid classes. We anchor on stable hooks:
 * element ids, `name` attributes, `nw-*` behavioural classes, and visible
 * text. Derived from the captured pages in reference_html/.
 */
export const selectors = {
  // Step 3 — username (reference_html/username.html)
  username: {
    input: "#loginname",
    submit: 'button[type="submit"]',
  },

  // Step 4 — password (reference_html/password.html)
  password: {
    input: "#password",
    submit: 'button[type="submit"]',
  },

  // Step 5 — choose verification method (reference_html/verification_select.html)
  verification: {
    sms: "a.nw-sms-verification-link",
    call: "a.nw-call-verification-link",
    unableToVerify: "a.nw-unable-to-verify-link",
  },

  // Step 6 — choose phone number (reference_html/number_select.html)
  // <select id="selected_phone"> with <option> text like "+16*****0408"
  phone: {
    select: "#selected_phone",
    submit: 'button[type="submit"]', // "Send verification code"
  },

  // Step 8 — enter OTP (reference_html/enter_code.html)
  // The card-details re-auth uses booking's LEGACY "Two Factor Authentication"
  // page with a different (non-#sms_code) field — handled heuristically.
  code: {
    input: "#sms_code",
    submit: 'button[type="submit"]', // "Verify now"
    submitTexts: ["Verify now", "Verify", "Submit", "Confirm"],
    pageTextHints: ["Two Factor Authentication", "Verification code", "verification code"],
  },

  // Finance → Virtual Cards Management (reference_html/vcc_management.html)
  vcc: {
    // direct path on admin.booking.com; ?route=vccs_to_charge opens the right tab
    managePath: "/hotel/hoteladmin/extranet_ng/manage/vccs_management.html",
    // top-nav "Finance" item (10 nav buttons share data-test-id; match by text)
    financeNavTitle: "Finance",
    chargeTab: 'button.bui-tab__link[title="Virtual cards to charge"]',
    // "View card details" link(s) in the charge list; opens new tab → re-auth
    viewCardLink: "a.pay-hub__view_cc_link",
    // the charge list table + rows (for scraping every reservation)
    table: "table.pay-hub__table",
    tableRows: "table.pay-hub__table tbody tr",
    // success page (secure-admin.booking.com/booking_cc_details.html)
    detailsTitleMatch: "Credit Card Details",
  },

  // Step 9 — group home (reference_html/group_home_page_example.html)
  // property rows link out with `?...&hotel_id=<bookingId>`
  groupHome: {
    titleMatch: "Group homepage",
    // built dynamically: a[href*="hotel_id=<bookingId>"]
    propertyLinkByHotelId: (hotelId) => `a[href*="hotel_id=${hotelId}"]`,
  },
};
