import { chromium } from "playwright";

const browser = await chromium.launch({
  headless: true,
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
});
const page = await browser.newPage();
let runRequests = 0;
const pageErrors = [];
const requests = [];
page.on("pageerror", error => pageErrors.push(error.message));
page.on("console", message => { if (message.type() === "error") pageErrors.push(message.text()); });
page.on("request", request => { if (request.url().includes("/api/")) requests.push(`${request.method()} ${request.url()}`); });

await page.addInitScript(() => {
  localStorage.setItem("shangtong-tool-environment", "project2");
  localStorage.setItem("shangtong-favorite-stores-project2-Quanzhou", JSON.stringify(["8718"]));
  localStorage.setItem("shangtong-favorite-warehouses-project2-Quanzhou", JSON.stringify(["233"]));
  localStorage.setItem("shangtong-favorite-logistics-v2-project2-Quanzhou", JSON.stringify(["435"]));
});
await page.route("**/api/run?environment=project2", async route => {
  runRequests += 1;
  await route.fulfill({ contentType: "application/json", status: 202, body: JSON.stringify({ id: "ui-smoke-job" }) });
});
await page.route("**/api/jobs/ui-smoke-job", async route => {
  await route.fulfill({ contentType: "application/json", body: JSON.stringify({ status: "success", progress: [], logs: [], result: { orderNos: ["ui-smoke"], orderCount: "1 单", skuCount: "1 种/单" } }) });
});

await page.goto("http://127.0.0.1:4185/", { waitUntil: "networkidle" });
await page.waitForFunction(() => document.querySelector("#store")?.value === "8718");
await page.locator("#globalConfirm").check();
await page.locator("#runButton").click();
await page.waitForTimeout(250);
if (runRequests !== 1) throw new Error(`Expected one POST /api/run request, received ${runRequests}; requests: ${requests.join(" | ")}; page errors: ${pageErrors.join(" | ")}`);
console.log("UI start smoke test passed: click emitted one POST /api/run");
await browser.close();
