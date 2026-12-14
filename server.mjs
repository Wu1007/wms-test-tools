import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { environments, getEnvironment, publicEnvironment } from "./environments.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, "public");
const dataDir = path.join(root, "data");
const historyFile = path.join(dataDir, "history.json");
const skuLibraryFile = path.join(dataDir, "sku-library.json");
const optionsCacheFile = path.join(dataDir, "shangtong-options-cache.json");
const execFileAsync = promisify(execFile);
const isWin = process.platform === "win32";
const winRuntime = "C:/Users/Administrator/.cache/codex-runtimes/codex-primary-runtime/dependencies";
const powershellPath = process.env.SHANGTONG_PWSH || (isWin ? path.join(winRuntime, "native", "powershell", "pwsh.exe") : "pwsh");
const shangtongDbScript = path.join(root, "scripts", "shangtong-db.ps1");
const shangtongQueryWrapper = path.join(root, "scripts", "query-shangtong.ps1");
const shangtongQueryScript = path.join(root, "scripts", "query-shangtong-db.py");
const importRunner = path.join(root, "scripts", "import-shangtong-order.ps1");
const importRunnerJs = path.join(root, "scripts", "import-shangtong-order.js");
const credentialSaver = path.join(root, "scripts", "save-shangtong-credential.ps1");
const workbookBuilder = path.join(root, "scripts", "build-import-workbook.py");
const packingRunner = path.join(root, "scripts", "complete-wms-packing.mjs");
const nodePath = process.env.SHANGTONG_NODE || process.execPath;
const queryDbPython = process.env.SHANGTONG_PYTHON || (isWin ? path.join(winRuntime, "python", "python.exe") : "python3");
const queryDbScript = path.join(root, "scripts", "query-erp-db.py");
const pythonVendorPath = path.join(root, "scripts", "vendor");
const pythonEnv = {
  ...(isWin || process.env.SHANGTONG_FORCE_VENDOR_PYMYSQL === "1"
    ? { PYTHONPATH: [pythonVendorPath, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) }
    : (process.env.PYTHONPATH ? { PYTHONPATH: process.env.PYTHONPATH } : {})),
};
const port = Number(process.env.SHANGTONG_TOOL_PORT || 4176);
const listenHost = process.env.SHANGTONG_TOOL_HOST || "127.0.0.1";
const jobs = new Map();
const optionsCatalogCache = new Map();
const wmsAuthCache = new Map();
let historyWriteQueue = Promise.resolve();
const wmsAuthBrokerUrl = "http://172.16.8.95:5050/api-default-headers";
const shangtongAuthCache = new Map();
const flaskRoot = process.env.SHANGTONG_FLASK_ROOT || "";
const flaskPython = process.env.SHANGTONG_FLASK_PYTHON || (isWin ? queryDbPython : "python3");
const shangtongLoginScript = path.join(root, "scripts", "shangtong-auto-login.py");

const sharedPaths = {
  importScript: importRunner,
  pushScript: importRunner,
};

function environmentDependencies(environment) {
  return [
    ...(environment.shangtongAuthMode === "direct-entry"
      ? []
      : [{ key: "credential", label: "商通登录凭据", filePath: environment.credentialPath }]),
    ...(environment.shangtongAuthMode === "legacy"
      ? [{ key: "cookie", label: "商通Cookie", filePath: environment.cookiePath }]
      : []),
    { key: "importScript", label: "导入脚本", filePath: sharedPaths.importScript },
    { key: "pushScript", label: "推送脚本", filePath: sharedPaths.pushScript },
  ];
}

function requestJson(url, { method = "GET", body, timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const payload = body == null ? null : JSON.stringify(body);
    const req = http.request({
      hostname: target.hostname,
      port: target.port || 80,
      path: `${target.pathname}${target.search}`,
      method,
      headers: {
        "Content-Type": "application/json",
        ...(payload ? { "Content-Length": Buffer.byteLength(payload) } : {}),
      },
    }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = text; }
        resolve({ status: res.statusCode, data });
      });
    });
    req.on("error", reject);
    req.setTimeout(timeout, () => req.destroy(new Error(`请求超时（${timeout}ms）`)));
    if (payload) req.write(payload);
    req.end();
  });
}

function environmentIdFrom(searchParams) {
  const candidate = String(searchParams.get("environment") || "test");
  return Object.hasOwn(environments, candidate) ? candidate : "test";
}

function resolveEnvironment(id) {
  const base = getEnvironment(id);
  const environment = { ...base };
  if (process.env.SHANGTONG_DB_CONFIG) environment.shangtongDbConfigPath = process.env.SHANGTONG_DB_CONFIG;
  if (process.env.WMS_DB_CONFIG || process.env.TEST_ERP_DB_CONFIG) {
    environment.wmsDbConfigPath = process.env.WMS_DB_CONFIG || process.env.TEST_ERP_DB_CONFIG;
  }
  if (process.env.SHANGTONG_COOKIE_PATH) environment.cookiePath = process.env.SHANGTONG_COOKIE_PATH;
  if (process.env.SHANGTONG_CREDENTIAL_PATH) environment.credentialPath = process.env.SHANGTONG_CREDENTIAL_PATH;
  const defaultCookie = path.join(dataDir, "secrets", `${environment.id}.cookie.txt`);
  const defaultCredential = path.join(dataDir, "secrets", `${environment.id}-shangtong-login.credential.xml`);
  const defaultShangtongDb = path.join(dataDir, "secrets", "test-sqlserver.json");
  const defaultWmsDb = path.join(dataDir, "secrets", "test-erp-db.json");
  if (!process.env.SHANGTONG_COOKIE_PATH) environment.cookiePath = defaultCookie;
  if (!process.env.SHANGTONG_CREDENTIAL_PATH) environment.credentialPath = defaultCredential;
  if (!process.env.SHANGTONG_DB_CONFIG && !isWin) environment.shangtongDbConfigPath = defaultShangtongDb;
  if (!(process.env.WMS_DB_CONFIG || process.env.TEST_ERP_DB_CONFIG) && !isWin) environment.wmsDbConfigPath = defaultWmsDb;
  return environment;
}

function scopedLibraryKey(environmentId, spaceId) {
  return `${environmentId}:${spaceId}`;
}

function environmentLibraryItems(library, environmentId, spaceId) {
  const scoped = library[scopedLibraryKey(environmentId, spaceId)];
  // Saved test SKU data predates environment scoping; retain it as the test default.
  const legacy = environmentId === "test" ? library[spaceId] : undefined;
  return Array.isArray(scoped) ? scoped : (Array.isArray(legacy) ? legacy : []);
}

const stepMeta = {
  import: { label: "导入商通订单", duration: 900 },
  prematch: { label: "预配库存", duration: 800 },
  push: { label: "审核并推送 WMS", duration: 1100 },
  wave: { label: "生成波次", duration: 650 },
  picking: { label: "确认拣货", duration: 850 },
  scan: { label: "扫描 SKU", duration: 950 },
  packing: { label: "确认装箱", duration: 750 },
  verify: { label: "结果校验", duration: 700 },
};

function json(response, status, payload) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(payload));
}

function jwtExpiry(token) {
  try {
    const payload = token.split(".")[1].replaceAll("-", "+").replaceAll("_", "/");
    const decoded = JSON.parse(Buffer.from(payload, "base64").toString("utf8"));
    return Number(decoded.exp) * 1000;
  } catch { return 0; }
}

function redact(value) {
  return String(value ?? "")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/(authorization\s*[:=]\s*)[^\s,;]+/gi, "$1[REDACTED]")
    .replace(/((?:SESSION|ASP\.NET_SessionId|EGShop_UserJwt)\s*[=:]\s*)[^\s,;]+/gi, "$1[REDACTED]");
}

function wmsAuthCacheKey(environment, location) {
  return `${environment.id}:${location}`;
}

function cachedWmsAuth(environment, location) {
  const cached = wmsAuthCache.get(wmsAuthCacheKey(environment, location));
  return cached && cached.expiresAt > Date.now() + 60000 ? cached : null;
}

async function ensureWmsAuth(environment, location) {
  const normalizedLocation = location === "Guangzhou" ? "GUANGZHOU" : "QUANZHOU";
  const cached = cachedWmsAuth(environment, normalizedLocation);
  if (cached) return cached;
  const response = await requestJson(wmsAuthBrokerUrl, {
    method: "POST",
    body: { env: environment.wmsAuthEnvironment, location: normalizedLocation },
  });
  if (response.status < 200 || response.status >= 300) throw new Error(`WMS自动登录失败（HTTP ${response.status}）`);
  const payload = response.data;
  const headers = payload?.success?.headers || {};
  const authorization = headers.authorization || headers.Authorization || "";
  const token = String(authorization).replace(/^Bearer\s+/i, "");
  const expiresAt = jwtExpiry(token);
  if (!token || !expiresAt || expiresAt <= Date.now() + 60000) throw new Error("WMS自动登录未返回有效Token");
  const auth = { authorization: `Bearer ${token}`, location: normalizedLocation, expiresAt };
  wmsAuthCache.set(wmsAuthCacheKey(environment, normalizedLocation), auth);
  return auth;
}

function shangtongAuthCacheKey(environment, location) {
  return `${environment.id}:${location === "Guangzhou" ? "GUANGZHOU" : "QUANZHOU"}`;
}

function runtimeCookiePath(environment) {
  return process.env.SHANGTONG_COOKIE_PATH || path.join(dataDir, "secrets", `${environment.id}.cookie.txt`);
}

async function ensureShangtongAuth(environment, location) {
  const key = shangtongAuthCacheKey(environment, location);
  const cached = shangtongAuthCache.get(key);
  if (cached && cached.expiresAt > Date.now() + 60000) return cached;
  if (!flaskRoot) return null;
  const loc = location === "Guangzhou" ? "GUANGZHOU" : "QUANZHOU";
  const stdout = await runFile(flaskPython, [shangtongLoginScript, "--env", environment.wmsAuthEnvironment || environment.id, "--location", loc], {
    timeout: 30000,
    env: { SHANGTONG_FLASK_ROOT: flaskRoot, PYTHONPATH: flaskRoot },
  });
  const parts = String(stdout || "").trim().split(/\r?\n/).filter(Boolean);
  const line = parts.length ? parts[parts.length - 1] : "{}";
  let payload = {};
  try { payload = JSON.parse(line); } catch { payload = {}; }
  const cookie = String(payload.cookie || "").trim();
  if (!cookie) throw new Error("shangtong auto login returned empty cookie");
  const cookieFile = runtimeCookiePath(environment);
  await fs.mkdir(path.dirname(cookieFile), { recursive: true });
  await fs.writeFile(cookieFile, cookie, "utf8");
  environment.cookiePath = cookieFile;
  const auth = { cookie, cookiePath: cookieFile, expiresAt: Date.now() + 6 * 60 * 60 * 1000 };
  shangtongAuthCache.set(key, auth);
  return auth;
}


function wmsAuthStatus(environment, location) {
  const normalizedLocation = location === "Guangzhou" ? "GUANGZHOU" : "QUANZHOU";
  const cached = cachedWmsAuth(environment, normalizedLocation);
  return { ready: Boolean(cached), location: normalizedLocation, expiresAt: cached ? new Date(cached.expiresAt).toISOString() : null };
}

async function exists(filePath) {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

async function checkedEnvironmentDependencies(environment) {
  return Promise.all(environmentDependencies(environment).map(async dependency => ({
    ...dependency,
    ready: await exists(dependency.filePath),
  })));
}

function missingDependencyMessage(environment, checks, ignoredKeys = []) {
  const ignored = new Set(ignoredKeys);
  const missing = checks.filter(item => !item.ready && !ignored.has(item.key));
  return missing.length
    ? `${environment.label}缺少本机配置：${missing.map(item => `${item.label}（${item.filePath}）`).join("、")}`
    : "";
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function append(job, level, message) {
  const safeMessage = String(message || "未知错误")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/(authorization\s*[:=]\s*)[^\s,;]+/gi, "$1[REDACTED]");
  job.logs.push({ at: new Date().toISOString(), level, message: safeMessage });
  job.updatedAt = Date.now();
}

async function readHistory() {
  try {
    const content = await fs.readFile(historyFile, "utf8");
    const records = JSON.parse(content);
    return Array.isArray(records) ? records : [];
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function writeHistory(records) {
  await fs.mkdir(dataDir, { recursive: true });
  const tempFile = `${historyFile}.tmp`;
  await fs.writeFile(tempFile, JSON.stringify(records, null, 2), "utf8");
  await fs.rename(tempFile, historyFile);
}

async function readSkuLibrary() {
  try {
    const content = await fs.readFile(skuLibraryFile, "utf8");
    const library = JSON.parse(content);
    return library && typeof library === "object" ? library : {};
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

async function writeSkuLibrary(library) {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(skuLibraryFile, JSON.stringify(library, null, 2), "utf8");
}

async function queryShangtong(environment, sql, params = []) {
  try {
    let stdout = "";
    if (isWin && process.env.SHANGTONG_FORCE_PY_QUERY !== "1") {
      ({ stdout } = await execFileAsync(powershellPath, ["-NoProfile", "-File", shangtongQueryWrapper, "-ScriptPath", shangtongDbScript, "-ConfigPath", environment.shangtongDbConfigPath, "-Sql", sql, "-ParamsJson", JSON.stringify(params)], {
        windowsHide: true,
        timeout: 45000,
        maxBuffer: 4 * 1024 * 1024,
      }));
    } else {
      stdout = await runFile(queryDbPython, [shangtongQueryScript, "--sql", sql, "--params", JSON.stringify(params), "--config", environment.shangtongDbConfigPath], {
        timeout: 45000,
        env: {
          ...pythonEnv,
          SHANGTONG_DB_CONFIG: environment.shangtongDbConfigPath,
        },
      });
    }
    const lines = String(stdout || "").trim().split(/\r?\n/).filter(Boolean);
    const payload = JSON.parse(lines.length ? lines[lines.length - 1] : "{}");
    return Array.isArray(payload.rows) ? payload.rows : [];
  } catch (error) {
    const message = String(error?.stderr || error?.message || "");
    if (/TCP Provider|access.*socket|network-related|server was not found|server was not accessible|timed out|connection refused/i.test(message)) {
      throw new Error(`${environment.label}商通数据库端口不可达，无法读取店铺、仓库和物流方式`);
    }
    const detail = message.replace(/\s+/g, " ").trim().slice(0, 300);
    throw new Error(detail ? `商通数据库查询失败：${detail}` : "商通数据库查询失败，请检查数据库配置");
  }
}

function findLast(list, predicate) {
  const items = Array.isArray(list) ? list : [];
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (predicate(items[index], index, items)) return items[index];
  }
  return undefined;
}

function idList(value) {
  return String(value || "").split(",").map(item => item.trim()).filter(item => /^\d+$/.test(item)).slice(0, 30);
}

function parseJsonPayload(text) {
  const raw = String(text || "").trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("商通选项接口未返回有效数据");
  return JSON.parse(raw.slice(start, end + 1));
}

function flagOn(value) {
  const text = String(value ?? "").trim().toLowerCase();
  return text === "1" || text === "true" || text === "yes" || text.includes("是");
}

function optionName(item, type) {
  if (type === "store") return String(item.storeName || "");
  if (type === "warehouse") return `${item.spaceName || ""} ${item.spaceCode || ""}`;
  return String(item.companyName || "");
}

function optionId(item, type) {
  if (type === "store") return String(item.disAInfoID);
  if (type === "warehouse") return String(item.spaceID);
  return String(item.dCompanyID);
}

function storeAllowed(item, location) {
  if (flagOn(item.isFreeze) || flagOn(item.IsForbidImport)) return false;
  const delivery = String(item.DeliveryLocation || "").trim();
  return !delivery || delivery.toLowerCase() === location.toLowerCase();
}

function warehouseAllowed(item, location) {
  if (flagOn(item.enableFlag)) return false;
  const spaceType = String(item.SpaceType || "").trim();
  if (spaceType) return spaceType.toLowerCase() === location.toLowerCase();
  const region = String(item.regionName || "");
  return region.includes(location === "Guangzhou" ? "广州" : "泉州");
}

function logisticsAllowed(item, location) {
  if (item.enableFlag !== undefined && !flagOn(item.enableFlag)) return false;
  if (item.SelectShow !== undefined && !flagOn(item.SelectShow)) return false;
  const delivery = String(item.DeliveryLocation || "").trim();
  return !delivery || delivery.toLowerCase() === location.toLowerCase();
}

function filterOptionItems(items, { ids, search, type, allowed }) {
  const idSet = new Set(ids);
  const query = search.length >= 1 ? search.toLowerCase() : "";
  const matched = items.filter(item => allowed(item) && (idSet.has(optionId(item, type)) || (query && optionName(item, type).toLowerCase().includes(query))));
  const retained = matched.filter(item => idSet.has(optionId(item, type)));
  const searched = query ? matched.filter(item => !idSet.has(optionId(item, type))) : [];
  return [...retained, ...searched].slice(0, 30);
}

async function readOptionsCacheFile() {
  try {
    const payload = JSON.parse(await fs.readFile(optionsCacheFile, "utf8"));
    return payload && typeof payload === "object" ? payload : {};
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}

async function writeOptionsCacheFile(payload) {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(optionsCacheFile, JSON.stringify(payload), "utf8");
}

async function fetchShangtongOptionCatalog(environment) {
  const cached = optionsCatalogCache.get(environment.id);
  if (cached && cached.expiresAt > Date.now()) return cached.catalog;
  const stdout = await runShangtongCli(environment, [
    "-ExcelPath", path.join(dataDir, "runs", `options-${environment.id}.xlsx`),
    "-StoreId", "1",
    "-CookiePath", environment.cookiePath,
    "-CredentialPath", environment.credentialPath,
    "-BaseUrl", environment.shangtongBaseUrl,
    "-SsoBaseUrl", environment.ssoBaseUrl,
    "-ClientId", environment.shangtongClientId,
    "-AuthMode", environment.shangtongAuthMode,
    "-Operation", "options",
  ], { timeout: 120000 });
  const catalog = parseJsonPayload(stdout);
  const stores = Array.isArray(catalog.stores) ? catalog.stores : [];
  const warehouses = Array.isArray(catalog.warehouses) ? catalog.warehouses : [];
  const logistics = Array.isArray(catalog.logistics) ? catalog.logistics : [];
  const next = { stores, warehouses, logistics, refreshedAt: new Date().toISOString() };
  optionsCatalogCache.set(environment.id, { expiresAt: Date.now() + 10 * 60 * 1000, catalog: next });
  const disk = await readOptionsCacheFile();
  disk[environment.id] = next;
  await writeOptionsCacheFile(disk);
  return next;
}

async function loadShangtongOptions(environment, searchParams) {
  const location = searchParams.get("location") === "Guangzhou" ? "Guangzhou" : "Quanzhou";
  const storeSearch = String(searchParams.get("storeSearch") || "").trim().slice(0, 50);
  const warehouseSearch = String(searchParams.get("warehouseSearch") || "").trim().slice(0, 50);
  const logisticsSearch = String(searchParams.get("logisticsSearch") || "").trim().slice(0, 50);
  const storeIds = idList(searchParams.get("storeIds"));
  const warehouseIds = idList(searchParams.get("warehouseIds"));
  const logisticsIds = idList(searchParams.get("logisticsIds"));
  let catalog;
  let source = "live";
  try {
    catalog = await fetchShangtongOptionCatalog(environment);
  } catch (error) {
    console.error("shangtong-options live fetch failed:", error);
    const disk = await readOptionsCacheFile();
    catalog = disk[environment.id] || (Array.isArray(disk.stores) ? disk : null);
    if (!catalog) throw error;
    source = "cache";
  }
  return {
    source,
    location,
    refreshedAt: catalog.refreshedAt || new Date().toISOString(),
    stores: filterOptionItems(catalog.stores || [], { ids: storeIds, search: storeSearch, type: "store", allowed: item => storeAllowed(item, location) }),
    warehouses: filterOptionItems(catalog.warehouses || [], { ids: warehouseIds, search: warehouseSearch, type: "warehouse", allowed: item => warehouseAllowed(item, location) }),
    logistics: filterOptionItems(catalog.logistics || [], { ids: logisticsIds, search: logisticsSearch, type: "logistics", allowed: item => logisticsAllowed(item, location) }),
  };
}

function mutateHistory(mutator) {
  historyWriteQueue = historyWriteQueue.then(async () => {
    const records = await readHistory();
    const next = await mutator(records);
    await writeHistory(next);
    return next;
  });
  return historyWriteQueue;
}

async function saveHistory(job) {
  const record = {
    id: job.id,
    createdAt: new Date(job.createdAt).toISOString(),
    completedAt: new Date().toISOString(),
    status: job.status,
    input: {
      orderCount: job.input.orderCount,
      environment: job.input.environment || "test",
      items: job.input.items,
      storeId: job.input.storeId,
      spaceId: job.input.spaceId,
      location: job.input.location,
      logistics: job.input.logistics,
      logisticsName: job.input.logisticsName,
      orderNo: job.input.orderNo || "",
      globalJobConfirmed: job.input.globalJobConfirmed === true,
      steps: job.steps,
    },
    result: job.result,
    failedStep: job.failedStep || null,
    failureReason: job.failureReason || null,
    progress: job.progress,
  };
  await mutateHistory(records => [record, ...records]);
}

async function simulate(job) {
  const count = job.input.orderCount;
  append(job, "info", `任务已创建，共 ${count} 单，每单 ${job.input.items.length} 个SKU，起始订单 ${job.input.orderNo || "自动生成"}`);
  for (const key of job.steps) {
    const step = job.progress.find(item => item.key === key);
    step.status = "running";
    append(job, "info", `${stepMeta[key].label}开始`);
    try {
      await new Promise(resolve => setTimeout(resolve, stepMeta[key].duration));
      if (process.env.SHANGTONG_DEMO_FAIL_STEP === key) {
        throw new Error(process.env.SHANGTONG_DEMO_FAIL_REASON || `${stepMeta[key].label}执行失败`);
      }
      step.status = "success";
      step.detail = key === "import" ? `${count}个商通订单已生成` : key === "prematch" ? `${count}单库存预配及基础SKU校验通过` : key === "packing" ? `${count}个订单已完成装箱` : `${count}单校验通过`;
      append(job, "success", `${stepMeta[key].label}完成`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      step.status = "failed";
      step.detail = reason || "步骤执行失败";
      job.status = "failed";
      job.failedStep = key;
      job.failureReason = step.detail;
      append(job, "error", `${stepMeta[key].label}失败：${step.detail}`);
      append(job, "error", "流程已停止，后续步骤未执行");
      await saveHistory(job);
      return;
    }
  }
  job.status = "success";
  const prefix = `wlq-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}`;
  const firstOrder = job.input.orderNo || `${prefix}-01`;
  const match = firstOrder.match(/^(.*?)(\d+)$/);
  const orderNos = Array.from({ length: count }, (_, index) => {
    if (!match) return index === 0 ? firstOrder : `${firstOrder}-${String(index + 1).padStart(2, "0")}`;
    const width = match[2].length;
    return `${match[1]}${String(Number(match[2]) + index).padStart(width, "0")}`;
  });
  const result = {
    orderCount: `${count} 单`,
    skuCount: `${job.input.items.length} 种/单`,
    skuItems: job.steps.includes("prematch")
      ? job.input.items.map(item => ({ ...item, preMatchQty: item.quantity }))
      : job.input.items,
    orderNos,
    completedSteps: job.steps,
  };
  if (job.steps.includes("prematch")) result.orderSkuItems = orderNos.map(() => result.skuItems);
  if (job.steps.includes("push")) result.wmsOrderNos = Array.from({ length: count }, (_, index) => `XSCK-DEMO-${String(26090201 + index)}`);
  if (job.steps.includes("wave")) result.waveIds = Array.from({ length: count }, (_, index) => `WV-DEMO-${1024 + index}`);
  if (job.steps.includes("picking")) result.pickingTaskIds = Array.from({ length: count }, (_, index) => `PK-DEMO-${2088 + index}`);
  if (job.steps.includes("packing")) result.shipmentBoxCodes = Array.from({ length: count }, (_, index) => `XS-DEMO-${String(index + 1).padStart(2, "0")}`);
  job.result = result;
  append(job, "success", "所选流程执行完成");
  await saveHistory(job);
}

function generatedOrderNos(input) {
  const now = new Date();
  const date = now.toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" }).replaceAll("-", "");
  const time = now.toLocaleTimeString("en-GB", { timeZone: "Asia/Shanghai", hour12: false }).replaceAll(":", "");
  const prefix = `wlq-${date}-${time}`;
  const first = input.orderNo || `${prefix}-01`;
  const match = first.match(/^(.*?)(\d+)$/);
  return Array.from({ length: input.orderCount }, (_, index) => match
    ? `${match[1]}${String(Number(match[2]) + index).padStart(match[2].length, "0")}`
    : (index ? `${first}-${String(index + 1).padStart(2, "0")}` : first));
}

async function runFile(file, args, options = {}) {
  try {
    const execution = execFileAsync(file, args.map(String), {
      windowsHide: true, timeout: options.timeout || 120000, maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, ...(options.env || {}) },
    });
    if (options.onStdoutLine) {
      let pending = "";
      execution.child.stdout.setEncoding("utf8");
      execution.child.stdout.on("data", chunk => {
        pending += chunk;
        const lines = pending.split(/\r?\n/);
        pending = lines.pop();
        lines.forEach(options.onStdoutLine);
      });
      execution.child.stdout.on("end", () => { if (pending) options.onStdoutLine(pending); });
    }
    const { stdout } = await execution;
    return stdout.trim();
  } catch (error) {
    const stderr = String(error?.stderr || "");
    const structuredMessage = stderr.split(/\r?\n/).reduce((found, line) => {
      if (found || !line.trim().startsWith("{")) return found;
      try {
        const payload = JSON.parse(line);
        return typeof payload.toolError === "string" ? payload.toolError : "";
      } catch { return ""; }
    }, "");
    const errorBlock = stderr.match(/(?:^|\r?\n)Error:\s*([\s\S]*?)(?=\r?\n\s+at\s|\r?\nNode\.js\s|$)/)?.[1];
    const namedError = stderr.split(/\r?\n/).map(line => line.trim()).find(line =>
      /^(ReferenceError|TypeError|SyntaxError|RangeError|URIError|EvalError|Error|AggregateError):\s*/.test(line)
    );
    const traceback = (() => {
      const lines = stderr.split(/\r?\n/);
      const start = lines.findIndex(line => /^Traceback \(most recent call last\):/.test(line));
      if (start < 0) return "";
      const tail = lines.slice(start).map(line => line.trim()).filter(Boolean);
      const last = [...tail].reverse().find(line => line && !line.startsWith("File ") && !line.startsWith("Traceback"));
      return last ? `Python: ${last}` : tail.slice(0, 6).join("；");
    })();
    const message = (structuredMessage
      || namedError
      || errorBlock
      || traceback
      || stderr.split(/\r?\n/).find(line => line.trim() && !line.includes("file://") && !line.trim().startsWith("at ") && !/^Traceback \(most recent call last\):/.test(line) && !/const |let |var |await |function /.test(line))
      || error.message
      || "子流程执行失败")
      .replace(/<br\s*\/?\s*>/gi, "\n")
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)
      .join("；");
    throw new Error(redact(message).trim());
  }
}

async function validateAndSaveShangtongCredential(environment, runtimeAuth) {
  const probePath = path.join(dataDir, "runs", `auth-${crypto.randomUUID()}.xlsx`);
  const authEnvironment = {
    SHANGTONG_RUNTIME_USERNAME: runtimeAuth.username,
    SHANGTONG_RUNTIME_PASSWORD: runtimeAuth.password,
  };
  await runFile(powershellPath, [
    "-NoProfile", "-File", importRunner,
    "-ExcelPath", probePath,
    "-StoreId", "1",
    "-CookiePath", environment.cookiePath,
    "-CredentialPath", environment.credentialPath,
    "-BaseUrl", environment.shangtongBaseUrl,
    "-SsoBaseUrl", environment.ssoBaseUrl,
    "-ClientId", environment.shangtongClientId,
    "-AuthMode", environment.shangtongAuthMode,
    "-AuthOnly",
  ], { timeout: 90000, env: authEnvironment });
  await runFile(powershellPath, ["-NoProfile", "-File", credentialSaver, "-CredentialPath", environment.credentialPath], { timeout: 30000, env: authEnvironment });
}

async function validateSavedShangtongCredential(environment) {
  const probePath = path.join(dataDir, "runs", `auth-${crypto.randomUUID()}.xlsx`);
  await runFile(powershellPath, [
    "-NoProfile", "-File", importRunner,
    "-ExcelPath", probePath,
    "-StoreId", "1",
    "-CookiePath", environment.cookiePath,
    "-CredentialPath", environment.credentialPath,
    "-BaseUrl", environment.shangtongBaseUrl,
    "-SsoBaseUrl", environment.ssoBaseUrl,
    "-ClientId", environment.shangtongClientId,
    "-AuthMode", environment.shangtongAuthMode,
    "-AuthOnly",
  ], { timeout: 90000 });
}

function logReviewTaskEvent(job, line) {
  let event;
  try { event = JSON.parse(line); } catch { return; }
  if (event.step === "review-task-create") {
    append(job, "info", `${event.stockoutOrderNo}：15秒内未生成复核任务，正在手动生成`);
  } else if (event.step === "review-task-created") {
    append(job, "success", `${event.stockoutOrderNo}：复核任务已生成（${event.taskId}），继续执行`);
  }
}

function beginStep(job, key) {
  const step = job.progress.find(item => item.key === key);
  if (step && step.status !== "success") { step.status = "running"; append(job, "info", `${stepMeta[key].label}开始`); }
}

function finishStep(job, key, detail) {
  const step = job.progress.find(item => item.key === key);
  if (step) { step.status = "success"; step.detail = detail; append(job, "success", `${stepMeta[key].label}完成`); }
}

function databaseEnvironment(environment) {
  return {
    ...pythonEnv,
    TEST_ERP_DB_CONFIG: environment.wmsDbConfigPath,
    WMS_DB_CONFIG: environment.wmsDbConfigPath,
    SHANGTONG_DB_CONFIG: environment.shangtongDbConfigPath,
  };
}

function wmsProcessEnvironment(environment, location) {
  const normalizedLocation = location === "Guangzhou" ? "GUANGZHOU" : "QUANZHOU";
  const auth = cachedWmsAuth(environment, normalizedLocation);
  return {
    ...databaseEnvironment(environment),
    WMS_ENVIRONMENT: environment.id,
    WMS_BASE_URL: environment.wmsBaseUrl,
    WMS_AUTH_ENVIRONMENT: environment.wmsAuthEnvironment,
    WMS_AUTHORIZATION: auth?.authorization || "",
    WMS_LOCATION: normalizedLocation,
    WMS_DB_CONFIG: environment.wmsDbConfigPath,
    WMS_QUERY_DATABASE: environment.wmsDatabase,
    WMS_QUERY_PYTHON: queryDbPython,
    WMS_QUERY_SCRIPT: queryDbScript,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, "--experimental-fetch"].filter(Boolean).join(" "),
  };
}

async function findWmsOrder(environment, tid) {
  const sql = "SELECT so.stockout_order_id,so.stockout_order_no FROM stockout_order so JOIN stockout_order_item i ON i.stockout_order_id=so.stockout_order_id WHERE i.order_no=%s ORDER BY so.create_date DESC";
  const attempts = Math.max(1, Number(environment.shangtongImportWaitAttempts) || 12);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const stdout = await runFile(queryDbPython, [queryDbScript, "--database", environment.wmsDatabase, "--sql", sql, "--param", tid, "--limit", "5"], { timeout: 45000, env: databaseEnvironment(environment) });
    const row = stdout.split(/\r?\n/).filter(line => line.trim().startsWith("{")).map(line => JSON.parse(line)).find(item => item.stockout_order_id);
    if (row) return row;
    await new Promise(resolve => setTimeout(resolve, 2500));
  }
  throw new Error(`商通订单 ${tid} 推送后未查询到WMS出库单`);
}

async function waitForShangtongOrders(environment, orderNos) {
  const placeholders = orderNos.map((_, index) => `@p${index}`).join(",");
  const sql = `SELECT tid FROM Egsys_PlatformTrade WHERE tid IN (${placeholders})`;
  const attempts = Math.max(1, Number(environment.shangtongImportWaitAttempts) || 12);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const rows = await queryShangtong(environment, sql, orderNos);
    const found = new Set(rows.map(row => String(row.tid)));
    if (orderNos.every(orderNo => found.has(orderNo))) return;
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  throw new Error(`商通导入已提交，但订单在${Math.round(attempts * 1.5)}秒内未落库`);
}

function skuKey(value) {
  return String(value || "").trim().toUpperCase();
}

function skuQtyMap(rows, skuField, qtyField) {
  const map = new Map();
  for (const row of rows) {
    const sku = skuKey(row[skuField]);
    if (!sku) continue;
    map.set(sku, (map.get(sku) || 0) + Number(row[qtyField] || 0));
  }
  return map;
}

function formatSkuQtyMap(map) {
  return [...map.entries()].map(([sku, qty]) => `${sku}×${qty}`).join("、") || "无";
}

function skuQtyMapsEqual(expected, actual) {
  if (expected.size !== actual.size) return false;
  for (const [sku, qty] of expected) {
    if (Number(actual.get(sku) || 0) !== qty) return false;
  }
  return true;
}

function decorateSkuItems(inputItems, rows, tid) {
  const scoped = tid == null ? rows : rows.filter(row => String(row.tid) === String(tid));
  const preMatchBySku = skuQtyMap(scoped, "sku", "pre_match_num");
  return (inputItems || []).map(item => ({
    ...item,
    preMatchQty: skuKey(item.sku) ? Number(preMatchBySku.get(skuKey(item.sku)) || 0) : 0,
  }));
}

async function refreshPrematchSkuItems(result, environment, orderNos, inputItems) {
  if (!orderNos.length) return;
  const rows = await findShangtongItems(environment, orderNos);
  result.skuItems = decorateSkuItems(inputItems, rows);
  result.orderSkuItems = orderNos.map(tid => decorateSkuItems(inputItems, rows, tid));
}

async function findShangtongItems(environment, orderNos) {
  if (!orderNos.length) return [];
  const placeholders = orderNos.map((_, index) => `@p${index}`).join(",");
  const sql = `SELECT tid,COALESCE(NULLIF(sku_id,''),NULLIF(outer_sku_id,''),NULLIF(item_no,''),CONVERT(varchar(20),spec_id)) AS sku,num,ISNULL(PreMatchNum,0) AS pre_match_num FROM Egsys_PlatformOrder WHERE tid IN (${placeholders}) AND ISNULL(delete_state,0)=0 ORDER BY tid,oid`;
  return queryShangtong(environment, sql, orderNos);
}

async function waitForShangtongItems(environment, orderNos, expectedItems) {
  const expected = skuQtyMap(expectedItems, "sku", "quantity");
  const attempts = Math.max(1, Number(environment.shangtongImportWaitAttempts) || 12);
  let rows = [];
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    rows = await findShangtongItems(environment, orderNos);
    if (orderNos.every(tid => skuQtyMapsEqual(expected, skuQtyMap(rows.filter(row => String(row.tid) === tid), "sku", "num")))) return rows;
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  const detail = orderNos.map(tid => `${tid} 实际 ${formatSkuQtyMap(skuQtyMap(rows.filter(row => String(row.tid) === tid), "sku", "num"))}`).join("；");
  throw new Error(`商通导入SKU不完整，期望每单 ${formatSkuQtyMap(expected)}。${detail}`);
}

async function findShangtongShortages(environment, orderNos) {
  if (!orderNos.length) return [];
  const placeholders = orderNos.map((_, index) => `@p${index}`).join(",");
  const sql = `SELECT TOP (200) tid,COALESCE(NULLIF(sku_id,''),NULLIF(outer_sku_id,''),NULLIF(item_no,''),CONVERT(varchar(20),spec_id)) AS sku,num,ISNULL(PreMatchNum,0) AS pre_match_num FROM Egsys_PlatformOrder WHERE tid IN (${placeholders}) AND ISNULL(delete_state,0)=0 AND ISNULL(num,0)>ISNULL(PreMatchNum,0) ORDER BY tid,oid`;
  return queryShangtong(environment, sql, orderNos);
}

function formatShangtongShortages(rows) {
  return rows.map(row => {
    const required = Number(row.num) || 0;
    const matched = Number(row.pre_match_num) || 0;
    return `${row.sku}（需要${required}，已预配${matched}，缺${Math.max(0, required - matched)}）`;
  }).join("、");
}

async function findWmsOrderItems(environment, stockoutOrderNo) {
  const sql = "SELECT i.sku,i.qty FROM stockout_order so JOIN stockout_order_item i ON i.stockout_order_id=so.stockout_order_id WHERE so.stockout_order_no=%s ORDER BY i.stockout_order_item_id";
  const stdout = await runFile(queryDbPython, [queryDbScript, "--database", environment.wmsDatabase, "--sql", sql, "--param", stockoutOrderNo, "--limit", "50"], { timeout: 45000, env: databaseEnvironment(environment) });
  return stdout.split(/\r?\n/).filter(line => line.trim().startsWith("{")).map(line => JSON.parse(line)).filter(row => !Object.hasOwn(row, "row_count"));
}

function assertWmsOrderItems(stockoutOrderNo, expectedItems, actualRows) {
  const expected = skuQtyMap(expectedItems, "sku", "quantity");
  const actual = skuQtyMap(actualRows, "sku", "qty");
  if (!skuQtyMapsEqual(expected, actual)) {
    throw new Error(`WMS出库单 ${stockoutOrderNo} SKU不完整，期望 ${formatSkuQtyMap(expected)}，实际 ${formatSkuQtyMap(actual)}`);
  }
}

async function runShangtongCli(environment, args, options = {}) {
  if (isWin && process.env.SHANGTONG_FORCE_NODE_IMPORT !== "1") {
    return runFile(powershellPath, ["-NoProfile", "-File", importRunner, ...args], options);
  }
  const mapped = [];
  const pushArg = (name, value) => {
    if (value === undefined || value === null || value === "") return;
    mapped.push("--" + name, String(value));
  };
  for (let i = 0; i < args.length; i += 1) {
    const token = String(args[i] || "");
    if (!token.startsWith("-")) continue;
    const key = token.replace(/^-*/, "");
    const next = args[i + 1];
    const isSwitch = next === undefined || String(next).startsWith("-");
    const map = {
      ExcelPath: "excel-path", StoreId: "store-id", CookiePath: "cookie-path", CredentialPath: "credential-path",
      SpaceId: "space-id", BaseUrl: "base-url", SsoBaseUrl: "sso-base-url", ClientId: "client-id",
      AuthMode: "auth-mode", Operation: "operation", Tid: "tid", LogisticsName: "logistics-name",
      DeliveryLocation: "delivery-location", Template: "template",
    };
    if (key === "ConfirmRunGlobalJob") { mapped.push("--confirm-run-global-job", "true"); continue; }
    if (key === "AuthOnly") { mapped.push("--auth-only", "true"); continue; }
    if (map[key] && !isSwitch) { pushArg(map[key], next); i += 1; }
  }
  if (!mapped.includes("--base-url")) pushArg("base-url", environment.shangtongBaseUrl);
  if (!mapped.includes("--sso-base-url")) pushArg("sso-base-url", environment.ssoBaseUrl);
  if (!mapped.includes("--client-id")) pushArg("client-id", environment.shangtongClientId);
  if (!mapped.includes("--auth-mode")) pushArg("auth-mode", environment.shangtongAuthMode);
  if (process.env.SHANGTONG_BROWSER_PATH) pushArg("browser-path", process.env.SHANGTONG_BROWSER_PATH);
  const env = {
    ...(options.env || {}),
    NODE_OPTIONS: [process.env.NODE_OPTIONS, options?.env?.NODE_OPTIONS, "--experimental-fetch"].filter(Boolean).join(" "),
  };
  return runFile(nodePath, [importRunnerJs, ...mapped], { ...options, env });
}

async function executeReal(job) {
  const input = job.input;
  const environment = resolveEnvironment(input.environment);
  const orderNos = generatedOrderNos(input);
  const runDir = path.join(dataDir, "runs", job.id);
  const inputPath = path.join(runDir, "input.json");
  const workbookPath = path.join(runDir, "orders.xlsx");
  const result = { orderCount: `${orderNos.length} 单`, skuCount: `${input.items.length} 种/单`, skuItems: input.items, orderNos, completedSteps: [] };
  job.result = result;
  await fs.mkdir(runDir, { recursive: true });
  await fs.writeFile(inputPath, JSON.stringify({ orders: orderNos, items: input.items, location: input.location, logisticsName: input.logisticsName }), "utf8");
  const common = [
    "-ExcelPath", workbookPath,
    "-StoreId", input.storeId,
    "-CookiePath", environment.cookiePath,
    "-CredentialPath", environment.credentialPath,
    "-SpaceId", input.spaceId,
    "-BaseUrl", environment.shangtongBaseUrl,
    "-SsoBaseUrl", environment.ssoBaseUrl,
    "-ClientId", environment.shangtongClientId,
    "-AuthMode", environment.shangtongAuthMode,
  ];
  const shangtongProcessEnvironment = {};
  try {
    if (job.steps.includes("import")) {
      beginStep(job, "import");
      await runFile(queryDbPython, [workbookBuilder, inputPath, workbookPath]);
      await runShangtongCli(environment, [...common, "-Operation", "import"], { timeout: 240000, env: shangtongProcessEnvironment });
      await waitForShangtongOrders(environment, orderNos);
      await waitForShangtongItems(environment, orderNos, input.items);
      finishStep(job, "import", `${orderNos.length}个商通订单已提交导入`); result.completedSteps.push("import");
    }
    if (job.steps.includes("prematch")) {
      beginStep(job, "prematch");
      for (const tid of orderNos) await runShangtongCli(environment, [...common, "-Operation", "prematch", "-Tid", tid, "-LogisticsName", input.logisticsName, "-DeliveryLocation", input.location], { timeout: 240000, env: shangtongProcessEnvironment });
      await refreshPrematchSkuItems(result, environment, orderNos, input.items);
      const shortages = await findShangtongShortages(environment, orderNos);
      if (shortages.length) throw new Error(`商通预配未完成，缺货SKU：${formatShangtongShortages(shortages)}`);
      finishStep(job, "prematch", `${orderNos.length}单库存预配及基础SKU校验通过`); result.completedSteps.push("prematch");
    }
    if (job.steps.includes("push")) {
      beginStep(job, "push");
      for (const tid of orderNos) await runShangtongCli(environment, [...common, "-Operation", "push", "-Tid", tid, "-LogisticsName", input.logisticsName, "-DeliveryLocation", input.location, "-ConfirmRunGlobalJob"], { timeout: 240000, env: shangtongProcessEnvironment });
      result.wmsOrders = [];
      for (const tid of orderNos) result.wmsOrders.push(await findWmsOrder(environment, tid));
      result.wmsOrderNos = result.wmsOrders.map(item => item.stockout_order_no);
      for (const order of result.wmsOrders) {
        assertWmsOrderItems(order.stockout_order_no, input.items, await findWmsOrderItems(environment, order.stockout_order_no));
      }
      finishStep(job, "push", `已生成${result.wmsOrders.length}个WMS出库单`); result.completedSteps.push("push");
    }
    const wmsKeys = ["wave", "picking", "scan", "packing"];
    if (wmsKeys.some(key => job.steps.includes(key))) {
      const orders = result.wmsOrders || await Promise.all(orderNos.map(tid => findWmsOrder(environment, tid)));
      wmsKeys.filter(key => job.steps.includes(key)).forEach(key => beginStep(job, key));
      const packed = [];
      const targetWmsStep = findLast(wmsKeys, key => job.steps.includes(key));
      for (const order of orders) {
        const stdout = await runFile(nodePath, [packingRunner, order.stockout_order_id, "", "", "", "", targetWmsStep], {
          timeout: 180000,
          env: wmsProcessEnvironment(environment, input.location),
          onStdoutLine: line => logReviewTaskEvent(job, line),
        });
        const events = stdout.split(/\r?\n/).filter(line => line.startsWith("{")).map(line => JSON.parse(line));
        const completed = findLast(events, event => event.step === "complete");
        if (!completed) throw new Error(`${order.stockout_order_no} 未返回${stepMeta[targetWmsStep].label}完成结果`);
        packed.push(completed);
      }
      if (job.steps.includes("wave")) result.waveIds = packed.map(item => item.batchId == null ? "-" : String(item.batchId));
      if (job.steps.includes("picking")) result.pickingTaskIds = packed.map(item => item.taskId == null ? "-" : String(item.taskId));
      if (job.steps.includes("packing")) result.shipmentBoxCodes = packed.map(item => item.shipmentBoxCode || "-");
      wmsKeys.filter(key => job.steps.includes(key)).forEach(key => { finishStep(job, key, `${orderNos.length}单执行通过`); result.completedSteps.push(key); });
    }
    if (job.steps.includes("verify")) { beginStep(job, "verify"); finishStep(job, "verify", `${orderNos.length}单结果校验通过`); result.completedSteps.push("verify"); }
    delete result.wmsOrders;
    job.status = "success"; append(job, "success", "所选真实测试流程执行完成"); await saveHistory(job);
  } catch (error) {
    let reason = error instanceof Error ? error.message : String(error);
    try {
      if (orderNos.length) await refreshPrematchSkuItems(result, environment, orderNos, input.items);
    } catch (prematchError) {
      append(job, "error", `预配件数查询失败：${prematchError.message}`);
    }
    const active = job.progress.find(item => item.status === "running");
    if (active?.key === "push" && reason.includes("缺货")) {
      try {
        const shortages = await findShangtongShortages(environment, orderNos);
        if (shortages.length) reason += `；缺货SKU：${formatShangtongShortages(shortages)}`;
      } catch (shortageError) {
        append(job, "error", `缺货SKU查询失败：${shortageError.message}`);
      }
    }
    if (active) { active.status = "failed"; active.detail = reason; job.failedStep = active.key; }
    job.status = "failed"; job.failureReason = reason; append(job, "error", `流程已停止：${reason}`); await saveHistory(job);
  }
}

async function resumeWms(job) {
  const orders = job.result?.wmsOrders || [];
  const environment = resolveEnvironment(job.input.environment);
  if (!orders.length) throw new Error("历史记录缺少WMS出库单信息，无法安全续跑");
  const wmsKeys = ["wave", "picking", "scan", "packing"];
  try {
    await ensureWmsAuth(environment, job.input.location);
    wmsKeys.filter(key => job.progress.some(item => item.key === key && item.status !== "success")).forEach(key => beginStep(job, key));
    const packed = [];
    for (const order of orders) {
      const stdout = await runFile(nodePath, [packingRunner, order.stockout_order_id], {
        timeout: 180000,
        env: wmsProcessEnvironment(environment, job.input.location),
        onStdoutLine: line => logReviewTaskEvent(job, line),
      });
      const events = stdout.split(/\r?\n/).filter(line => line.startsWith("{")).map(line => JSON.parse(line));
      const completed = findLast(events, event => event.step === "complete");
      if (!completed) throw new Error(`${order.stockout_order_no} 未返回续跑完成结果`);
      packed.push(completed);
    }
    job.result.waveIds = packed.map(item => item.batchId == null ? "-" : String(item.batchId));
    job.result.pickingTaskIds = packed.map(item => item.taskId == null ? "-" : String(item.taskId));
    job.result.shipmentBoxCodes = packed.map(item => item.shipmentBoxCode);
    wmsKeys.forEach(key => { if (job.progress.some(item => item.key === key)) finishStep(job, key, `${orders.length}单续跑通过`); });
    if (job.progress.some(item => item.key === "verify")) { beginStep(job, "verify"); finishStep(job, "verify", `${orders.length}单结果校验通过`); }
    job.status = "success"; append(job, "success", "已从失败节点继续执行完成"); await saveHistory(job);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const active = job.progress.find(item => item.status === "running");
    if (active) { active.status = "failed"; active.detail = reason; job.failedStep = active.key; }
    job.status = "failed"; job.failureReason = reason; append(job, "error", `续跑停止：${reason}`); await saveHistory(job);
  }
}

async function api(request, response, pathname) {
  const requestUrl = new URL(request.url, `http://${request.headers.host}`);
  const environmentId = environmentIdFrom(requestUrl.searchParams);
  const environment = resolveEnvironment(environmentId);
  if (request.method === "GET" && pathname === "/api/environments") {
    return json(response, 200, { environments: Object.values(environments).map(publicEnvironment) });
  }
  if (request.method === "GET" && pathname === "/api/preflight") {
    const checks = await checkedEnvironmentDependencies(environment);
    const loginManagedKeys = environment.credentialPromptOnMissing ? ["credential", "cookie"] : [];
    let shangtongCredentialReady = await exists(environment.credentialPath);
    if (!shangtongCredentialReady) {
      try { shangtongCredentialReady = Boolean(await ensureShangtongAuth(environment, environment.defaultLocation)); } catch {}
    }
    let wmsAuthError = "";
    try { await ensureWmsAuth(environment, environment.defaultLocation); } catch (error) {
      wmsAuthError = error instanceof Error ? error.message : String(error);
    }
    const wmsReady = Boolean(cachedWmsAuth(environment, environment.defaultLocation.toUpperCase()));
    return json(response, 200, {
      environment: publicEnvironment(environment),
      checks,
      shangtongCredentialReady,
      missingConfigMessage: missingDependencyMessage(environment, checks, loginManagedKeys),
      wmsTokenReady: wmsReady,
      wmsAuthError,
      realExecutionReady: checks.every(item => item.ready || loginManagedKeys.includes(item.key)),
    });
  }

  if (request.method === "GET" && pathname === "/api/wms-auth-status") {
    const location = requestUrl.searchParams.get("location");
    return json(response, 200, wmsAuthStatus(environment, location));
  }

  if (request.method === "GET" && pathname === "/api/shangtong-options") {
    const checks = await checkedEnvironmentDependencies(environment);
    const message = missingDependencyMessage(environment, checks, ["dbConfig", "wmsDbConfig", "credential", "cookie"]);
    if (message) return json(response, 409, { message });
    try {
      return json(response, 200, await loadShangtongOptions(environment, requestUrl.searchParams));
    } catch (error) {
      return json(response, 502, { message: error.message || "商通店铺仓库接口读取失败" });
    }
  }

  if (request.method === "GET" && pathname === "/api/history") {
    const query = String(requestUrl.searchParams.get("q") || "").trim().toLowerCase();
    const records = (await readHistory()).filter(record => {
      if ((record.input?.environment || "test") !== environmentId) return false;
      if (!query) return true;
      const result = record.result || {};
      const values = [
        result.orderNo, result.wmsOrderNo, result.shipmentBoxCode, record.input?.orderNo,
        ...(Array.isArray(result.orderNos) ? result.orderNos : []),
        ...(Array.isArray(result.wmsOrderNos) ? result.wmsOrderNos : []),
        ...(Array.isArray(result.shipmentBoxCodes) ? result.shipmentBoxCodes : []),
        ...(Array.isArray(result.wmsOrders) ? result.wmsOrders.map(item => item?.stockout_order_no) : []),
      ];
      return values.some(value => String(value || "").toLowerCase().includes(query));
    });
    const page = Math.max(1, Number(requestUrl.searchParams.get("page")) || 1);
    const pageSize = 10;
    const start = (page - 1) * pageSize;
    return json(response, 200, {
      page,
      pageSize,
      total: records.length,
      totalPages: Math.max(1, Math.ceil(records.length / pageSize)),
      records: records.slice(start, start + pageSize),
    });
  }

  if (request.method === "GET" && pathname === "/api/sku-library") {
    const spaceId = requestUrl.searchParams.get("spaceId") || "0";
    const library = await readSkuLibrary();
    const key = scopedLibraryKey(environmentId, spaceId);
    return json(response, 200, { spaceId, items: environmentLibraryItems(library, environmentId, spaceId) });
  }

  if (request.method === "POST" && pathname === "/api/sku-library") {
    const input = await readBody(request);
    const spaceId = String(input.spaceId ?? "").trim();
    const items = Array.isArray(input.items) ? input.items.map(item => ({
      sku: String(item?.sku || "").trim(),
      quantity: Number(item?.quantity),
      price: Number(item?.price),
      updatedAt: new Date().toISOString(),
    })) : [];
    if (!spaceId || !items.length || items.some(item => !item.sku || !Number.isInteger(item.quantity) || item.quantity < 1 || !Number.isFinite(item.price) || item.price <= 0)) {
      return json(response, 400, { message: "仓库及有效商品明细不能为空" });
    }
    const library = await readSkuLibrary();
    const key = scopedLibraryKey(environmentId, spaceId);
    const existing = environmentLibraryItems(library, environmentId, spaceId);
    const merged = new Map(existing.map(item => [String(item.sku).toUpperCase(), item]));
    items.forEach(item => merged.set(item.sku.toUpperCase(), item));
    library[key] = [...merged.values()].sort((a, b) => a.sku.localeCompare(b.sku));
    await writeSkuLibrary(library);
    return json(response, 200, { spaceId, items: library[key] });
  }

  if (request.method === "DELETE" && pathname === "/api/sku-library") {
    const spaceId = String(requestUrl.searchParams.get("spaceId") || "").trim();
    const sku = String(requestUrl.searchParams.get("sku") || "").trim();
    if (!spaceId || !sku) return json(response, 400, { message: "仓库和SKU不能为空" });
    const library = await readSkuLibrary();
    const key = scopedLibraryKey(environmentId, spaceId);
    const existing = environmentLibraryItems(library, environmentId, spaceId);
    const items = existing.filter(item => String(item.sku).toUpperCase() !== sku.toUpperCase());
    if (items.length === existing.length) return json(response, 404, { message: "未找到该仓库保存的SKU" });
    if (items.length) library[key] = items;
    else delete library[key];
    await writeSkuLibrary(library);
    return json(response, 200, { spaceId, items });
  }

  const retryMatch = pathname.match(/^\/api\/history\/([a-f0-9-]+)\/retry$/);
  if (request.method === "POST" && retryMatch) {
    const records = await readHistory();
    const source = records.find(record => record.id === retryMatch[1]);
    if (!source) return json(response, 404, { message: "历史记录不存在" });
    if (source.status !== "failed") return json(response, 400, { message: "只有失败记录可以继续执行" });
    if (!["wave", "picking", "scan", "packing", "verify"].includes(source.failedStep) || !source.result?.wmsOrders?.length) {
      return json(response, 400, { message: "该失败发生在WMS出库单生成前，不能自动续跑，请修正原因后重新发起" });
    }
    const id = crypto.randomUUID();
    const failedIndex = source.progress.findIndex(item => item.key === source.failedStep);
    const progress = source.progress.map((item, index) => ({
      ...item,
      status: index < failedIndex && item.status === "success" ? "success" : "pending",
      detail: index < failedIndex && item.status === "success" ? item.detail : "",
    }));
    const job = {
      id, status: "running", createdAt: Date.now(), updatedAt: Date.now(),
      input: { ...source.input }, steps: progress.map(item => item.key), progress, logs: [],
      result: JSON.parse(JSON.stringify(source.result)), resumedFrom: source.id,
    };
    jobs.set(id, job);
    append(job, "info", `从失败记录继续，起始步骤：${stepMeta[source.failedStep]?.label || source.failedStep}`);
    resumeWms(job).catch(error => { job.status = "failed"; job.failureReason = error.message; append(job, "error", error.message); });
    return json(response, 202, { id });
  }

  const historyMatch = pathname.match(/^\/api\/history\/([a-f0-9-]+)$/);
  if (request.method === "DELETE" && historyMatch) {
    let found = false;
    await mutateHistory(records => records.filter(record => {
      if (record.id === historyMatch[1]) { found = true; return false; }
      return true;
    }));
    if (!found) return json(response, 404, { message: "历史记录不存在" });
    return json(response, 200, { deleted: true });
  }

  if (request.method === "POST" && pathname === "/api/run") {
    const input = await readBody(request);
    const suppliedAuth = input.auth && typeof input.auth === "object" ? {
      username: String(input.auth.username || "").trim(),
      password: String(input.auth.password || ""),
    } : null;
    delete input.auth;
    const runtimeAuth = suppliedAuth?.username && suppliedAuth?.password ? suppliedAuth : null;
    input.environment = environmentId;
    if (!environment.executionEnabled) return json(response, 409, { message: environment.setupMessage });
    const hasStoredShangtongCredential = await exists(environment.credentialPath);
    let autoShangtongAuth = null;
    if (!runtimeAuth && !hasStoredShangtongCredential) {
      try { autoShangtongAuth = await ensureShangtongAuth(environment, input.location); } catch (error) {
        if (!environment.credentialPromptOnMissing) {
          return json(response, 401, { message: error instanceof Error ? error.message : String(error) });
        }
      }
    }
    if (environment.credentialPromptOnMissing && !runtimeAuth && !hasStoredShangtongCredential && !autoShangtongAuth) {
      return json(response, 401, { code: "SHANGTONG_LOGIN_REQUIRED", message: `请输入${environment.label}登录账号和密码` });
    }
    try {
      if (runtimeAuth) await validateAndSaveShangtongCredential(environment, runtimeAuth);
      else if (environment.credentialPromptOnMissing && hasStoredShangtongCredential && !autoShangtongAuth) await validateSavedShangtongCredential(environment);
    } catch (error) {
      const reason = redact(error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim();
      return json(response, 401, {
        code: "SHANGTONG_LOGIN_REQUIRED",
        message: `${environment.label}登录未建立商通会话：${reason || "验证失败"}`,
      });
    }
    const allowed = Object.keys(stepMeta);
    const steps = Array.isArray(input.steps) ? input.steps.filter(step => allowed.includes(step)) : [];
    if (!steps.length) return json(response, 400, { message: "请至少选择一个执行步骤" });
    const dependencyChecks = await checkedEnvironmentDependencies(environment);
    const ignoredDependencyKeys = [
      ...(runtimeAuth || autoShangtongAuth ? ["credential", "cookie"] : []),
      "dbConfig",
      "wmsDbConfig",
    ];
    const dependencyMessage = missingDependencyMessage(environment, dependencyChecks, ignoredDependencyKeys);
    if (dependencyMessage) return json(response, 409, { message: dependencyMessage });
    const requiredFields = [
      ["storeId", "店铺"], ["spaceId", "商通仓库"],
      ["location", "目标区域"], ["logistics", "物流方式"],
    ];
    const missingFields = requiredFields.filter(([key]) => !String(input[key] ?? "").trim()).map(([, label]) => label);
    if (missingFields.length) return json(response, 400, { message: `请先填写：${missingFields.join("、")}` });
    const rawItems = Array.isArray(input.items) && input.items.length
      ? input.items
      : [{ sku: input.sku, quantity: input.quantity, price: input.price }];
    const items = rawItems.map(item => ({
      sku: String(item?.sku || "").trim(),
      quantity: Number(item?.quantity),
      price: Number(item?.price),
    }));
    if (!items.length || items.some(item => !item.sku || !Number.isInteger(item.quantity) || item.quantity < 1 || !Number.isFinite(item.price) || item.price <= 0)) {
      return json(response, 400, { message: "每条商品明细都必须填写SKU、正整数数量和有效单价" });
    }
    if (new Set(items.map(item => item.sku.toUpperCase())).size !== items.length) {
      return json(response, 400, { message: "商品明细中存在重复SKU" });
    }
    input.items = items;
    const orderCount = Number(input.orderCount);
    if (!Number.isInteger(orderCount) || orderCount < 1 || orderCount > 20) {
      return json(response, 400, { message: "生成单数必须是1到20之间的整数" });
    }
    input.orderCount = orderCount;
    if (input.mode !== "real") return json(response, 400, { message: "仅支持真实测试环境执行" });
    const lastSelectedIndex = allowed.reduce((last, key, index) => steps.includes(key) ? index : last, -1);
    const expectedSteps = allowed.slice(0, lastSelectedIndex + 1);
    if (steps.length !== expectedSteps.length || expectedSteps.some(key => !steps.includes(key))) {
      return json(response, 400, { message: "执行步骤必须从导入商通订单开始连续选择" });
    }
    if (steps.some(step => ["wave", "picking", "scan", "packing", "verify"].includes(step))) {
      try {
        await ensureWmsAuth(environment, input.location);
      } catch (error) {
        return json(response, 503, { message: error.message });
      }
    }
    if (steps.includes("push") && input.globalJobConfirmed !== true) {
      const locationName = input.location === "Guangzhou" ? "广州" : "泉州";
      return json(response, 400, { message: `推送WMS前必须确认${locationName}全局任务风险` });
    }
    const running = [...jobs.values()].find(job => job.status === "running");
    if (running) return json(response, 409, { code: "JOB_RUNNING", id: running.id, message: "已有任务正在执行" });
    const id = crypto.randomUUID();
    const job = {
      id,
      status: "running",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      input,
      steps,
      progress: steps.map(key => ({ key, label: stepMeta[key].label, status: "pending", detail: "" })),
      logs: [],
      result: null,
    };
    jobs.set(id, job);
    executeReal(job).catch(error => {
      job.status = "failed";
      const activeStep = job.progress.find(item => item.status === "running");
      const reason = error instanceof Error ? error.message : String(error);
      if (activeStep) { activeStep.status = "failed"; activeStep.detail = reason; job.failedStep = activeStep.key; }
      job.failureReason = reason;
      append(job, "error", `流程异常停止：${reason}`);
      saveHistory(job).catch(historyError => append(job, "error", `失败记录保存异常：${historyError.message}`));
    });
    return json(response, 202, { id });
  }

  if (request.method === "GET" && pathname === "/api/jobs") {
    const running = [...jobs.values()].filter(job => job.status === "running").sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return json(response, 200, { jobs: running.map(job => ({ id: job.id, status: job.status, createdAt: job.createdAt, updatedAt: job.updatedAt })) });
  }
  const match = pathname.match(/^\/api\/jobs\/([a-f0-9-]+)$/);
  if (request.method === "GET" && match) {
    const job = jobs.get(match[1]);
    return job ? json(response, 200, job) : json(response, 404, { message: "任务不存在" });
  }
  return json(response, 404, { message: "接口不存在" });
}

const mime = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8" };
const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);
    if (url.pathname.startsWith("/api/")) return await api(request, response, url.pathname);
    const requested = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const filePath = path.resolve(publicDir, requested);
    if (!filePath.startsWith(path.resolve(publicDir))) return json(response, 403, { message: "禁止访问" });
    const data = await fs.readFile(filePath);
    response.writeHead(200, {
      "Content-Type": mime[path.extname(filePath)] || "application/octet-stream",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "Pragma": "no-cache",
    });
    response.end(data);
  } catch (error) {
    if (error.code === "ENOENT") return json(response, 404, { message: "页面不存在" });
    json(response, 500, { message: error.message });
  }
});

server.listen(port, listenHost, () => console.log(`Shangtong WMS Tool: http://${listenHost}:${port}`));
