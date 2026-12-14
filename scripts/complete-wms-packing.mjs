import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout !== "function") {
  AbortSignal.timeout = (ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  };
}
if (typeof globalThis.fetch !== "function") {
  try {
    const undici = require("undici");
    globalThis.fetch = undici.fetch;
    globalThis.Headers = undici.Headers;
    globalThis.Request = undici.Request;
    globalThis.Response = undici.Response;
  } catch {
    // Node 16 hosts should start with --experimental-fetch
  }
}
if (typeof Object.hasOwn !== "function") {
  Object.hasOwn = (obj, prop) => Object.prototype.hasOwnProperty.call(obj, prop);
}

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureReviewTask } from "./ensure-review-task.mjs";
import { environments } from "../environments.mjs";

const execFileAsync = promisify(execFile);

const [stockoutOrderIdArg, existingBatchIdArg, existingTaskIdArg, existingPickingBoxArg, existingShipmentBoxArg, targetStepArg] = process.argv.slice(2);
const stockoutOrderId = Number(stockoutOrderIdArg);
const targetStep = ["wave", "picking", "scan", "packing"].includes(targetStepArg) ? targetStepArg : "packing";

if (!Number.isInteger(stockoutOrderId) || stockoutOrderId <= 0) {
  throw new Error("Usage: node complete-wms-packing.mjs <stockoutOrderId>");
}

const environmentId = String(process.env.WMS_ENVIRONMENT || "test").trim();
const environment = environments[environmentId];
if (!environment) throw new Error(`未知WMS环境：${environmentId}`);

const baseUrl = String(process.env.WMS_BASE_URL || environment.wmsBaseUrl).replace(/\/+$/, "");
const brokerUrl = String(process.env.WMS_AUTH_BROKER_URL || "http://172.16.8.95:5050/api-default-headers");
const authEnvironment = String(process.env.WMS_AUTH_ENVIRONMENT || environmentId);
const location = String(process.env.WMS_LOCATION || "QUANZHOU").toUpperCase();
const pythonPath = String(process.env.WMS_QUERY_PYTHON || (process.platform === "win32" ? "C:/Users/Administrator/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe" : "python3"));
const queryScript = String(process.env.WMS_QUERY_SCRIPT || path.join(path.dirname(fileURLToPath(import.meta.url)), "query-erp-db.py"));
const queryDatabase = String(process.env.WMS_QUERY_DATABASE || "nsy_wms");
const queryConfig = String(process.env.WMS_DB_CONFIG || "").trim();

function redact(value) {
  return String(value ?? "")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/(authorization\s*[:=]\s*)[^\s,;]+/gi, "$1[REDACTED]");
}

function output(step, data = {}) {
  process.stdout.write(`${JSON.stringify({ step, ...data })}\n`);
}

function businessPayload(payload) {
  if (payload && typeof payload === "object" && payload.data !== null && payload.data !== undefined) return payload.data;
  if (payload && typeof payload === "object" && payload.success && typeof payload.success === "object") return payload.success;
  return payload;
}

function assertBusinessSuccess(payload, label) {
  if (!payload || typeof payload !== "object") return;
  const explicitFailure = payload.success === false
    || payload.status === false
    || (typeof payload.code === "number" && payload.code !== 0 && payload.code !== 200)
    || (typeof payload.status === "number" && payload.status !== 0 && payload.status !== 200);
  if (explicitFailure) {
    throw new Error(`${label}失败：${redact(payload.message || payload.msg || JSON.stringify(payload))}`);
  }
}

async function getAuthHeaders() {
  const suppliedAuthorization = String(process.env.WMS_AUTHORIZATION || "").trim();
  if (suppliedAuthorization) {
    return {
      Accept: "application/json, text/plain, */*",
      "Content-Type": "application/json",
      authorization: suppliedAuthorization,
      location,
    };
  }
  const response = await fetch(brokerUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ env: authEnvironment, location }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`WMS认证失败（HTTP ${response.status}）`);
  const payload = await response.json();
  const supplied = payload?.success?.headers || {};
  const authorization = supplied.authorization || supplied.Authorization;
  if (!authorization) throw new Error("WMS认证未返回 authorization");
  return {
    Accept: "application/json, text/plain, */*",
    "Content-Type": "application/json",
    authorization,
    location,
  };
}

const headers = await getAuthHeaders();

async function api(method, route, body, label) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const text = await response.text();
  let payload;
  try { payload = text ? JSON.parse(text) : null; } catch { payload = text; }
  if (!response.ok) throw new Error(`${label}失败（HTTP ${response.status}）：${redact(text).slice(0, 500)}`);
  assertBusinessSuccess(payload, label);
  return payload;
}

function findValue(root, keys) {
  const wanted = new Set(keys.map(key => key.toLowerCase()));
  const queue = [root];
  const seen = new Set();
  while (queue.length) {
    const current = queue.shift();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    for (const [key, value] of Object.entries(current)) {
      if (wanted.has(key.toLowerCase()) && value !== null && value !== "") return value;
      if (value && typeof value === "object") queue.push(value);
    }
  }
  return null;
}

async function queryRows(sql, params = []) {
  const args = [queryScript, "--database", queryDatabase, "--sql", sql];
  params.forEach(param => args.push("--param", String(param)));
  args.push("--limit", "100");
  const queryEnv = { ...process.env };
  if (queryConfig) queryEnv.TEST_ERP_DB_CONFIG = queryConfig;
  try {
    const { stdout } = await execFileAsync(pythonPath, args, { timeout: 12000, windowsHide: true, env: queryEnv });
    return stdout.split(/\r?\n/).filter(line => line.trim().startsWith("{")).map(line => JSON.parse(line)).filter(row => !Object.hasOwn(row, "row_count"));
  } catch (error) {
    output("db-skip", { message: String(error?.message || error).split(/\r?\n/)[0].slice(0, 240) });
    return [];
  }
}

async function refreshDetail(label = "查询出库单") {
  detailResponse = await api("GET", `/stockout-order/${stockoutOrderId}`, undefined, label);
  detail = businessPayload(detailResponse);
  return detail;
}

function orderStateFromDetail(source = detail) {
  return {
    status: findValue(source, ["status", "statusStr"]) || "",
    picking_type: findValue(source, ["pickingType", "pickingTypeStr"]),
    batch_id: findValue(source, ["batchId"]),
  };
}

async function currentOrderState(label = "查询出库单") {
  await refreshDetail(label);
  return orderStateFromDetail();
}

async function findScanTaskByApi() {
  const listResponse = await api("POST", "/stockout-scan-task/list", {
    pageIndex: 1,
    pageSize: 20,
    stockoutOrderNo: orderNo,
  }, "查询复核任务");
  const listData = businessPayload(listResponse);
  const records = listData?.records || listData?.list || listData?.rows || (Array.isArray(listData) ? listData : []);
  const first = Array.isArray(records) ? records[0] : null;
  const taskId = findValue(first || listData, ["taskId"]);
  if (!taskId) return null;
  return { task_id: taskId, status: findValue(first || listData, ["status"]) };
}

function isWholePick(value) {
  const pickingType = String(value || "").trim();
  return pickingType === "WHOLE_PICK" || pickingType === "按单拣货" || pickingType === "整单拣货";
}

async function ensureWholePick(source) {
  const pickingType = source?.picking_type || findValue(detail, ["pickingType", "pickingTypeStr"]);
  if (isWholePick(pickingType)) return pickingType;
  await api("POST", "/stockout-order-picking-type", {
    stockoutOrderIds: [stockoutOrderId],
    pickingTypeEnum: "WHOLE_PICK",
  }, "设置按单拣货");
  output("picking-type", { pickingType: "WHOLE_PICK", from: pickingType || null });
  detailResponse = await api("GET", `/stockout-order/${stockoutOrderId}`, undefined, "复查出库单");
  detail = businessPayload(detailResponse);
  return "WHOLE_PICK";
}

let detailResponse = await api("GET", `/stockout-order/${stockoutOrderId}`, undefined, "查询出库单");
let detail = businessPayload(detailResponse);
if (process.env.WMS_INSPECT_ONLY === "1") {
  output("detail-shape", { payload: JSON.parse(redact(JSON.stringify(detailResponse))) });
  process.exit(0);
}
const orderNo = findValue(detail, ["stockoutOrderNo"]);
if (!orderNo) throw new Error("出库单详情缺少 stockoutOrderNo");
const packedRows = targetStep === "wave" ? [] : await queryRows("SELECT s.shipment_box_code,s.status,i.sku,i.qty FROM stockout_shipment s JOIN stockout_shipment_item i ON i.shipment_id=s.shipment_id WHERE i.stockout_order_no=%s AND s.status=%s AND s.is_deleted=0 AND i.is_deleted=0 ORDER BY s.shipment_id", [orderNo, "PACKING_END"]);
if (packedRows.length) {
  const completedState = orderStateFromDetail();
  output("complete", {
    stockoutOrderId,
    stockoutOrderNo: orderNo,
    status: "PACKING_END",
    batchId: completedState.batch_id || null,
    taskId: null,
    shipmentBoxCode: packedRows[0].shipment_box_code,
    items: packedRows.map(row => ({ sku: row.sku, qty: Number(row.qty) })),
    resumed: true,
  });
  process.exit(0);
}
if (orderStateFromDetail().status === "PACKING_END") {
  output("complete", {
    stockoutOrderId,
    stockoutOrderNo: orderNo,
    status: "PACKING_END",
    batchId: orderStateFromDetail().batch_id || null,
    taskId: null,
    shipmentBoxCode: findValue(detail, ["shipmentBoxCode"]) || null,
    items: [],
    resumed: true,
  });
  process.exit(0);
}
output("inspect", {
  stockoutOrderId,
  stockoutOrderNo: orderNo,
  status: findValue(detail, ["status", "statusStr"]) || (findValue(detail, ["waitWaveDate"]) ? "READY_WAVE_GENERATED" : null),
  pickingType: findValue(detail, ["pickingType", "pickingTypeStr"]),
});

await ensureWholePick();

let orderState = await currentOrderState();
const prematchStatuses = new Set(["READY", "WAIT_PRE_MATCH", "UN_FULL_PRE_MATCH"]);
const canPrematchStatuses = new Set(["WAIT_PRE_MATCH", "UN_FULL_PRE_MATCH"]);
async function waitForPrematchResult() {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    orderState = await currentOrderState();
    if (orderState.status !== "READY" && orderState.status !== "WAIT_PRE_MATCH") break;
  }
}
async function switchWorkspaceToDlAreaAndPrematch() {
  await api("POST", "/stockout-order-workspace", {
    stockoutOrderIds: [stockoutOrderId],
    workspace: "DL_AREA",
  }, "设置工作区域电一");
  output("workspace", { workspace: "DL_AREA" });
  orderState = await currentOrderState();
  if (!canPrematchStatuses.has(orderState.status)) {
    await api("POST", "/stockout-order-prematch-cancel", { idList: [stockoutOrderId] }, "取消预配");
    output("wms-prematch-cancel", { stockoutOrderId });
  }
  await api("POST", "/stockout-order-prematch", { idList: [stockoutOrderId] }, "WMS预配库存");
  output("wms-prematch", { stockoutOrderId, workspace: "DL_AREA" });
}
if (prematchStatuses.has(orderState.status)) {
  try {
    await api("POST", "/stockout-order-prematch", { idList: [stockoutOrderId] }, "WMS预配库存");
    output("wms-prematch", { stockoutOrderId });
  } catch (error) {
    if (!String(error?.message || "").includes("不满足预配")) throw error;
    await switchWorkspaceToDlAreaAndPrematch();
  }
  await waitForPrematchResult();
}
orderState = await currentOrderState();
await ensureWholePick(orderState);
let batchId = existingBatchIdArg || orderState.batch_id || findValue(detail, ["batchId"]);
const status = String(orderState.status || findValue(detail, ["status", "statusStr"]) || "");
if (!batchId && status === "READY_WAVE_GENERATED") {
  const waveResponse = await api("POST", "/stockout-order/generate-wave", {
    batchSplitType: "",
    stockoutOrderId: [stockoutOrderId],
  }, "生成波次");
  const wavePayload = businessPayload(waveResponse);
  const waveNotice = findValue(wavePayload, ["notice"]);
  const showNotice = findValue(wavePayload, ["isShowNotice", "showNotice"]);
  if (showNotice || (waveNotice && String(waveNotice).trim())) {
    throw new Error(`生成波次失败：${waveNotice || JSON.stringify(wavePayload)}`);
  }
  batchId = findValue(wavePayload, ["batchId"]);
  orderState = await currentOrderState();
  batchId ||= orderState.batch_id;
  detailResponse = await api("GET", `/stockout-order/${stockoutOrderId}`, undefined, "查询波次结果");
  detail = businessPayload(detailResponse);
  batchId ||= findValue(detail, ["batchId"]);
}
if (!batchId) throw new Error(`当前状态 ${status || "未知"} 不允许生成波次，未取得 batchId`);
output("wave", { batchId, status: findValue(detail, ["status"]) });
if (targetStep === "wave") {
  output("complete", { stockoutOrderId, stockoutOrderNo: orderNo, batchId, taskId: null, shipmentBoxCode: null, stoppedAfter: "wave" });
  process.exit(0);
}

const existingPickingRows = batchId ? await queryRows("SELECT task_id,picking_box_code,status FROM stockout_picking_task WHERE batch_id=%s ORDER BY task_id DESC", [batchId]) : [];
const existingPickingTask = existingPickingRows[0] || null;
let taskId = existingTaskIdArg || existingPickingTask?.task_id || null;
let internalBoxCode = existingPickingBoxArg || existingPickingTask?.picking_box_code || null;
let pickingResponse = null;
if (!taskId || !internalBoxCode) {
  pickingResponse = await api("POST", "/stockout-batch/picking-task", {
    batchIdList: [batchId],
  }, "生成拣货任务");
  taskId = findValue(businessPayload(pickingResponse), ["taskId"]);
  internalBoxCode = findValue(businessPayload(pickingResponse), ["internalBoxCode", "pickingBoxCode"]);
}

if (!taskId || !internalBoxCode) {
  const listResponse = await api("POST", "/stockout-picking-task/list", {
    pageIndex: 1,
    pageSize: 20,
    batchId,
    batchIdList: [batchId],
  }, "查询拣货任务");
  const listData = businessPayload(listResponse);
  taskId ||= findValue(listData, ["taskId"]);
  internalBoxCode ||= findValue(listData, ["internalBoxCode", "pickingBoxCode"]);
}
if (!taskId || !internalBoxCode) {
  throw new Error(`已生成波次 ${batchId}，但未取得实际拣货任务ID或拣货箱号，流程已停止`);
}
output("picking-task", { taskId, internalBoxCode });

if (!existingTaskIdArg && existingPickingTask?.status !== "PICKED") {
  await api("PUT", "/stockout-picking-task/quick-confirm", {
    internalBoxCode,
    taskId,
    isConfirm: false,
  }, "确认拣货");
  output("picking-confirm", { taskId });
}
if (targetStep === "picking") {
  output("complete", { stockoutOrderId, stockoutOrderNo: orderNo, batchId, taskId, shipmentBoxCode: null, stoppedAfter: "picking" });
  process.exit(0);
}

const reviewTask = await ensureReviewTask({
  stockoutOrderId,
  orderNo,
  queryTask: async () => {
    const task = await findScanTaskByApi();
    if (task) return task;
    const rows = await queryRows("SELECT task_id,status FROM stockout_order_scan_task WHERE stockout_order_no=%s ORDER BY task_id DESC", [orderNo]);
    return rows[0] || null;
  },
  createTask: body => api("POST", "/stockout-order-scan-task", body, `手动生成复核任务（${orderNo}）`),
  output,
});
output("review-task", { taskId: reviewTask.task_id, status: reviewTask.status });

const scanTaskResponse = await api("POST", `/stockout-scan-task/stockout-order-no/${encodeURIComponent(orderNo)}`, {
  stockoutOrderNo: orderNo,
}, "创建扫描任务");
output("scan-task", { scanTaskId: findValue(businessPayload(scanTaskResponse), ["taskId", "scanTaskId"]) });
if (process.env.WMS_INSPECT_SCAN === "1") {
  output("scan-shape", { payload: JSON.parse(redact(JSON.stringify(scanTaskResponse))) });
  process.exit(0);
}

const createBoxResponse = existingShipmentBoxArg ? null : await api("GET", `/stockout-scan-task/create-shipment-box/${encodeURIComponent(orderNo)}`, undefined, "创建装箱箱号");
const createBoxData = businessPayload(createBoxResponse);
const shipmentBoxCode = existingShipmentBoxArg || findValue(createBoxData, ["shipmentBoxCode", "boxCode"]);
const boxIndex = existingShipmentBoxArg ? 1 : findValue(createBoxData, ["boxIndex", "shipmentBoxIndex", "index"]);
if (!shipmentBoxCode || boxIndex === null) throw new Error("创建箱号成功，但响应缺少 shipmentBoxCode 或 boxIndex");
output("shipment-box", { shipmentBoxCode, boxIndex });

const shipmentInfoResponse = await api("GET", `/stockout-scan-task/shipment-info/${encodeURIComponent(orderNo)}/${encodeURIComponent(shipmentBoxCode)}`, undefined, "查询装箱明细");
const shipmentInfo = businessPayload(shipmentInfoResponse);
if (process.env.WMS_INSPECT_SHIPMENT === "1") {
  output("shipment-shape", { payload: JSON.parse(redact(JSON.stringify(shipmentInfoResponse))) });
  process.exit(0);
}
const rawItems = findValue(shipmentInfo, ["skuDTOS", "itemDetailList", "itemList", "items", "details"]);
let items = Array.isArray(rawItems) ? rawItems : (Array.isArray(shipmentInfo) ? shipmentInfo : []);
if (!items.length) {
  const sql = "SELECT i.task_item_id AS taskItemId,i.order_item_id AS orderItemId,i.sku,(i.expected_qty-i.scan_qty) AS remainingQty,i.expected_qty AS expectedQty FROM stockout_order_scan_task t JOIN stockout_order_scan_task_item i ON i.task_id=t.task_id WHERE t.stockout_order_no=%s AND i.expected_qty>i.scan_qty";
  items = await queryRows(sql, [orderNo]);
}
if (!items.length) throw new Error("装箱明细为空，流程已停止");

const itemDetailList = items.map(item => {
  const expectedQty = Number(findValue(item, ["remainingQty", "expectedQty", "qty"]));
  const orderItemId = findValue(item, ["orderItemId", "stockoutOrderItemId"]);
  const taskItemId = findValue(item, ["taskItemId"]);
  const sku = findValue(item, ["sku"]);
  if (!Number.isFinite(expectedQty) || expectedQty <= 0 || !orderItemId || !taskItemId || !sku) {
    throw new Error("装箱明细缺少 expectedQty、orderItemId、taskItemId 或 sku");
  }
  return { expectedQty, orderItemId: String(orderItemId), scanQty: expectedQty, sku, taskItemId: String(taskItemId) };
});

await api("POST", `/stockout-scan-task/confirm-scan/${encodeURIComponent(orderNo)}`, {
  itemDetailList,
  shipmentBoxCode,
  onlySellerBarcode: false,
  manualInput: true,
}, "扫描SKU");
output("sku-scan", { items: itemDetailList.map(({ sku, scanQty }) => ({ sku, qty: scanQty })) });
if (targetStep === "scan") {
  output("complete", { stockoutOrderId, stockoutOrderNo: orderNo, batchId, taskId, shipmentBoxCode, items: itemDetailList.map(({ sku, scanQty }) => ({ sku, qty: scanQty })), stoppedAfter: "scan" });
  process.exit(0);
}

await api("POST", `/stockout-scan-task/confirm-box/${encodeURIComponent(orderNo)}`, {
  packingType: "CARTON",
  stockoutOrderNo: orderNo,
  boxIndex,
  boxSize: "",
  remark: "",
  shipmentBoxCode,
  volumeWeight: "",
  weight: "",
}, "确认装箱");

const finalResponse = await api("GET", `/stockout-order/${stockoutOrderId}`, undefined, "核验装箱结果");
const finalDetail = businessPayload(finalResponse);
output("complete", {
  stockoutOrderId,
  stockoutOrderNo: orderNo,
  status: findValue(finalDetail, ["status"]),
  batchId,
  taskId,
  shipmentBoxCode,
  items: itemDetailList.map(({ sku, scanQty }) => ({ sku, qty: scanQty })),
});
