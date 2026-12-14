import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout !== "function") {
  AbortSignal.timeout = (ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  };
}
if (typeof globalThis.fetch !== "function" || typeof globalThis.FormData !== "function" || typeof globalThis.Blob !== "function") {
  try {
    const undici = require("undici");
    if (typeof globalThis.fetch !== "function") globalThis.fetch = undici.fetch;
    if (typeof globalThis.Headers !== "function") globalThis.Headers = undici.Headers;
    if (typeof globalThis.Request !== "function") globalThis.Request = undici.Request;
    if (typeof globalThis.Response !== "function") globalThis.Response = undici.Response;
    if (typeof globalThis.FormData !== "function") globalThis.FormData = undici.FormData;
    if (typeof globalThis.Blob !== "function") globalThis.Blob = undici.Blob;
    if (typeof globalThis.File !== "function" && undici.File) globalThis.File = undici.File;
  } catch {
    // optional dependency for Node 16 hosts
  }
}
if (typeof globalThis.Blob !== "function") {
  globalThis.Blob = class Blob {
    constructor(parts = [], options = {}) {
      const chunks = parts.map((part) => {
        if (typeof part === "string") return Buffer.from(part);
        if (Buffer.isBuffer(part)) return part;
        if (part instanceof Uint8Array) return Buffer.from(part);
        return Buffer.from(String(part));
      });
      this._buf = Buffer.concat(chunks);
      this.type = options.type || "";
      this.size = this._buf.length;
    }
    async arrayBuffer() {
      return this._buf.buffer.slice(this._buf.byteOffset, this._buf.byteOffset + this._buf.byteLength);
    }
    stream() {
      const { Readable } = require("node:stream");
      return Readable.from(this._buf);
    }
  };
}
let chromiumLoader = null;
async function getChromium() {
  if (!chromiumLoader) chromiumLoader = import("playwright").then(mod => mod.chromium);
  return chromiumLoader;
}

function buildMultipartFile(fieldName, fileName, contentType, bytes) {
  const boundary = "----wmsToolForm" + Date.now().toString(16) + Math.random().toString(16).slice(2);
  const head = Buffer.from(
    `--${boundary}
` +
    `Content-Disposition: form-data; name="${fieldName}"; filename="${fileName}"
` +
    `Content-Type: ${contentType}

`,
    "utf8",
  );
  const tail = Buffer.from(`
--${boundary}--
`, "utf8");
  const body = Buffer.concat([head, Buffer.from(bytes), tail]);
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}


function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

class HttpSession {
  constructor() { this.cookies = new Map(); this.trace = []; }
  cookieScopes() {
    return [...this.cookies].flatMap(([domain, entries]) => [...entries.keys()].map(name => `${name}@${domain}`));
  }
  cookieHeader(hostname) {
    const pairs = [];
    const host = String(hostname || "").toLowerCase();
    for (const [domain, entries] of this.cookies) {
      const scope = String(domain || "").replace(/^\./, "").toLowerCase();
      if (!scope || scope === "*" || host === scope || host.endsWith(`.${scope}`)) {
        for (const [name, value] of entries) pairs.push(`${name}=${value}`);
      }
    }
    return pairs.join("; ");
  }
  storeCookies(hostname, headers) {
    const setCookies = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
    if (!setCookies.length) return;
    for (const value of setCookies) {
      const parts = value.split(";").map(part => part.trim());
      const pair = parts[0];
      const separator = pair.indexOf("=");
      if (separator <= 0) continue;
      const domainAttribute = parts.find(part => /^domain=/i.test(part));
      const domain = (domainAttribute ? domainAttribute.slice(domainAttribute.indexOf("=") + 1) : hostname).replace(/^\./, "").toLowerCase();
      const entries = this.cookies.get(domain) || new Map();
      entries.set(pair.slice(0, separator).trim(), pair.slice(separator + 1).trim());
      this.cookies.set(domain, entries);
    }
  }
  async loadCookies(filePath) {
    if (!filePath) return;
    try {
      const text = String(await fs.readFile(filePath, "utf8")).replace(/^\uFEFF/, "").trim();
      if (!text) return;
      if (text.startsWith("{") || text.startsWith("[")) {
        const payload = JSON.parse(text);
        if (Array.isArray(payload?.cookies)) {
          for (const [domain, entries] of payload.cookies) {
            if (Array.isArray(entries)) this.cookies.set(String(domain), new Map(entries.map(([name, value]) => [String(name), String(value)])));
          }
          return;
        }
        if (Array.isArray(payload)) {
          for (const cookie of payload) {
            if (!cookie || typeof cookie !== "object" || !cookie.name) continue;
            const domain = String(cookie.domain || "*").replace(/^\./, "").toLowerCase();
            const entries = this.cookies.get(domain) || new Map();
            entries.set(String(cookie.name), String(cookie.value || ""));
            this.cookies.set(domain, entries);
          }
          return;
        }
        throw new Error("missing cookies array");
      }
      const entries = new Map();
      for (const part of text.split(";")) {
        const pair = part.trim();
        const separator = pair.indexOf("=");
        if (separator <= 0) continue;
        entries.set(pair.slice(0, separator).trim(), pair.slice(separator + 1).trim());
      }
      if (!entries.size) throw new Error("empty cookie header");
      this.cookies.set("*", entries);
    } catch (error) {
      if (error?.code !== "ENOENT") throw new Error("本机商通Cookie文件格式无效");
    }
  }
  async saveCookies(filePath) {
    if (!filePath) return;
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const payload = { savedAt: new Date().toISOString(), cookies: [...this.cookies].map(([domain, entries]) => [domain, [...entries]]) };
    await fs.writeFile(filePath, JSON.stringify(payload), "utf8");
  }
  async request(url, options = {}) {
    let currentUrl = new URL(url);
    let method = String(options.method || "GET").toUpperCase();
    let body = options.body;
    const baseHeaders = new Headers(options.headers || {});
    for (let redirects = 0; redirects <= 12; redirects += 1) {
      const headers = new Headers(baseHeaders);
      const cookie = this.cookieHeader(currentUrl.hostname);
      if (cookie) headers.set("Cookie", cookie);
      let response;
      try {
        response = await fetch(currentUrl, { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(90000) });
      } catch (error) {
        const causes = [error.cause, ...(error.cause?.errors || [])].filter(Boolean);
        const codes = [...new Set(causes.map(cause => cause.code).filter(Boolean))];
        const reason = codes.join(", ") || error.name || "NETWORK_ERROR";
        const endpoint = `${currentUrl.origin}${currentUrl.pathname}`;
        throw new Error(`${options.label || "商通请求"}连接失败（${reason}）：${method} ${endpoint}`);
      }
      this.trace.push(`${response.status} ${currentUrl.origin}${currentUrl.pathname}`);
      this.storeCookies(currentUrl.hostname, response.headers);
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.get("location");
      if (!location) throw new Error(`Redirect ${response.status} did not include Location`);
      currentUrl = new URL(location, currentUrl);
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
        baseHeaders.delete("Content-Type");
      }
    }
    throw new Error("Too many authentication redirects");
  }
}

function looksLikeSsoLogin(text) {
  return /密码登录在这|id=["']username["']|name=["']username["']|security_check/i.test(text);
}

function isShangtongLoginPage(response, text) {
  const pathname = new URL(response.url).pathname.toLowerCase();
  return pathname.endsWith("/loginjwt.aspx") || looksLikeSsoLogin(text);
}

async function authenticate(session, username, password, ssoBaseUrl, shangtongBaseUrl, clientId, authMode) {
  const captchaResponse = await session.request(`${ssoBaseUrl}/captcha/graph`, { label: "SSO初始化" });
  if (!captchaResponse.ok) throw new Error(`SSO captcha initialization failed (HTTP ${captchaResponse.status})`);
  const captcha = await captchaResponse.json();
  if (!captcha.graphId) throw new Error("SSO captcha initialization did not return graphId");
  const loginResponse = await session.request(`${ssoBaseUrl}/security_check`, {
    label: "SSO登录",
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username, password, verificationCode: "1", graphId: String(captcha.graphId), state: "" }),
  });
  const loginText = await loginResponse.text();
  if (!loginResponse.ok || /authentication_error|id=["']username["']/.test(loginText)) throw new Error(`SSO login failed (HTTP ${loginResponse.status})`);

  if (authMode === "direct-entry") {
    const orderPageUrl = `${shangtongBaseUrl}/Admin/Main/Index.aspx`;
    const orderResponse = await session.request(orderPageUrl, { label: "商通会话检查" });
    const orderText = await orderResponse.text();
    if (!orderResponse.ok || isShangtongLoginPage(orderResponse, orderText)) throw new Error(`商通会话交换失败（HTTP ${orderResponse.status}）`);
    return orderPageUrl;
  }

  const callbackUrl = `${shangtongBaseUrl}//LoginJWT.aspx?action=ReBack`;
  const authorizeUrl = new URL(`${ssoBaseUrl}/oauth2/authorize`);
  authorizeUrl.search = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    state: "STATE",
    redirect_uri: callbackUrl,
  });
  const authorizationResponse = await session.request(authorizeUrl, { label: "商通SSO授权" });
  const authorizationUrl = new URL(authorizationResponse.url);
  const token = authorizationUrl.searchParams.get("t");
  if (!token || authorizationUrl.pathname.toLowerCase() !== "/loginjwt.aspx") throw new Error("SSO did not return the Shangtong client token");
  let payload;
  try {
    payload = JSON.parse(Buffer.from(token.split(".")[1].replaceAll("-", "+").replaceAll("_", "/"), "base64").toString("utf8"));
  } catch { throw new Error("Shangtong client token payload is invalid"); }
  const assignUrl = new URL(`${shangtongBaseUrl}/LoginJWT.aspx`);
  assignUrl.search = new URLSearchParams({ action: "Assign", data: JSON.stringify(payload) });
  const assignResponse = await session.request(assignUrl, { label: "商通会话建立" });
  const assignText = await assignResponse.text();
  let assignResult;
  try { assignResult = JSON.parse(assignText); } catch { throw new Error(`Shangtong session assignment returned invalid JSON (HTTP ${assignResponse.status})`); }
  if (!assignResponse.ok || Number(assignResult.StatusCode) !== 200) throw new Error(`Shangtong session assignment failed (HTTP ${assignResponse.status})`);

  const orderPageUrl = `${shangtongBaseUrl}/Admin/OrderManage/OrderList.aspx`;
  const orderResponse = await session.request(orderPageUrl, { label: "商通会话检查" });
  const orderText = await orderResponse.text();
  if (!orderResponse.ok || isShangtongLoginPage(orderResponse, orderText)) throw new Error(`Shangtong session exchange failed (HTTP ${orderResponse.status})`);
  return orderPageUrl;
}

async function existingShangtongSession(session, shangtongBaseUrl) {
  const orderPageUrl = `${shangtongBaseUrl}/Admin/OrderManage/OrderList.aspx`;
  const response = await session.request(orderPageUrl, { label: "商通会话检查" });
  const text = await response.text();
  return response.ok && !isShangtongLoginPage(response, text) ? orderPageUrl : null;
}

function playwrightCookies(session) {
  return [...session.cookies].flatMap(([domain, entries]) => {
    const scope = String(domain || "").replace(/^\./, "").toLowerCase();
    if (!scope || scope === "*") return [];
    return [...entries].map(([name, value]) => ({ name, value, domain: scope, path: "/" }));
  });
}

async function savePlaywrightCookies(session, context, cookiePath) {
  for (const cookie of await context.cookies()) {
    const domain = String(cookie.domain || "").replace(/^\./, "").toLowerCase();
    if (!domain) continue;
    const entries = session.cookies.get(domain) || new Map();
    entries.set(cookie.name, cookie.value);
    session.cookies.set(domain, entries);
  }
  await session.saveCookies(cookiePath);
}

async function importThroughBrowser(session, { shangtongBaseUrl, cookiePath, excelPath, storeId, template, spaceId, browserPath }) {
  const browser = await (await getChromium()).launch({ headless: true, executablePath: browserPath || undefined });
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    const cookies = playwrightCookies(session);
    if (cookies.length) await context.addCookies(cookies);
    const orderPageUrl = `${shangtongBaseUrl}/Admin/OrderManage/OrderList.aspx`;
    const page = await context.newPage();
    await page.goto(orderPageUrl, { waitUntil: "domcontentloaded", timeout: 90000 });
    if (!page.url().startsWith(orderPageUrl)) throw new Error("商通Cookie已失效，请重新登录");

    const upload = await context.request.post(`${shangtongBaseUrl}/Mvc/Controller/OrderManage/OrderProcessing.aspx?action=GetImportUrl`, {
      headers: { "X-Requested-With": "XMLHttpRequest", Referer: orderPageUrl },
      multipart: {
        excelFile: {
          name: path.basename(excelPath),
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          buffer: await fs.readFile(excelPath),
        },
      },
      maxRedirects: 0,
      timeout: 90000,
    });
    if (upload.status() >= 300 && upload.status() < 400) throw new Error(`上传商通订单文件跳转登录：${upload.headers()["location"] || "unknown"}`);
    const uploadBody = await upload.json();
    if (upload.status() !== 200 || Number(uploadBody.StatusCode) !== 200 || !uploadBody.Data) throw new Error(`上传商通订单文件失败：${uploadBody.Message || `HTTP ${upload.status()}`}`);

    const query = new URLSearchParams({ Action: "ImportPlatformTrade", filePath: uploadBody.Data, storeId, isPay: "1", template, spaceId });
    const imported = await context.request.get(`${shangtongBaseUrl}/Mvc/Controller/OrderManage/OrderProcessing.aspx?${query}`, {
      headers: { Referer: orderPageUrl }, maxRedirects: 0, timeout: 90000,
    });
    if (imported.status() >= 300 && imported.status() < 400) throw new Error(`提交商通订单导入跳转登录：${imported.headers()["location"] || "unknown"}`);
    const result = (await imported.text()).trim();
    if (imported.status() !== 200 || /失败|错误|异常|不存在|无效/.test(result)) throw new Error(`提交商通订单导入失败：${result.slice(0, 500) || `HTTP ${imported.status()}`}`);
    await savePlaywrightCookies(session, context, cookiePath);
    return { status: "submitted", statusCode: imported.status() };
  } finally {
    await context.close();
    await browser.close();
  }
}

async function shangtongStep(session, url, options, label) {
  const { expectedText, expectedAuditCount, ...requestOptions } = options;
  const response = await session.request(url, { ...requestOptions, label });
  const text = await response.text();
  if (!response.ok || isShangtongLoginPage(response, text)) throw new Error(`${label} failed (HTTP ${response.status})`);
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  const statusCode = data && typeof data === "object" ? data.StatusCode ?? data.statusCode : undefined;
  if (statusCode !== undefined && Number(statusCode) !== 200) throw new Error(`${label} failed: ${data.Message || data.message || statusCode}`);
  const businessStatus = data && typeof data === "object" ? String(data.status || "").toLowerCase() : "";
  if (["error", "failed", "fail", "refuse"].includes(businessStatus)) {
    throw new Error(`${label} failed: ${data.message || data.Message || businessStatus}`);
  }
  if (expectedText !== undefined && (typeof data !== "string" || data.trim() !== expectedText)) {
    throw new Error(`${label} failed: ${typeof data === "string" ? data.trim() : JSON.stringify(data)}`);
  }
  if (expectedAuditCount !== undefined) {
    const message = data && typeof data === "object" ? String(data.Message || data.message || "") : "";
    const summary = message.match(/审核成功：(\d+)条订单，失败：(\d+)条订单/);
    const successCount = Number(summary?.[1]);
    const failedCount = Number(summary?.[2]);
    if (!summary || successCount !== expectedAuditCount || failedCount !== 0) {
      throw new Error(`${label} failed: ${message || "未返回有效的审核结果"}`);
    }
  }
  if (data === false) throw new Error(`${label} returned false`);
  return { step: label, httpStatus: response.status, statusCode: statusCode ?? null };
}

async function shangtongStepAllow(session, url, options, label, allowed) {
  try {
    return await shangtongStep(session, url, options, label);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (allowed.some(item => message.includes(item))) {
      return { step: label, skipped: true, message };
    }
    throw error;
  }
}


function asList(value) {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.Data)) return value.Data;
  if (value && Array.isArray(value.data)) return value.data;
  if (value && Array.isArray(value.rows)) return value.rows;
  return [];
}

function parseJsonish(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed || trimmed === "[]") return [];
  try { return JSON.parse(trimmed); } catch {}
  throw new Error("商通接口返回了无法解析的数据");
}

function flagOn(value) {
  const text = String(value ?? "").trim().toLowerCase();
  return text === "1" || text === "true" || text === "yes" || text.includes("是");
}

async function readShangtongText(session, url, options, label) {
  const response = await session.request(url, { ...options, label });
  const text = await response.text();
  if (!response.ok || isShangtongLoginPage(response, text)) { const snippet = text.replace(/\s+/g, " ").trim().slice(0, 180); throw new Error(`${label}失败（HTTP ${response.status}）：${snippet || "empty body"}`); }
  return text;
}

function parseLogisticsRows(text) {
  return String(text || "").split("{").slice(1).flatMap(block => {
    const dCompanyID = Number(block.match(/dCompanyID:'(\d+)'/)?.[1]);
    const companyName = block.match(/companyName:'((?:\\'|[^'])*)'/)?.[1];
    const enableFlag = block.match(/enableFlag:'([^']*)'/)?.[1];
    const selectShow = block.match(/SelectShow:'((?:\\'|[^'])*)'/)?.[1];
    if (!dCompanyID || !companyName) return [];
    return [{
      dCompanyID,
      companyName: companyName.replace(/\\'/g, "'"),
      enableFlag,
      SelectShow: selectShow ? selectShow.replace(/\\'/g, "'") : undefined,
    }];
  });
}

function parseSelectOptions(html, idHint) {
  const select = html.match(new RegExp(`<select[^>]*id="[^"]*${idHint}[^"]*"[^>]*>([\\s\\S]*?)</select>`, "i"));
  if (!select) return [];
  return [...select[1].matchAll(/<option[^>]*value="([^"]*)"[^>]*>([\s\S]*?)<\/option>/gi)].flatMap(match => {
    const value = String(match[1] || "").trim();
    const label = String(match[2] || "").replace(/<[^>]+>/g, "").trim();
    if (!value || !label || value === "0" || value === "请选择" || label.includes("请选择") || label.includes("选择仓库") || label.includes("选择店铺")) return [];
    return [{ value, label }];
  });
}

async function readShangtongJson(session, url, options, label) {
  const text = await readShangtongText(session, url, options, label);
  return parseJsonish(text);
}

async function listShangtongOptions(session, shangtongBaseUrl) {
  const orderPageUrl = `${shangtongBaseUrl}/Admin/OrderManage/OrderList.aspx`;
  const headers = { "X-Requested-With": "XMLHttpRequest", Referer: orderPageUrl };
  const settled = await Promise.allSettled([
    readShangtongJson(session, `${shangtongBaseUrl}/Admin/OrderManage/OrderService.ashx?Action=GetNewStoreList`, { headers }, "获取店铺列表"),
    readShangtongJson(session, `${shangtongBaseUrl}/Admin/StockManage/FreightSpaceService.ashx?Action=GetSpaces`, { headers }, "获取仓库列表"),
    readShangtongText(session, `${shangtongBaseUrl}/Admin/BaseconfigurationManage/LogisticsCompanyService.ashx?Action=GetLogisticsCompanyList`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ page: "1", rp: "2000", sortname: "dCompanyID", sortorder: "asc" }),
    }, "获取物流方式"),
  ]);
  let stores = settled[0].status === "fulfilled" ? asList(settled[0].value).flatMap(item => {
    const disAInfoID = Number(item.disAInfoID ?? item.DisAInfoID);
    const storeName = String(item.storeName ?? item.StoreName ?? "").trim();
    if (!disAInfoID || !storeName || storeName === "所有店铺") return [];
    return [{
      disAInfoID,
      storeName,
      isFreeze: item.isFreeze ?? item.IsFreeze ?? 0,
      IsForbidImport: item.IsForbidImport ?? item.isForbidImport ?? 0,
      DeliveryLocation: String(item.DeliveryLocation ?? item.deliveryLocation ?? "").trim(),
    }];
  }) : [];
  let warehouses = settled[1].status === "fulfilled" ? asList(settled[1].value).flatMap(item => {
    const spaceID = Number(item.spaceID ?? item.SpaceID);
    const spaceName = String(item.spaceName ?? item.SpaceName ?? "").trim();
    if (!spaceID || !spaceName) return [];
    return [{
      spaceID,
      spaceName,
      spaceCode: String(item.spaceCode ?? item.SpaceCode ?? "").trim(),
      enableFlag: item.enableFlag ?? item.EnableFlag ?? 0,
      regionName: String(item.regionName ?? item.RegionName ?? "").trim(),
      defaultFlag: Number(item.defaultFlag ?? item.DefaultFlag ?? 0),
      SpaceType: String(item.SpaceType ?? item.spaceType ?? "").trim(),
    }];
  }) : [];
  let logistics = settled[2].status === "fulfilled" ? parseLogisticsRows(settled[2].value).filter(item => flagOn(item.enableFlag)) : [];
  if (!stores.length || !warehouses.length || !logistics.length) {
    const orderHtml = await readShangtongText(session, orderPageUrl, { label: "商通订单页" }, "读取商通订单页");
    if (!stores.length) {
      stores = parseSelectOptions(orderHtml, "ddlStore").map(item => ({
        disAInfoID: Number(item.value),
        storeName: item.label,
        isFreeze: 0,
        IsForbidImport: 0,
        DeliveryLocation: "",
      })).filter(item => item.disAInfoID);
    }
    if (!warehouses.length) {
      warehouses = parseSelectOptions(orderHtml, "ddlFreightSpace").map(item => ({
        spaceID: Number(item.value),
        spaceName: item.label,
        spaceCode: item.value,
        enableFlag: 0,
        regionName: "",
        defaultFlag: 0,
        SpaceType: "",
      })).filter(item => item.spaceID);
    }
    if (!logistics.length) {
      logistics = parseSelectOptions(orderHtml, "ddlCompany").map((item, index) => ({
        dCompanyID: /^\d+$/.test(item.value) ? Number(item.value) : index + 1,
        companyName: item.label,
        enableFlag: 1,
      }));
    }
  }
  if (!stores.length && !warehouses.length) {
    const reasons = settled.map(item => item.status === "rejected" ? item.reason?.message : "").filter(Boolean);
    throw new Error(reasons[0] || "商通店铺仓库接口未返回数据");
  }
  return { stores, warehouses, logistics };
}

(async () => {
  const shangtongBaseUrl = arg("base-url");
  const ssoBaseUrl = arg("sso-base-url");
  const clientId = arg("client-id");
  if (!shangtongBaseUrl || !ssoBaseUrl || !clientId) {
    throw new Error("Missing environment endpoints: --base-url, --sso-base-url, and --client-id are required.");
  }
  const authMode = arg("auth-mode", "legacy");
  const excelPath = arg("excel-path");
  const cookiePath = arg("cookie-path");
  const storeId = arg("store-id");
  const template = arg("template", "1");
  const spaceId = arg("space-id", "0");
  const authOnly = arg("auth-only", "false") === "true";
  const operation = arg("operation", "import");
  const tid = arg("tid", "");
  const logisticsName = arg("logistics-name", "平台小包直邮中转");
  const deliveryLocation = arg("delivery-location", "Quanzhou");
  const confirmGlobal = arg("confirm-run-global-job", "false") === "true";
  const username = process.env.SHANGTONG_USERNAME;
  const password = process.env.SHANGTONG_PASSWORD;
  if (!authOnly && operation === "import" && (!excelPath || !storeId)) throw new Error("Missing import arguments");
  if ((operation === "prematch" || operation === "push") && !tid) throw new Error(`${operation} requires tid`);
  if (operation === "push" && !confirmGlobal) throw new Error("Push requires global job confirmation");
  const session = new HttpSession();
  await session.loadCookies(cookiePath);
  if (!["legacy", "direct-entry"].includes(authMode)) throw new Error(`Unsupported auth mode: ${authMode}`);
  const hostname = new URL(shangtongBaseUrl).hostname;
  const wildcard = session.cookies.get("*") || session.cookies.get("");
  if (wildcard) {
    const entries = session.cookies.get(hostname) || new Map();
    for (const [name, value] of wildcard) entries.set(name, value);
    session.cookies.set(hostname, entries);
    session.cookies.delete("*");
    session.cookies.delete("");
  }
  if (!await existingShangtongSession(session, shangtongBaseUrl)) {
    if (!username || !password) throw new Error("商通Cookie已失效，且未提供可用登录凭据");
    await authenticate(session, username, password, ssoBaseUrl, shangtongBaseUrl, clientId, authMode);
    await session.saveCookies(cookiePath);
  }
  if (authOnly) {
    process.stdout.write(JSON.stringify({ status: "authenticated" }));
    return;
  }
  if (operation === "options") {
    process.stdout.write(JSON.stringify(await listShangtongOptions(session, shangtongBaseUrl)));
    return;
  }
  let orderPageUrl = `${shangtongBaseUrl}/Admin/OrderManage/OrderList.aspx`;
  if (operation === "prematch" || operation === "push") {
    const headers = { "X-Requested-With": "XMLHttpRequest", Referer: orderPageUrl };
    const results = [];
    if (operation === "prematch") {
      results.push(await shangtongStepAllow(session, `${shangtongBaseUrl}/Admin/OrderManage/OrderService.ashx?${new URLSearchParams({ Action: "BatchSetLogistics", id: tid, LogisticName: logisticsName })}`, { headers }, "BatchSetLogistics", ["数据异常~检查订单，物流数据是否有错"]));
      results.push(await shangtongStep(session, `${shangtongBaseUrl}/Admin/OrderManage/OrderService.ashx?${new URLSearchParams({ Action: "SetTradeSpace", spaceID: spaceId, id: tid })}`, { headers, expectedText: "success" }, "SetTradeSpace"));
      results.push(await shangtongStep(session, `${shangtongBaseUrl}/Mvc/Controller/OrderManage/OrderList.aspx?action=BatchPreMatchStock`, { method: "POST", headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ tids: tid, type: "needAuto" }) }, "BatchPreMatchStock"));
      results.push(await shangtongStep(session, `${shangtongBaseUrl}/Mvc/Controller/OrderManage/OrderListController.aspx?Action=CheckIsPreMatchBaseSku`, { method: "POST", headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ tids: tid }) }, "CheckIsPreMatchBaseSku"));
      process.stdout.write(JSON.stringify({ status: "ok", tid, results }));
      return;
    }
    const auditOptions = () => ({
      method: "POST",
      headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ tids: tid, tradeCheckType: "TradeChek", isMultipleShip: "0", onlyShipCommonSkuTids: "" }),
      expectedAuditCount: 1,
    });
    try {
      results.push(await shangtongStep(session, `${shangtongBaseUrl}/Mvc/Controller/OrderManage/OrderList.aspx?Action=SelectCheckPlatformTrade`, auditOptions(), "SelectCheckPlatformTrade"));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("客户品牌")) throw error;
      results.push(await shangtongStep(session, `${shangtongBaseUrl}/Mvc/Controller/OrderManage/OrderListController.aspx?Action=SetNoCustomerBrand`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ tids: tid }),
      }, "SetNoCustomerBrand"));
      results.push(await shangtongStep(session, `${shangtongBaseUrl}/Mvc/Controller/OrderManage/OrderList.aspx?Action=SelectCheckPlatformTrade`, auditOptions(), "SelectCheckPlatformTrade"));
    }
    results.push(await shangtongStep(session, `${shangtongBaseUrl}/Mvc/Controller/Schedule/JobTest.aspx?Action=Execute`, { method: "POST", headers: { ...headers, Referer: `${shangtongBaseUrl}/Mvc/Controller/Schedule/JobTest.aspx`, "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ actionId: "AutoAddPartialPickAction", context: `DeliveryLocation=${deliveryLocation}` }) }, "AutoAddPartialPickAction"));
    process.stdout.write(JSON.stringify({ status: "ok", tid, results }));
    return;
  }
  const bytes = await fs.readFile(excelPath);
  const multipart = buildMultipartFile(
    "excelFile",
    path.basename(excelPath),
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    bytes,
  );
  const upload = await session.request(`${shangtongBaseUrl}/Mvc/Controller/OrderManage/OrderProcessing.aspx?action=GetImportUrl`, {
    label: "上传商通订单文件",
    method: "POST",
    headers: {
      "X-Requested-With": "XMLHttpRequest",
      Referer: orderPageUrl,
      "Content-Type": multipart.contentType,
    },
    body: multipart.body,
  });
  const uploadText = await upload.text();
  let uploadBody;
  try { uploadBody = JSON.parse(uploadText); } catch {
    const finalUrl = new URL(upload.url);
    throw new Error(`Upload returned invalid JSON (HTTP ${upload.status}, ${finalUrl.origin}${finalUrl.pathname}, ${upload.headers.get("content-type") || "unknown content type"}); cookies: ${session.cookieScopes().join(", ")}; redirects: ${session.trace.join(" -> ")}`);
  }
  if (!upload.ok || Number(uploadBody.StatusCode) !== 200 || !uploadBody.Data) throw new Error(`Upload failed: ${uploadBody.Message || `HTTP ${upload.status}`}`);
  const query = new URLSearchParams({ Action: "ImportPlatformTrade", filePath: uploadBody.Data, storeId, isPay: "1", template, spaceId });
  const imported = await session.request(`${shangtongBaseUrl}/Mvc/Controller/OrderManage/OrderProcessing.aspx?${query}`, { label: "提交商通订单导入", headers: { Referer: orderPageUrl } });
  const result = await imported.text();
  if (!imported.ok || isShangtongLoginPage(imported, result)) throw new Error(`Import failed (HTTP ${imported.status})`);
  const importResult = result.trim();
  if (/失败|错误|异常|不存在|无效/.test(importResult)) {
    throw new Error(`Import rejected: ${importResult.slice(0, 500)}`);
  }
  process.stdout.write(JSON.stringify({ status: "submitted", statusCode: imported.status }));
})().catch(error => {
  process.stderr.write(`${JSON.stringify({ toolError: error instanceof Error ? error.message : String(error) })}\n`);
  process.exit(1);
});
