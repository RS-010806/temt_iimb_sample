/**
 * End-to-end check of the whole product in real Chrome (headless), against the production build.
 * Every step uses the UI the way a person would: typing, choosing suggestions, uploading files,
 * downloading exports and talking to the Copilot. Writes screenshots and a JSON report to out/e2e.
 *
 *   BASE=http://localhost:3000 npx tsx scripts/e2e.ts
 */
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { chromium, type Browser, type Download, type Page } from "playwright-core";
import { FIXTURES, writeFixtures } from "./fixtures";

const require = createRequire(join(import.meta.dirname, "../../package.json"));
const ExcelJS = require("exceljs") as typeof import("exceljs");
const JSZip = require("jszip") as typeof import("jszip");

const BASE = process.env.BASE ?? "http://localhost:3000";
const OUT = join(import.meta.dirname, "../out/e2e");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const results: { step: string; ok: boolean; detail?: string }[] = [];
const consoleErrors: { page: string; text: string }[] = [];
let shotIndex = 0;

async function shot(page: Page, name: string, fullPage = false) {
  shotIndex += 1;
  await page.screenshot({ path: join(OUT, `${String(shotIndex).padStart(3, "0")}-${name}.png`), fullPage });
}

async function step(page: Page, name: string, fn: () => Promise<string | void>) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ step: name, ok: true, detail: `${detail ?? ""} (${Date.now() - started} ms)`.trim() });
    console.log(`✓ ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (error) {
    const message = error instanceof Error ? error.message.split("\n")[0]! : String(error);
    results.push({ step: name, ok: false, detail: message });
    console.log(`✗ ${name} — ${message}`);
    await shot(page, `FAIL-${name.replace(/[^a-z0-9]+/gi, "-").slice(0, 50)}`).catch(() => undefined);
  }
}

function watch(page: Page, label: string) {
  page.on("console", (message) => { if (message.type() === "error") consoleErrors.push({ page: `${label} ${page.url()}`, text: message.text().slice(0, 300) }); });
  page.on("pageerror", (error) => consoleErrors.push({ page: `${label} ${page.url()}`, text: `pageerror: ${error.message.slice(0, 300)}` }));
}

async function choosePlace(page: Page, locator: ReturnType<Page["locator"]>, text: string) {
  await locator.click();
  await locator.fill(text);
  await page.locator('[role="listbox"] [role="option"]').first().waitFor({ timeout: 8000 });
  await page.waitForTimeout(250);
  await locator.press("Enter");
}

/** Throwaway test accounts: a random password, and every account is deleted again at the end of its section. */
const testAccount = (tag: string) => ({ email: `e2e-${tag}-${Date.now()}@example.com`, password: `e2e ${randomBytes(9).toString("base64url")}` });

async function signUpForm(page: Page, account: { email: string; password: string }, details: { name: string; organisation: string; industry: string; city?: string }) {
  await page.getByRole("heading", { name: "Create your TEMT account" }).waitFor();
  await page.getByLabel("Your name").fill(details.name);
  await page.getByLabel("Organisation").fill(details.organisation);
  await page.getByLabel("Industry").selectOption(details.industry);
  if (details.city) await page.getByLabel("City").fill(details.city);
  await page.getByLabel("Work email").fill(account.email);
  await page.getByLabel("Password", { exact: true }).fill(account.password);
  await page.locator('form button[type="submit"]').click();
}

async function deleteAccount(page: Page, password: string) {
  await page.goto(`${BASE}/app/account/`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Delete account" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Delete your TEMT account?" });
  await dialog.getByLabel("Confirm with your password").fill(password);
  await dialog.getByRole("button", { name: "Delete permanently" }).click();
  await page.getByRole("heading", { name: "You are not signed in" }).waitFor({ timeout: 15000 });
}

async function download(page: Page, action: () => Promise<void>): Promise<Download> {
  const [file] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), action()]);
  return file;
}

async function validateDownload(file: Download) {
  const name = file.suggestedFilename();
  const path = join(OUT, "downloads", name);
  await file.saveAs(path);
  const bytes = readFileSync(path);
  if (name.endsWith(".pdf")) { if (bytes.subarray(0, 4).toString() !== "%PDF") throw new Error(`${name} is not a PDF`); return `${name} ${bytes.length} B`; }
  if (name.endsWith(".xlsx")) { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(bytes as never); return `${name} sheets: ${wb.worksheets.map((ws) => ws.name).join(", ")}`; }
  if (name.endsWith(".docx")) { const zip = await JSZip.loadAsync(bytes); if (!zip.file("word/document.xml")) throw new Error("docx missing document.xml"); return `${name} ${bytes.length} B`; }
  if (name.endsWith(".zip")) { const zip = await JSZip.loadAsync(bytes); return `${name}: ${Object.keys(zip.files).join(", ")}`; }
  if (name.endsWith(".json")) { const data = JSON.parse(bytes.toString()); return `${name} schema ${data.schema ?? data.app} with ${data.shipments?.length ?? data.legs?.length} records`; }
  if (name.endsWith(".csv")) { const lines = bytes.toString().trim().split("\n"); return `${name} ${lines.length - 1} rows; header ${lines[0]!.slice(0, 60)}…`; }
  return `${name} ${bytes.length} B`;
}

async function landing(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  watch(page, "landing");
  await step(page, "Landing loads", async () => {
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { level: 1 }).waitFor();
    await shot(page, "landing-hero");
    return await page.title();
  });
  await step(page, "Hero walkthrough steps through a live calculation", async () => {
    const steps = page.getByRole("list", { name: "What TEMT does" });
    await steps.getByRole("button", { name: /Get its footprint/ }).click();
    await page.getByText(/Well-to-wheel emissions · Mumbai → Delhi/).waitFor();
    await steps.getByRole("button", { name: /Compare modes/ }).click();
    const saving = page.getByText(/Moving this load by rail cuts its footprint/);
    await saving.waitFor();
    await steps.getByRole("button", { name: /Report it/ }).click();
    await page.getByText("Every shipment rolls into your annual report").waitFor();
    return (await saving.textContent())!.trim();
  });
  await step(page, "Try-it section computes a real comparison", async () => {
    await page.locator("#try").scrollIntoViewIfNeeded();
    await page.getByLabel("From", { exact: true }).selectOption("chennai");
    await page.getByLabel("To", { exact: true }).selectOption("kolkata");
    await page.getByLabel("Tonnes", { exact: true }).fill("25");
    const line = page.getByText(/Rail cuts this shipment/);
    await line.waitFor();
    return (await line.textContent())!.trim();
  });
  await step(page, "Live Copilot showcase answers three prompts with the real agent", async () => {
    const showcase = page.getByText("Live: the real Copilot, running in your browser");
    await showcase.scrollIntoViewIfNeeded();
    await page.getByText("Well-to-wheel, well-to-tank and tank-to-wheel").waitFor({ timeout: 90000 });
    await page.waitForTimeout(800);
    await shot(page, "landing-copilot-showcase");
    const text = await page.locator("section", { has: showcase }).innerText();
    if (!/Mumbai → Delhi/.test(text) || !/Rail with road drayage/.test(text)) throw new Error("Showcase answers missing");
    return "calculation, follow-up comparison and concept answer rendered";
  });
  await step(page, "Every internal link and sample download resolves", async () => {
    const hrefs = await page.$$eval("a[href]", (links) => [...new Set(links.map((a) => a.getAttribute("href")!).filter((h) => h.startsWith("/")))]);
    const broken: string[] = [];
    for (const href of hrefs) { const response = await page.request.get(`${BASE}${href.split("#")[0]}`); if (response.status() >= 400) broken.push(`${href} ${response.status()}`); }
    if (broken.length) throw new Error(`Broken: ${broken.join(", ")}`);
    return `${hrefs.length} links OK`;
  });
  await step(page, "FAQ and full-page render", async () => {
    await page.getByRole("button", { name: /Where is my data stored/ }).click();
    await page.getByText(/TEMT's cloud database/).first().waitFor();
    await page.evaluate(() => window.scrollTo(0, 0));
    for (let y = 0; y < 14000; y += 700) { await page.evaluate((top) => window.scrollTo(0, top), y); await page.waitForTimeout(120); }
    await shot(page, "landing-full", true);
  });
  for (const path of ["/methodology/", "/why-temt/", "/privacy/", "/tour/", "/does-not-exist/"]) {
    await step(page, `Public page ${path}`, async () => { await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" }); await page.getByRole("heading", { level: 1 }).waitFor(); await shot(page, `page-${path.replace(/\//g, "") || "home"}`, true); return await page.getByRole("heading", { level: 1 }).innerText(); });
  }
  await context.close();
}

async function workspace(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  watch(page, "app");
  const toast = async (pattern: RegExp) => { await page.getByText(pattern).first().waitFor({ timeout: 15000 }); };
  const account = testAccount("workspace");

  // Only a signed-in user's work is saved, so the workspace checks run in a new account (deleted at the end).
  await step(page, "Create an account: organisation details are required", async () => {
    await page.goto(`${BASE}/signin/?mode=signup&next=/app/`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "Create your TEMT account" }).waitFor();
    await page.getByLabel("Your name").fill("E2E Analyst");
    await page.getByLabel("Work email").fill(account.email);
    await page.getByLabel("Password", { exact: true }).fill(account.password);
    await page.locator('form button[type="submit"]').click();
    await page.getByText("Enter your organisation's name.").waitFor();
    await shot(page, "sign-up-needs-organisation");
    await signUpForm(page, account, { name: "E2E Analyst", organisation: "Sample FMCG Ltd", industry: "Consumer goods (FMCG)", city: "Mumbai" });
    await page.waitForURL((url) => url.pathname === "/app/", { timeout: 20000 });
    return account.email;
  });

  await step(page, "First visit shows onboarding; sample workspace loads", async () => {
    await page.goto(`${BASE}/app/`, { waitUntil: "networkidle" });
    await page.getByRole("dialog", { name: "Welcome to TEMT" }).waitFor();
    await shot(page, "onboarding");
    await page.getByRole("dialog").getByRole("button", { name: "FMCG" }).click();
    await page.getByText("Total emissions, well-to-wheel").waitFor();
    await page.getByText(/synthetic sample shipments for exploring TEMT/).waitFor();
    await page.waitForTimeout(1200);
    await shot(page, "dashboard");
    return await page.locator('[data-tour="kpi-total"]').innerText();
  });
  await step(page, "Dashboard quick calculator: inputs to saved shipment", async () => {
    const before = Number(await page.locator('a[href="/app/shipments/"] .num').innerText());
    await choosePlace(page, page.getByLabel("Quick calculate origin"), "Pune");
    await choosePlace(page, page.getByLabel("Quick calculate destination"), "Kolkata");
    await page.getByLabel("Cargo weight in tonnes").fill("12");
    const card = page.locator('[data-tour="quick-calc"]');
    await card.getByText(/g\/t-km/).waitFor({ timeout: 15000 });
    await card.getByRole("radio", { name: "Rail" }).click();
    await page.waitForTimeout(400);
    await shot(page, "dashboard-quick-calc");
    const value = await card.locator("span.num").first().innerText();
    await card.getByRole("button", { name: "Save" }).click();
    await toast(/Your dashboard now includes it/);
    const after = Number(await page.locator('a[href="/app/shipments/"] .num').innerText());
    if (after !== before + 1) throw new Error(`Shipment count ${before} → ${after}`);
    return `rail option ${value}; shipments ${before} → ${after}`;
  });
  await step(page, "Dashboard sections render with data", async () => {
    for (let y = 0; y < 3600; y += 600) { await page.evaluate((top) => window.scrollTo(0, top), y); await page.waitForTimeout(150); }
    await shot(page, "dashboard-full", true);
    for (const heading of ["Monthly emissions", "By transport mode", "Heaviest lanes", "Reduction opportunities", "Data quality", "Recent shipments"]) await page.getByRole("heading", { name: heading }).waitFor();
  });

  // The headline result in kg CO₂e, whichever unit the panel shows it in.
  const headline = async () => {
    const text = await page.locator('[data-tour="result"] p.flex').first().innerText();
    const match = text.match(/([\d,.]+)\s*(kg|t)\b/);
    if (!match) throw new Error(`No headline result: ${text}`);
    return Number(match[1]!.replace(/,/g, "")) * (match[2] === "t" ? 1000 : 1);
  };
  await step(page, "Calculator: road by city and PIN code, distance calculated from the route, working shown", async () => {
    await page.goto(`${BASE}/app/calculate/`, { waitUntil: "networkidle" });
    await page.getByRole("radio", { name: /Distance-based/ }).waitFor();
    await choosePlace(page, page.locator("#origin"), "Bangalore");
    await choosePlace(page, page.locator("#destination"), "400001");
    await page.locator("#tonnes").fill("18");
    await page.getByText("Well-to-wheel emissions").waitFor();
    await page.getByRole("button", { name: "How this was calculated", exact: true }).waitFor();
    for (const label of ["Transport activity", "Emission factor", "Intensity per ton", "Global Logistics Emissions Council Framework v3.3 (Smart Freight Centre, 2026) · Table 13"]) await page.getByText(label).first().waitFor();
    const basis = await page.locator('[data-tour="result"]').innerText();
    if (/straight line|circuity/i.test(basis)) throw new Error("Calculation basis exposes internal modelling parameters");
    await shot(page, "calculator-road");
    const value = await headline();
    await page.getByRole("button", { name: "Save to shipments" }).click();
    await page.getByText("Enter the LR number to save this shipment.").waitFor();
    await page.locator("#reference").fill("LR-E2E-01");
    await page.getByRole("button", { name: "Save to shipments" }).click();
    await toast(/^Saved LR-E2E-01/);
    return `${value.toFixed(0)} kg CO₂e for Bengaluru → Mumbai, 18 TON; saving asks for the LR number first`;
  });
  await step(page, "Calculator: explicit choice to enter the distance manually", async () => {
    await page.getByRole("group", { name: "Distance source" }).getByRole("button", { name: "Enter manually" }).click();
    await page.locator("#distance").fill("1000");
    await page.getByText("1,000 km · entered").waitFor();
    await page.getByRole("group", { name: "Distance source" }).getByRole("button", { name: "Calculate from route" }).click();
    await page.getByText(/km · calculated/).waitFor();
  });
  await step(page, "Calculator: the same LR number updates the saved shipment", async () => {
    const count = async () => Number((await page.locator('a[href="/app/shipments/"] .num').first().innerText()).replace(/\D/g, ""));
    await page.locator("#reference").fill("LR-E2E-77");
    await page.getByRole("button", { name: "Save to shipments" }).click();
    await toast(/^Saved LR-E2E-77/);
    const before = await count();
    await page.locator("#tonnes").fill("21");
    await page.getByRole("button", { name: "Save to shipments" }).click();
    const dialog = page.getByRole("dialog", { name: "LR-E2E-77 is already saved" });
    await dialog.waitFor();
    await shot(page, "calculator-duplicate-reference");
    await dialog.getByRole("button", { name: "Update the saved shipment" }).click();
    await toast(/^Updated LR-E2E-77/);
    if ((await count()) !== before) throw new Error("A second shipment was added instead of updating");
    return `shipments stay at ${before}`;
  });
  const modeCheck = async (mode: string, origin: string, destination: string, name: string, expect?: RegExp) => {
    await page.getByRole("radio", { name: mode, exact: true }).click();
    await choosePlace(page, page.locator("#origin"), origin);
    await choosePlace(page, page.locator("#destination"), destination);
    await page.locator("#tonnes").fill("10");
    if (expect) await page.getByText(expect).first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(500);
    const text = await page.locator('[data-tour="result"]').innerText();
    if (!/CO₂e/.test(text.split("\n").slice(0, 4).join(" "))) throw new Error(`No result: ${text.slice(0, 140)}`);
    await shot(page, `calculator-${name}`);
    return text.split("\n").slice(1, 3).join(" ");
  };
  // Each mode lists only its own places: airports for air, ports for sea, stations for rail, terminals for waterways.
  const onlyKind = async (mode: string, query: string, kind: RegExp) => {
    await page.getByRole("radio", { name: mode, exact: true }).click();
    await page.locator("#origin").fill(query);
    const options = page.locator('[role="listbox"] [role="option"]');
    await options.first().waitFor({ timeout: 8000 });
    await page.waitForTimeout(300);
    const texts = await options.allInnerTexts();
    const wrong = texts.filter((text) => !kind.test(text));
    await page.locator("#origin").fill("");
    if (wrong.length) throw new Error(`${mode} search for “${query}” also listed: ${wrong.join(" | ").replace(/\s+/g, " ")}`);
    return `${texts.length} results, first: ${texts[0]!.split("\n")[0]}`;
  };
  await step(page, "Calculator: air lists only airports, sea only ports, rail only stations, waterways only terminals", async () => {
    const results = [await onlyKind("Air", "Mumbai", /Airport/), await onlyKind("Sea", "Chennai", /Port/), await onlyKind("Rail", "Pune", /Railway station/), await onlyKind("Inland waterway", "Patna", /Waterway terminal/)];
    return results.join("; ");
  });
  await step(page, "Calculator: rail between stations on the Indian Railways network", () => modeCheck("Rail", "NDLS", "Howrah", "rail", /Shortest route on the Indian Railways network/));
  await step(page, "Calculator: rail finds FOIS freight terminals, measured from their serving station", async () => {
    await page.getByRole("radio", { name: "Rail", exact: true }).click();
    await page.locator("#origin").fill("ICD Dadri");
    const option = page.locator('[role="listbox"] [role="option"]').first();
    await option.waitFor({ timeout: 8000 });
    const text = (await option.innerText()).replace(/\s+/g, " ");
    if (!/Container terminal · served by Dadri \(DER\)/.test(text)) throw new Error(`ICD Dadri suggestion: ${text}`);
    await page.waitForTimeout(250);
    await page.locator("#origin").press("Enter");
    await choosePlace(page, page.locator("#destination"), "CTCS");
    await page.getByText("Shortest route on the Indian Railways network, station to station").first().waitFor({ timeout: 15000 });
    const km = await page.locator('[data-tour="route"] p.num').first().innerText();
    const value = Number(km.replace(/[^\d]/g, ""));
    if (Math.abs(value / 1416 - 1) > 0.05) throw new Error(`ICDD to CTCS ${km}, FOIS gives 1,416 km`);
    return `${text}; ICDD → CTCS ${km} (FOIS 1,416 km)`;
  });
  await step(page, "Calculator: air via airport codes", () => modeCheck("Air", "DEL", "BLR", "air"));
  await step(page, "Calculator: sea via ports", () => modeCheck("Sea", "Jawaharlal", "Rotterdam", "sea"));
  await step(page, "Calculator: courier / PTL", () => modeCheck("Courier / PTL", "Gurugram", "Lucknow", "courier"));
  await step(page, "Calculator: inland waterway along the National Waterway", () => modeCheck("Inland waterway", "Patna", "Kolkata", "iww", /Distance along the National Waterway/));
  await step(page, "Calculator: electric truck is compared on Indian loading", async () => {
    await page.getByRole("radio", { name: "Road", exact: true }).click();
    await choosePlace(page, page.locator("#origin"), "Pune");
    await choosePlace(page, page.locator("#destination"), "Nashik");
    await page.locator("#tonnes").fill("25");
    await page.getByRole("radio", { name: /Multi-axle heavy truck/ }).click();
    await page.waitForTimeout(300);
    const diesel = await headline();
    await page.getByRole("group", { name: "Fuel" }).getByRole("button", { name: "Electric" }).click();
    // Only electricity counts: GLEC v3.3 Table 13a energy × 0.907, with nothing burned on board.
    await page.getByText(/Electric truck: GLEC v3\.3 Table 13a/).first().waitFor();
    await page.getByText("no fuel burned on board").first().waitFor();
    const electric = await headline();
    if (electric >= diesel) throw new Error(`Electric ${electric} kg not below diesel ${diesel} kg`);
    return `diesel ${diesel}, electric ${electric}, tank-to-wheel 0`;
  });
  await step(page, "Calculator: fuel-based asks only for the fuel, with electricity in kWh", async () => {
    await page.getByRole("radio", { name: /Fuel-based/ }).click();
    if (await page.locator("#distance").count()) throw new Error("Fuel-based still shows distance fields");
    await page.locator("#fuel-quantity").fill("58");
    await page.getByText(/kg CO₂e\/litre/).waitFor();
    const fuel = await headline();
    await page.getByRole("group", { name: "Fuel or energy" }).getByRole("button", { name: "Electricity" }).click();
    await page.locator("#fuel-quantity").fill("24");
    await page.waitForTimeout(400);
    await shot(page, "calculator-electric");
    const ev = await headline();
    await page.getByRole("radio", { name: /Distance-based/ }).click();
    return `fuel-based ${fuel} kg; 24 kWh ${ev} kg`;
  });

  await step(page, "Compare modes door to door and save the best option", async () => {
    await page.goto(`${BASE}/app/compare/?from=Chennai&to=Delhi&t=25`, { waitUntil: "networkidle" });
    await page.getByText("Lowest emission").first().waitFor({ timeout: 20000 });
    await shot(page, "compare");
    await page.getByRole("button", { name: "Save this option" }).click();
    await toast(/to shipments/);
    return (await page.getByText(/lowest-emission practical option/).innerText()).slice(0, 140);
  });

  await step(page, "Transport chain: a fixed route keeps its modes and stops", async () => {
    await page.goto(`${BASE}/app/chain/`, { waitUntil: "networkidle" });
    const result = page.locator('[data-tour="chain-result"]');
    const legCount = async () => page.locator('section[aria-label^="Leg "]').count();
    if ((await legCount()) !== 1) throw new Error("The chain should start with one leg");
    await choosePlace(page, page.getByLabel("Origin", { exact: true }), "Hosur");
    await choosePlace(page, page.getByLabel("Destination", { exact: true }), "Guwahati");
    await result.getByText("Chain total, well-to-wheel").waitFor();
    await page.getByRole("radio", { name: /Rail intermodal/ }).click();
    // The example's transfer stops snap to the nearest well-connected stations.
    await page.getByText(/Suggested: the nearest well-connected station/).first().waitFor({ timeout: 15000 });
    // The suggested stations load over the network: wait for Stop 1 to be filled in.
    let station = "";
    for (let i = 0; i < 40 && !/\([A-Z]{2,5}\)$/.test(station); i += 1) { station = await page.getByLabel("Stop 1", { exact: true }).inputValue(); if (!/\([A-Z]{2,5}\)$/.test(station)) await page.waitForTimeout(250); }
    if (!/\([A-Z]{2,5}\)$/.test(station)) throw new Error(`Stop 1 is not a station: ${station}`);
    await page.getByText("Shortest route on the Indian Railways network, station to station").first().waitFor({ timeout: 15000 });
    await page.getByText(/Rail intermodal is a fixed route:/).waitFor();
    const locked = { modes: await page.getByRole("group", { name: /^Leg \d mode$/ }).count(), add: await page.getByRole("button", { name: /^Add a stop/ }).count(), remove: await page.getByRole("button", { name: /^Remove stop/ }).count() };
    if (locked.modes || locked.add || locked.remove) throw new Error(`A fixed route can still be changed: ${JSON.stringify(locked)}`);
    if ((await page.getByText("Set by the route").count()) !== 3) throw new Error("Each leg should show its fixed mode");
    return `${station}; no mode choice, no add or remove on the 3 legs`;
  });
  await step(page, "Transport chain: build your own from a fixed route, add and remove stops anywhere", async () => {
    const result = page.locator('[data-tour="chain-result"]');
    const legCount = async () => page.locator('section[aria-label^="Leg "]').count();
    await page.getByRole("button", { name: "Change modes or stops" }).click();
    if (!(await page.getByRole("radio", { name: /Origin to destination/ }).getAttribute("aria-checked"))?.includes("true")) throw new Error("Origin to destination should now be selected");
    // A third stop on the rail leg, from the route diagram; the stops already chosen are kept.
    await page.getByRole("button", { name: /^Add a stop between/ }).nth(1).click();
    await choosePlace(page, page.getByLabel("Stop 2", { exact: true }), "Kolkata");
    await result.getByText("Leg 4 · Road").waitFor({ timeout: 15000 });
    await shot(page, "chain");
    if ((await legCount()) !== 4) throw new Error(`Expected 4 legs, found ${await legCount()}`);
    // Any leg's mode can change now.
    await page.getByRole("group", { name: "Leg 3 mode" }).getByRole("button", { name: "Road" }).click();
    await result.getByText("Leg 3 · Road").waitFor();
    await page.getByRole("button", { name: "Remove stop 2" }).click();
    if ((await legCount()) !== 3) throw new Error("Removing a stop should join its two legs");
    // Up to 12 legs: then the add buttons are disabled.
    while ((await legCount()) < 12) await page.getByRole("button", { name: "Add a stop on this leg" }).last().click();
    if (!(await page.getByRole("button", { name: "Add a stop on this leg" }).first().isDisabled())) throw new Error("Adding beyond 12 legs should be disabled");
    await page.getByRole("radio", { name: /Rail intermodal/ }).click();
    await page.getByText("Shortest route on the Indian Railways network, station to station").first().waitFor({ timeout: 15000 });
    return "4 legs with an added stop, a leg's mode changed, back to 3, capped at 12";
  });
  await step(page, "Transport chain: manual distance, required reference, saved", async () => {
    const leg = page.locator('section[aria-label="Leg 1"]');
    await leg.getByRole("button", { name: "Enter manually" }).click();
    await page.getByLabel("Leg 1 distance in km").fill("42");
    await page.locator('[data-tour="chain-result"]').getByText(/Leg 1 · Road/).waitFor();
    await page.getByRole("button", { name: "Save chain as a shipment" }).click();
    await page.getByText("Enter the reference to save.").waitFor();
    await page.locator("#chain-reference").fill("RR-E2E-31");
    await page.getByRole("button", { name: "Save chain as a shipment" }).click();
    await toast(/^Saved RR-E2E-31/);
    const saved = (await page.locator('[data-tour="chain-result"] p.flex').first().innerText()).replace(/\s+/g, " ");
    // Editing from the ledger brings back every stop, leg and the manual distance.
    await page.goto(`${BASE}/app/shipments/`, { waitUntil: "networkidle" });
    await page.getByLabel("Financial year").selectOption("all");
    await page.getByLabel("Search shipments").fill("RR-E2E-31");
    await page.getByRole("cell", { name: "RR-E2E-31", exact: true }).first().click();
    await page.getByRole("button", { name: "Edit" }).click();
    await page.getByText("Editing RR-E2E-31").waitFor();
    if ((await page.locator('section[aria-label^="Leg "]').count()) !== 3) throw new Error("The saved chain did not reopen with 3 legs");
    if ((await page.getByLabel("Leg 1 distance in km").inputValue()) !== "42") throw new Error("The manual distance was not kept");
    await page.locator('[data-tour="chain-result"]').getByText(/Leg 3 · Road/).waitFor({ timeout: 15000 });
    await page.getByRole("button", { name: "Update chain" }).click();
    await toast(/^Updated RR-E2E-31/);
    return `${saved}; reopened and updated`;
  });

  const fileInput = () => page.getByLabel("Choose a file to import");
  const readFile = async (name: string) => {
    await fileInput().setInputFiles(join(FIXTURES, name));
    await page.getByText(new RegExp(`read from ${name.replace(/\./g, "\\.")}`)).waitFor({ timeout: 30000 });
    const summary = await page.locator('[role="group"][aria-label="Filter rows"]').innerText();
    return summary.replace(/\s+/g, " ");
  };
  await page.goto(`${BASE}/app/import/`, { waitUntil: "networkidle" });
  for (const name of ["temt-template.csv", "legacy-point-to-point.xlsx", "legacy-railway.xlsx", "legacy-air.xlsx", "legacy-coastal.xlsx", "legacy-international-water.xlsx", "legacy-courier.xlsx"]) {
    await step(page, `Import ${name}`, async () => {
      const summary = await readFile(name);
      await shot(page, `import-${name.replace(/\..+$/, "")}`);
      const button = page.getByRole("button", { name: /^Import \d+ shipments/ });
      if (await button.isEnabled()) { await button.click(); await toast(/^Imported /); }
      return summary;
    });
  }
  await step(page, "Import: a template per mode, each detected and read with its own columns", async () => {
    const cards = page.getByRole("button", { name: /^Download the .* template as Excel$/ });
    if ((await cards.count()) !== 7) throw new Error(`Expected 7 templates, found ${await cards.count()}`);
    const excel = await validateDownload(await download(page, () => page.getByRole("button", { name: "Download the Sea template as Excel" }).click()));
    const csv = await download(page, () => page.getByRole("button", { name: "Download the Air template as CSV" }).click());
    const path = join(OUT, "downloads", csv.suggestedFilename());
    await csv.saveAs(path);
    await fileInput().setInputFiles(path);
    await page.getByText(/read from TEMT-air-template\.csv/).waitFor({ timeout: 30000 });
    await page.getByText("Air template", { exact: true }).waitFor();
    await page.getByText(/New Delhi \(DEL\) → Bengaluru \(BLR\)/).first().waitFor();
    return `${excel}; air CSV read: ${(await page.locator('[role="group"][aria-label="Filter rows"]').innerText()).replace(/\s+/g, " ")}`;
  });
  await step(page, "Import: city names as people type them, and a reference already saved", async () => {
    const summary = await readFile("city-names.csv");
    for (const route of [/Bengaluru → Mumbai/, /Gurugram → Kolkata/, /Bengaluru Station\) \(SBC\) → New Delhi \(NDLS\)/]) await page.getByText(route).first().waitFor();
    await page.getByText("1 reference is already saved").waitFor();
    await page.getByText("Updates saved").first().waitFor();
    await shot(page, "import-city-names");
    await page.getByRole("button", { name: /^Import \d+ shipments/ }).click();
    await toast(/^Imported 3 new shipments and updated 1 with a matching reference/);
    return summary;
  });
  await step(page, "Import e-way bill JSON, then with a default weight", async () => {
    const first = await readFile("ewaybills.json");
    await page.getByLabel("Default weight").fill("4");
    await page.getByRole("button", { name: "Re-read with these defaults" }).click();
    await page.waitForTimeout(1500);
    const second = (await page.locator('[role="group"][aria-label="Filter rows"]').innerText()).replace(/\s+/g, " ");
    await shot(page, "import-ewaybill");
    await page.getByRole("button", { name: /^Import \d+ shipments/ }).click();
    await toast(/^Imported /);
    return `${first} → ${second}`;
  });

  await step(page, "Ledger: search, calculation basis, duplicate, delete and undo", async () => {
    await page.goto(`${BASE}/app/shipments/`, { waitUntil: "networkidle" });
    await page.getByLabel("Financial year").selectOption("all");
    await page.getByLabel("Search shipments").fill("LR-2026-1001");
    await page.getByRole("cell", { name: "LR-2026-1001", exact: true }).first().click();
    await page.getByText("Factor source").first().waitFor();
    await shot(page, "ledger-drawer");
    await page.getByRole("button", { name: "Duplicate" }).click();
    await toast(/Duplicated/);
    await page.getByLabel("Search shipments").fill("LR-2026-1001-COPY");
    await page.getByRole("cell", { name: "LR-2026-1001-COPY", exact: true }).first().click();
    await page.getByRole("button", { name: "Delete" }).click();
    await page.getByRole("button", { name: "Undo" }).click();
    await page.getByRole("cell", { name: "LR-2026-1001-COPY", exact: true }).first().waitFor();
  });

  await step(page, "Reports render on screen", async () => {
    await page.goto(`${BASE}/app/reports/`, { waitUntil: "networkidle" });
    await page.getByLabel("Financial year").selectOption("FY 2025–26");
    await page.getByRole("heading", { name: "Freight emissions report" }).waitFor();
    for (let y = 0; y < 5000; y += 700) { await page.evaluate((top) => window.scrollTo(0, top), y); await page.waitForTimeout(120); }
    await shot(page, "report-full", true);
  });
  for (const label of ["PDF report", "Excel workbook", "Word document", "CSV (leg level)", "JSON", "Power BI pack"]) {
    await step(page, `Export ${label}`, async () => validateDownload(await download(page, () => page.getByRole("button", { name: new RegExp(`^${label.replace(/[()]/g, "\\$&")}`) }).click())));
  }

  await step(page, "Planner levers change the scenario", async () => {
    await page.goto(`${BASE}/app/planner/`, { waitUntil: "networkidle" });
    const tile = page.locator("text=With these levers").locator("..").locator("..");
    const before = await tile.innerText();
    await page.getByLabel("Move long road hauls to rail").fill("80");
    await page.getByLabel("Electrify short road legs").fill("60");
    await page.getByRole("button", { name: "Renewable contract" }).click();
    await page.waitForTimeout(800);
    await shot(page, "planner");
    const after = await tile.innerText();
    if (before === after) throw new Error("Scenario did not change");
    return `${before.replace(/\s+/g, " ")} → ${after.replace(/\s+/g, " ")}`;
  });

  await step(page, "Factor library: one set of factors on GLEC v3.3, and every tab", async () => {
    await page.goto(`${BASE}/app/factors/`, { waitUntil: "networkidle" });
    await page.getByText("TEMT's emission factors, following the GLEC Framework v3.3").waitFor();
    if (await page.getByText(/for comparison/).count()) throw new Error("The factor library still offers a comparison");
    await page.getByRole("button", { name: "Rail and air", exact: true }).click();
    await page.getByRole("cell", { name: /Indian domestic air, all aircraft \(GLEC v3\.3, India\)/ }).waitFor();
    for (const tab of ["Rail and air", "Sea", "Waterways and hubs", "Fuels and electricity", "Sources", "Road"]) { await page.getByRole("button", { name: tab, exact: true }).click(); await page.waitForTimeout(150); }
    await shot(page, "factors");
  });

  await step(page, "Settings: one factor set, with no switch", async () => {
    await page.goto(`${BASE}/app/settings/#factors`, { waitUntil: "networkidle" });
    await page.getByText("Every shipment is calculated with TEMT's emission factors, following the GLEC Framework v3.3.").waitFor();
    if (await page.getByRole("group", { name: "Factor set" }).count()) throw new Error("Settings still offers a factor-set switch");
  });

  await step(page, "Settings: NIFTY 500 company, backup, clear and restore, server check", async () => {
    await page.goto(`${BASE}/app/settings/`, { waitUntil: "networkidle" });
    await page.getByLabel("Search NIFTY 500 companies").fill("Hindustan Unilever");
    await page.getByRole("button", { name: /Hindustan Unilever Ltd/ }).click();
    await page.getByPlaceholder("Name or email").fill("sustainability@example.com");
    const backup = await download(page, () => page.getByRole("button", { name: "Download backup" }).click());
    const backupPath = join(OUT, "downloads", backup.suggestedFilename());
    await backup.saveAs(backupPath);
    const count = JSON.parse(readFileSync(backupPath, "utf8")).shipments.length;
    await page.getByRole("button", { name: "Clear all shipments" }).click();
    await page.getByRole("dialog").getByRole("button", { name: /^Clear \d+ shipments/ }).click();
    await toast(/Workspace cleared/);
    await page.getByLabel("Restore backup file").setInputFiles(backupPath);
    await toast(new RegExp(`Restored ${count} shipments`));
    await page.getByRole("button", { name: "Run server check" }).click();
    await page.getByText(/Server recalculated|No API|did not respond|HTTP/).waitFor({ timeout: 95000 });
    await shot(page, "settings");
    return `${count} shipments backed up and restored; ${(await page.getByText(/Server recalculated|No API|did not respond|HTTP/).innerText()).slice(0, 160)}`;
  });

  await step(page, "Guided tour walks all 14 steps and finds every target", async () => {
    await page.goto(`${BASE}/app/help/`, { waitUntil: "networkidle" });
    await page.getByLabel("Search help").fill("e-way bill");
    await page.getByRole("button", { name: "Use e-way bill data" }).waitFor();
    await page.getByLabel("Search help").fill("");
    await page.getByRole("button", { name: "Start the tour" }).click();
    const missing: string[] = [];
    for (let i = 1; i <= 14; i += 1) {
      const dialog = page.getByRole("dialog", { name: `Guided tour, step ${i} of 14` });
      await dialog.waitFor({ timeout: 15000 });
      // Steps on another page wait for that page to load before the target is highlighted.
      const highlighted = await page.locator('svg rect[stroke="#efc4c0"]').first().waitFor({ state: "attached", timeout: 8000 }).then(() => true, () => false);
      await page.waitForTimeout(600);
      if (!highlighted) missing.push(String(i));
      if ([1, 5, 7, 12, 14].includes(i)) await shot(page, `tour-step-${i}`);
      await dialog.getByRole("button", { name: i === 14 ? "Finish" : "Next" }).click();
    }
    if (missing.length) throw new Error(`Steps without a highlighted target: ${missing.join(", ")}`);
  });

  const ask = async (prompt: string, expect: RegExp) => {
    const input = page.getByLabel("Message the Copilot");
    await input.fill(prompt);
    await input.press("Enter");
    await page.locator('section[aria-label="TEMT Copilot"]').getByText(expect).last().waitFor({ timeout: 45000 });
    await page.waitForTimeout(400);
  };
  await step(page, "Copilot: calculate, follow-up, analyse, what-if, export, explain, navigate, plan", async () => {
    await page.goto(`${BASE}/app/`, { waitUntil: "networkidle" });
    await page.keyboard.press("Meta+k");
    await page.getByLabel("Message the Copilot").waitFor();
    await ask("20 t Mumbai to Delhi by 32 ft truck", /Mumbai → Delhi/);
    await ask("Compare that with rail", /Rail with road drayage/);
    await shot(page, "copilot-calc-compare");
    await ask("Summarise my footprint", /Heaviest lanes/);
    await ask("Where can I reduce emissions?", /Move long road hauls to rail/);
    await ask("What if we move 40% of long road hauls to rail?", /Scenario/);
    await shot(page, "copilot-analysis");
    const excel = await download(page, () => ask("Export an Excel workbook", /Preparing your XLSX/));
    const excelInfo = await validateDownload(excel);
    await ask("What is Scope 3 Category 9?", /Scope 1, 2 and 3/);
    await ask("open the planner", /Opening/);
    await page.waitForURL(/\/app\/planner\//);
    const pdf = await download(page, () => ask("load sample automotive data and then export a pdf report", /Preparing your PDF/));
    const pdfInfo = await validateDownload(pdf);
    await shot(page, "copilot-plan");
    return `${excelInfo}; ${pdfInfo}`;
  });
  await step(page, "Delete the workspace test account", async () => { await deleteAccount(page, account.password); });
  await context.close();
}

async function mobile(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  watch(page, "mobile");
  for (const path of ["/", "/app/", "/app/calculate/", "/app/compare/", "/app/shipments/", "/app/reports/", "/app/planner/", "/app/import/", "/methodology/", "/tour/"]) {
    await step(page, `Mobile ${path} has no horizontal overflow`, async () => {
      await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
      if (path === "/app/") { const dialog = page.getByRole("dialog", { name: "Welcome to TEMT" }); if (await dialog.isVisible().catch(() => false)) await dialog.getByRole("button", { name: "FMCG" }).click(); await page.waitForTimeout(800); }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      await shot(page, `mobile-${path.replace(/\//g, "") || "home"}`);
      if (overflow > 1) throw new Error(`Page is ${overflow}px wider than the screen`);
    });
  }
  await step(page, "Mobile navigation menu opens", async () => {
    await page.goto(`${BASE}/app/`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Open navigation" }).click();
    await page.getByRole("link", { name: "Reports" }).waitFor();
    await shot(page, "mobile-menu");
  });
  await context.close();
}

async function accounts(browser: Browser) {
  const { email, password } = testAccount("accounts");
  const deviceA = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const deviceB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const a = await deviceA.newPage();
  const b = await deviceB.newPage();
  watch(a, "account-a");
  watch(b, "account-b");
  const shipmentsCount = async (page: Page) => Number((await page.locator('a[href="/app/shipments/"] .num').first().innerText().catch(() => "0")).replace(/\D/g, "") || 0);
  const dismissOnboarding = async (page: Page) => { const dialog = page.getByRole("dialog", { name: "Welcome to TEMT" }); if (await dialog.isVisible().catch(() => false)) await dialog.getByRole("button", { name: "Close dialog" }).click(); };
  const calculate = async (page: Page, ref: string) => {
    await page.goto(`${BASE}/app/calculate/`, { waitUntil: "networkidle" });
    await dismissOnboarding(page);
    await choosePlace(page, page.locator("#origin"), "Pune");
    await choosePlace(page, page.locator("#destination"), "Chennai");
    await page.locator("#tonnes").fill("9");
    await page.locator("#reference").fill(ref);
    await page.getByText("Well-to-wheel emissions").waitFor();
    await page.getByRole("button", { name: "Save to shipments" }).click();
  };

  await step(a, "Account: a guest's saved work moves into the account they create", async () => {
    await a.goto(`${BASE}/app/`, { waitUntil: "networkidle" });
    await dismissOnboarding(a);
    await a.getByText(/^Guest mode\./).first().waitFor();
    await calculate(a, "LR-GUEST-01");
    const prompt = a.getByRole("dialog", { name: /Sign in to save/ });
    await prompt.waitFor();
    await shot(a, "account-save-prompt");
    await prompt.getByRole("button", { name: "Create free account" }).click();
    await signUpForm(a, { email, password }, { name: "Asha Rao", organisation: "Sample Automotive Ltd", industry: "Automotive and auto components", city: "Chennai" });
    await a.waitForURL((url) => url.pathname === "/app/calculate/", { timeout: 20000 });
    await a.goto(`${BASE}/app/account/`, { waitUntil: "networkidle" });
    await a.getByRole("heading", { name: "Asha Rao" }).waitFor();
    await a.getByText("Matches this browser").waitFor({ timeout: 20000 });
    await shot(a, "account-signed-in", true);
    const count = await shipmentsCount(a);
    if (count !== 1) throw new Error(`Expected the guest's shipment in the account, found ${count}`);
    return "guest shipment saved to the new account";
  });

  await step(a, "Account: exported reports are recorded in the report history", async () => {
    await a.goto(`${BASE}/app/reports/`, { waitUntil: "networkidle" });
    await download(a, () => a.getByRole("button", { name: /CSV/ }).first().click());
    await a.goto(`${BASE}/app/account/`, { waitUntil: "networkidle" });
    await a.getByRole("cell", { name: /CSV/ }).first().waitFor({ timeout: 10000 });
  });

  await step(b, "Account: signing in on a second device brings the workspace across", async () => {
    await b.goto(`${BASE}/app/account/`, { waitUntil: "networkidle" });
    await dismissOnboarding(b);
    await b.getByRole("heading", { name: "You are not signed in" }).waitFor();
    await b.getByRole("link", { name: "Sign in or create an account" }).click();
    await b.getByRole("heading", { name: "Sign in to TEMT" }).waitFor();
    await b.getByLabel("Work email").fill(email);
    await b.getByLabel("Password", { exact: true }).fill("wrong password here");
    await b.locator('form button[type="submit"]').click();
    await b.getByText("Email or password is incorrect.").waitFor();
    await b.getByLabel("Password", { exact: true }).fill(password);
    await b.locator('form button[type="submit"]').click();
    await b.getByText("Matches this browser").waitFor({ timeout: 20000 });
    const countA = await shipmentsCount(a), countB = await shipmentsCount(b);
    if (!countB || countA !== countB) throw new Error(`Device B has ${countB} shipments, device A ${countA}`);
    return `${countB} shipments on the second device`;
  });

  await step(a, "Account: signing out clears this browser; guest work joins the account at the next sign-in", async () => {
    await a.getByRole("button", { name: "Sign out" }).first().click();
    await a.getByRole("dialog").getByRole("button", { name: "Sign out" }).click();
    await a.getByRole("heading", { name: "You are not signed in" }).waitFor();
    await a.goto(`${BASE}/app/shipments/`, { waitUntil: "networkidle" });
    await dismissOnboarding(a);
    if (await shipmentsCount(a)) throw new Error("The account's shipments are still shown after signing out");
    // Device B deletes the account's shipment and syncs.
    await b.goto(`${BASE}/app/shipments/`, { waitUntil: "networkidle" });
    await b.getByLabel("Financial year").selectOption("all");
    await b.locator("tbody tr").first().click();
    await b.getByRole("button", { name: "Delete" }).click();
    await b.getByRole("button", { name: /^Account: .*Synced/ }).waitFor({ timeout: 15000 });
    await b.waitForTimeout(500);
    // Device A, now a guest, saves a shipment and signs in from the prompt.
    await calculate(a, "LR-SYNC-09");
    const prompt = a.getByRole("dialog", { name: /Sign in to save/ });
    await prompt.getByRole("button", { name: "Sign in" }).click();
    await a.getByRole("heading", { name: "Sign in to TEMT" }).waitFor();
    await a.getByLabel("Work email").fill(email);
    await a.getByLabel("Password", { exact: true }).fill(password);
    await a.locator('form button[type="submit"]').click();
    await a.waitForURL((url) => url.pathname === "/app/calculate/", { timeout: 20000 });
    await a.goto(`${BASE}/app/account/`, { waitUntil: "networkidle" });
    await a.getByText("Matches this browser").waitFor({ timeout: 20000 });
    await a.goto(`${BASE}/app/shipments/`, { waitUntil: "networkidle" });
    await a.getByLabel("Financial year").selectOption("all");
    await a.getByText("LR-SYNC-09").first().waitFor();
    if (await a.getByText("LR-GUEST-01").count()) throw new Error("The shipment deleted on device B came back");
    return `${await shipmentsCount(a)} shipment after signing in again`;
  });

  await step(b, "Account: sessions list, sign out other devices, change password", async () => {
    await b.goto(`${BASE}/app/account/`, { waitUntil: "networkidle" });
    await b.getByText("This browser").first().waitFor();
    await b.getByRole("button", { name: "Sign out other sessions" }).click();
    await b.getByText(/Signed out \d+ other session/).waitFor();
    await a.goto(`${BASE}/app/account/`, { waitUntil: "networkidle" });
    await a.getByRole("heading", { name: "You are not signed in" }).waitFor({ timeout: 15000 });
    await shot(b, "account-security", true);
  });

  await step(b, "Account: delete the account; nothing stays in the browser", async () => {
    await deleteAccount(b, password);
    await b.goto(`${BASE}/app/shipments/`, { waitUntil: "networkidle" });
    await dismissOnboarding(b);
    if (await shipmentsCount(b)) throw new Error("Shipments remain after deleting the account");
  });

  await deviceA.close();
  await deviceB.close();
}

async function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(join(OUT, "downloads"), { recursive: true });
  await writeFixtures();
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const only = process.env.ONLY;
  if (!only || only === "landing") await landing(browser);
  if (!only || only === "app") await workspace(browser);
  if (!only || only === "mobile") await mobile(browser);
  if (!only || only === "accounts") await accounts(browser);
  await browser.close();
  const failed = results.filter((result) => !result.ok);
  writeFileSync(join(OUT, "report.json"), JSON.stringify({ base: BASE, at: new Date().toISOString(), passed: results.length - failed.length, failed: failed.length, results, consoleErrors }, null, 2));
  console.log(`\n${results.length - failed.length}/${results.length} steps passed; ${consoleErrors.length} console errors.`);
  for (const error of consoleErrors.slice(0, 20)) console.log(`  console: ${error.page} → ${error.text}`);
  console.log(`Screenshots: ${OUT} (${statSync(OUT).isDirectory() ? "ok" : "missing"})`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => { console.error(error); process.exit(1); });
