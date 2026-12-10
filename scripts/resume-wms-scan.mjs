import { environments } from "../environments.mjs";

const [orderIdArg, orderNo, shipmentBoxCode, boxIndexArg, orderItemId, taskItemId, sku, qtyArg] = process.argv.slice(2);
const stockoutOrderId = Number(orderIdArg);
const boxIndex = Number(boxIndexArg);
const qty = Number(qtyArg);
if (!stockoutOrderId || !orderNo || !shipmentBoxCode || !boxIndex || !orderItemId || !taskItemId || !sku || !qty) {
  throw new Error("Missing required resume parameters");
}

const environmentId = String(process.env.WMS_ENVIRONMENT || "test").trim();
const environment = environments[environmentId];
if (!environment) throw new Error(`未知WMS环境：${environmentId}`);

const baseUrl = String(process.env.WMS_BASE_URL || environment.wmsBaseUrl).replace(/\/+$/, "");
const brokerUrl = String(process.env.WMS_AUTH_BROKER_URL || "http://172.16.8.95:5050/api-default-headers");
const authEnvironment = String(process.env.WMS_AUTH_ENVIRONMENT || environmentId);
const location = String(process.env.WMS_LOCATION || "QUANZHOU").toUpperCase();

async function getAuthorization() {
  const supplied = String(process.env.WMS_AUTHORIZATION || "").trim();
  if (supplied) return supplied;
  const broker = await fetch(brokerUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ env: authEnvironment, location }),
    signal: AbortSignal.timeout(15000),
  });
  if (!broker.ok) throw new Error(`WMS认证失败（HTTP ${broker.status}）`);
  const authPayload = await broker.json();
  const authorization = authPayload?.success?.headers?.authorization || authPayload?.success?.headers?.Authorization;
  if (!authorization) throw new Error("WMS认证未返回 authorization");
  return authorization;
}

const authorization = await getAuthorization();

const headers = {
  Accept: "application/json, text/plain, */*",
  "Content-Type": "application/json",
  authorization,
  location,
};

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
  if (!response.ok) throw new Error(`${label}失败（HTTP ${response.status}）：${String(payload?.message || payload).slice(0, 300)}`);
  return payload;
}

await api("POST", `/stockout-scan-task/confirm-scan/${encodeURIComponent(orderNo)}`, {
  itemDetailList: [{ expectedQty: qty, orderItemId, scanQty: qty, sku, taskItemId }],
  shipmentBoxCode,
  onlySellerBarcode: false,
  manualInput: true,
}, "扫描SKU");
process.stdout.write(`${JSON.stringify({ step: "sku-scan", sku, qty })}\n`);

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
process.stdout.write(`${JSON.stringify({ step: "confirm-box", shipmentBoxCode })}\n`);

const detail = await api("GET", `/stockout-order/${stockoutOrderId}`, undefined, "核验装箱结果");
process.stdout.write(`${JSON.stringify({
  step: "complete",
  stockoutOrderId,
  stockoutOrderNo: detail?.stockoutOrderNo || orderNo,
  pickingType: detail?.pickingTypeStr || null,
  shipmentBoxCode,
  items: [{ sku, qty }],
})}\n`);
