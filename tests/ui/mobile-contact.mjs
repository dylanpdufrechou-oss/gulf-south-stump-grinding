import puppeteer from "puppeteer-core";
import { mkdir } from "node:fs/promises";

const baseUrl = process.env.PREVIEW_BASE_URL || "http://localhost:3456";
const shotDir = process.env.SHOT_DIR || "/tmp/gssg-shots";
await mkdir(shotDir, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: "/opt/google/chrome/chrome",
  headless: true,
  args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
});

const failures = [];
function check(name, ok, detail = "") {
  if (!ok) failures.push(`${name}${detail ? `: ${detail}` : ""}`);
  console.log(`${ok ? "ok" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const page = await browser.newPage();

await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
await page.goto(`${baseUrl}/`, { waitUntil: "networkidle0" });
await page.screenshot({ path: `${shotDir}/after_header_mobile.png` });
const homePhone = await page.$eval("[data-testid='header-phone']", (el) => ({
  text: el.textContent || "",
  href: el.getAttribute("href"),
  visible: el.getClientRects().length > 0,
}));
check("mobile header phone is visible", homePhone.visible && homePhone.text.includes("224-7888") && homePhone.href === "tel:+19852247888", homePhone.text);

await page.goto(`${baseUrl}/contact`, { waitUntil: "networkidle0" });
await page.screenshot({ path: `${shotDir}/after_contact_mobile.png`, fullPage: true });

const mobile = await page.evaluate(() => {
  const bar = document.querySelector("[data-testid='mobile-contact-bar']");
  const phone = document.querySelector("[data-testid='header-phone']");
  const form = document.querySelector("[data-testid='quote-form']");
  const photos = document.querySelector("[data-testid='stump-photos']");
  const name = document.querySelector("#name");
  const tel = document.querySelector("#phone");
  const email = document.querySelector("#email");
  const city = document.querySelector("#city");
  const options = [...document.querySelectorAll("#serviceType option")].map((option) => option.textContent);
  const overflow = document.documentElement.scrollWidth <= window.innerWidth + 1;
  const barBox = bar?.getBoundingClientRect();
  return {
    barText: bar?.textContent || "",
    barHref: [...(bar?.querySelectorAll("a") || [])].map((link) => link.getAttribute("href")),
    barVisible: Boolean(barBox && barBox.height > 0 && barBox.bottom <= window.innerHeight + 2),
    phoneVisible: Boolean(phone && phone.getClientRects().length),
    phoneText: phone?.textContent || "",
    form: Boolean(form),
    photoAccept: photos?.getAttribute("accept"),
    autocomplete: {
      name: name?.getAttribute("autocomplete"),
      tel: tel?.getAttribute("autocomplete"),
      email: email?.getAttribute("autocomplete"),
      city: city?.getAttribute("autocomplete"),
    },
    options,
    overflow,
  };
});

check("sticky call/text bar is on screen", mobile.barVisible, mobile.barText);
check("sticky bar links", mobile.barHref[0] === "tel:+19852247888" && mobile.barHref[1] === "sms:+19852247888", mobile.barHref.join(","));
check("header phone still visible on the form", mobile.phoneVisible && mobile.phoneText.includes("224-7888"));
check("photo upload accepts images", mobile.photoAccept === "image/*");
check("autocomplete attributes", JSON.stringify(mobile.autocomplete) === JSON.stringify({ name: "name", tel: "tel", email: "email", city: "address-level2" }));
check("service list includes small tree removal", mobile.options.includes("Small Tree & Shrub Removal") && mobile.options.includes("Surface Root Removal"));
check("mobile page does not overflow sideways", mobile.overflow);

await page.type("#name", "Anna Test");
await page.type("#phone", "9855550199");
await page.type("#city", "Covington");
await page.type("#details", "Two small stumps behind the fence");
await new Promise((resolve) => setTimeout(resolve, 2600));
await page.$eval("[data-testid='quote-form']", (form) => form.requestSubmit());
await page.waitForSelector("[data-testid='quote-error']");
const preserved = await page.evaluate(() => ({
  name: document.querySelector("#name")?.value,
  phone: document.querySelector("#phone")?.value,
  city: document.querySelector("#city")?.value,
  details: document.querySelector("#details")?.value,
  success: Boolean(document.querySelector("[data-testid='quote-success']")),
  call: document.querySelector("[data-testid='quote-call-fallback']")?.getAttribute("href"),
  text: document.querySelector("[data-testid='quote-text-fallback']")?.getAttribute("href"),
  error: document.querySelector("[data-testid='quote-error']")?.textContent || "",
}));
check("storage failure keeps typed values", preserved.name === "Anna Test" && preserved.phone === "9855550199" && preserved.city === "Covington" && preserved.details.includes("fence"));
check("storage failure does not show confirmation", preserved.success === false);
check("storage failure shows call and text", preserved.call === "tel:+19852247888" && preserved.text === "sms:+19852247888", preserved.error);
await page.screenshot({ path: `${shotDir}/after_storage_error_mobile.png`, fullPage: true });

await page.setRequestInterception(true);
page.on("request", (request) => {
  const pathname = new URL(request.url()).pathname;
  if (pathname !== "/api/quote") {
    request.continue();
    return;
  }
  const raw = request.postData() || "";
  const body = raw.includes("false-ok") ? { ok: true } : { ok: true, leadId: "WEB-20261220-AB23" };
  const useFalse = raw.includes("False Confirm");
  request.respond({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(useFalse ? { ok: true } : body),
  });
});

await page.goto(`${baseUrl}/contact`, { waitUntil: "networkidle0" });
await page.type("#name", "False Confirm");
await page.type("#phone", "9855550199");
await page.type("#city", "Folsom");
await new Promise((resolve) => setTimeout(resolve, 2600));
await page.$eval("[data-testid='quote-form']", (form) => form.requestSubmit());
await page.waitForSelector("[data-testid='quote-error']");
const falseOk = await page.$("[data-testid='quote-success']");
const falseName = await page.$eval("#name", (el) => el.value);
check("bare 200 does not confirm or clear the form", falseOk === null && falseName === "False Confirm");

await page.goto(`${baseUrl}/contact`, { waitUntil: "networkidle0" });
await page.type("#name", "Real Save");
await page.type("#phone", "9855550199");
await page.type("#city", "Folsom");
await new Promise((resolve) => setTimeout(resolve, 2600));
await page.$eval("[data-testid='quote-form']", (form) => form.requestSubmit());
await page.waitForSelector("[data-testid='quote-success']");
const successText = await page.$eval("[data-testid='quote-success']", (el) => el.textContent || "");
check("verified lead id shows confirmation", successText.includes("WEB-20261220-AB23") && successText.includes("Request received"));
await page.screenshot({ path: `${shotDir}/after_success_mobile.png`, fullPage: true });

await page.setViewport({ width: 1440, height: 1700 });
await page.goto(`${baseUrl}/contact`, { waitUntil: "networkidle0" });
await page.screenshot({ path: `${shotDir}/after_contact_desktop.png`, fullPage: true });
const desktop = await page.evaluate(() => {
  const bar = document.querySelector("[data-testid='mobile-contact-bar']");
  const mobilePhone = document.querySelector("[data-testid='header-phone']");
  const desktopPhone = document.querySelector("[data-testid='header-phone-desktop']");
  const visible = (el) => {
    if (!el) return false;
    const style = getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden" && el.getClientRects().length > 0;
  };
  return { bar: visible(bar), mobilePhone: visible(mobilePhone), desktopPhone: visible(desktopPhone), desktopText: desktopPhone?.textContent || "" };
});
check("desktop hides the mobile bar", desktop.bar === false);
check("desktop shows the header phone number", desktop.desktopPhone && desktop.desktopText.includes("224-7888"));

await page.goto(`${baseUrl}/commercial`, { waitUntil: "networkidle0" });
const commercial = await page.evaluate(() => document.body.innerText);
check("commercial page does not offer land clearing", !/land clearing/i.test(commercial));
check("commercial page names small tree and shrub removal", /small tree and shrub removal/i.test(commercial));

const health = await page.evaluate(async (url) => {
  const response = await fetch(url);
  const body = await response.json();
  return { status: response.status, body };
}, `${baseUrl}/api/quote/health`);
check("health reports storage down when unconfigured", health.status === 503 && health.body.status === "down" && health.body.storage.mode === "unconfigured");
check("health exposes no secrets", !JSON.stringify(health.body).includes("DATABASE_URL") && !JSON.stringify(health.body).match(/postgres:\/\//));

await browser.close();

if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log("ui checks passed");
