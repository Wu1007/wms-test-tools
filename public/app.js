const steps = [
  { key: "import", label: "导入商通订单", icon: "file-up" },
  { key: "prematch", label: "预配库存", icon: "package-search" },
  { key: "push", label: "审核并推送 WMS", icon: "send" },
  { key: "wave", label: "生成波次", icon: "waves" },
  { key: "picking", label: "确认拣货", icon: "clipboard-check" },
  { key: "scan", label: "扫描 SKU", icon: "scan-barcode" },
  { key: "packing", label: "确认装箱", icon: "package-check" },
  { key: "verify", label: "结果校验", icon: "badge-check" },
];

const elements = Object.fromEntries(["checks","environmentTitle","environmentSelect","modeBadge","flowList","riskRow","globalConfirm","globalConfirmLabel","runButton","selectAll","executionState","timeline","logOutput","resultStrip","toast","refreshButton","clearLog","skuRows","addSku","saveSkuLibrary","skuOptions","storeSource","warehouseSource","logisticsSource","storeSearch","warehouseSearch","logisticsSearch","storeMenu","spaceMenu","logisticsMenu","favoriteStore","favoriteWarehouse","favoriteLogistics","historyBody","historyTotal","historySearch","prevPage","nextPage","pageInfo","project2LoginDialog","project2LoginForm","project2Username","project2Password","closeProject2Login","cancelProject2Login"].map(id => [id, document.getElementById(id)]));
let pollTimer = null;
let skuRowId = 0;
let historyPage = 1;
let historyRecords = [];
let historySearchTimer = null;
let warehouseSkuItems = [];
let loadedSkuSpaceId = null;
let shangtongStores = [];
let shangtongWarehouses = [];
let shangtongLogistics = [];
let optionSearchTimer = null;
let optionSearchPending = false;
let optionRequestId = 0;
let optionRequestController = null;
let hasStoredShangtongCredential = false;
let executionRunning = false;
const activeJobStorageKey = "shangtong-tool-active-job";

function rememberActiveJob(id) {
  if (!id) return;
  try {
    sessionStorage.setItem(activeJobStorageKey, id);
    localStorage.setItem(activeJobStorageKey, id);
  } catch {}
}

function forgetActiveJob(id) {
  try {
    const stored = sessionStorage.getItem(activeJobStorageKey) || localStorage.getItem(activeJobStorageKey);
    if (!id || stored === id) {
      sessionStorage.removeItem(activeJobStorageKey);
      localStorage.removeItem(activeJobStorageKey);
    }
  } catch {}
}

function storedActiveJobId() {
  try { return sessionStorage.getItem(activeJobStorageKey) || localStorage.getItem(activeJobStorageKey) || ""; }
  catch { return ""; }
}

function markExecutionRunning(label) {
  executionRunning = true;
  updateRunAvailability();
  elements.runButton.innerHTML = `<i data-lucide="loader-circle"></i><span>${label}</span>`;
  icons();
}

function markExecutionIdle() {
  executionRunning = false;
  updateRunAvailability();
  resetRunButton();
}

let availableEnvironments = [];
let currentEnvironment = { id: "test", label: "测试环境", modeLabel: "真实测试环境", defaultLocation: "Quanzhou", allowedLocations: ["Quanzhou", "Guangzhou"], executionEnabled: true, credentialPromptOnMissing: false };
const favoriteKeys = { store: "shangtong-favorite-stores", space: "shangtong-favorite-warehouses", logistics: "shangtong-favorite-logistics-v2" };
const optionSnapshotSeed = {
  "project2:Quanzhou": {
    stores: [{ disAInfoID: 8718, storeName: "沃尔玛美国9WFS" }],
    warehouses: [{ spaceID: 233, spaceName: "新时颖主仓库CN", spaceCode: "新时颖主仓库CN" }],
    logistics: [{ dCompanyID: 435, companyName: "平台小包直邮中转" }],
  },
  "test:Quanzhou": {
    stores: [{ disAInfoID: 8718, storeName: "沃尔玛美国9WFS" }],
    warehouses: [{ spaceID: 1, spaceName: "新时颖主仓库", spaceCode: "0001" }],
    logistics: [{ dCompanyID: 380, companyName: "平台小包直邮中转" }],
  },
};

function icons() { window.lucide?.createIcons({ attrs: { "stroke-width": 1.8 } }); }
function resetRunButton() { elements.runButton.innerHTML = '<i data-lucide="play"></i><span>开始执行</span>'; icons(); }
function toast(message, error = false) { elements.toast.textContent = message; elements.toast.className = `toast show${error ? " error" : ""}`; setTimeout(() => elements.toast.className = "toast", 2800); }
function escapeHtml(value) { return String(value).replace(/[&<>'"]/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]); }
function environmentId() { return currentEnvironment.id || "test"; }
function environmentQuery() { return `environment=${encodeURIComponent(environmentId())}`; }

function clearProject2Credentials() {
  elements.project2Username.value = "";
  elements.project2Password.value = "";
}

function requestProject2Credentials() {
  return new Promise(resolve => {
    const dialog = elements.project2LoginDialog;
    let settled = false;
    const finish = credentials => {
      if (settled) return;
      settled = true;
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("close", onClose);
      elements.project2LoginForm.removeEventListener("submit", onSubmit);
      elements.closeProject2Login.removeEventListener("click", onCancel);
      elements.cancelProject2Login.removeEventListener("click", onCancel);
      if (dialog.open) dialog.close();
      clearProject2Credentials();
      resolve(credentials);
    };
    const onCancel = event => { event?.preventDefault(); finish(null); };
    const onClose = () => finish(null);
    const onSubmit = event => {
      event.preventDefault();
      const username = elements.project2Username.value.trim();
      const password = elements.project2Password.value;
      if (!username || !password) return;
      finish({ username, password });
    };
    clearProject2Credentials();
    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("close", onClose);
    elements.project2LoginForm.addEventListener("submit", onSubmit);
    elements.closeProject2Login.addEventListener("click", onCancel);
    elements.cancelProject2Login.addEventListener("click", onCancel);
    dialog.showModal();
    elements.project2Username.focus();
    icons();
  });
}

function applyEnvironment(profile) {
  currentEnvironment = { ...currentEnvironment, ...profile };
  elements.modeBadge.textContent = currentEnvironment.modeLabel;
  const location = document.getElementById("location");
  const labels = { Quanzhou: "泉州", Guangzhou: "广州" };
  location.innerHTML = currentEnvironment.allowedLocations.map(value => `<option value="${value}">${labels[value] || value}</option>`).join("");
  if (!currentEnvironment.allowedLocations.includes(location.value)) location.value = currentEnvironment.defaultLocation;
  elements.globalConfirmLabel.textContent = `确认运行${location.value === "Guangzhou" ? "广州" : "泉州"}全局推送任务`;
  if (elements.environmentSelect.value !== currentEnvironment.id) elements.environmentSelect.value = currentEnvironment.id;
}

async function loadEnvironments() {
  const response = await fetch("/api/environments");
  const data = await response.json();
  if (!response.ok || !Array.isArray(data.environments)) throw new Error(data.message || "环境列表读取失败");
  availableEnvironments = data.environments;
  const saved = localStorage.getItem("shangtong-tool-environment");
  const selected = availableEnvironments.find(item => item.id === saved) || availableEnvironments.find(item => item.id === "test") || availableEnvironments[0];
  elements.environmentSelect.innerHTML = availableEnvironments.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.label)}</option>`).join("");
  applyEnvironment(selected);
}

function favoriteIds(type) {
  const location = document.getElementById("location")?.value || "Quanzhou";
  const scopedKey = `${favoriteKeys[type]}-${environmentId()}-${location}`;
  try {
    const scoped = localStorage.getItem(scopedKey);
    const defaults = type === "logistics"
      ? [location === "Guangzhou" ? "381" : "380"]
      : environmentId() === "test" && location === "Quanzhou"
        ? (type === "store" ? ["8718"] : type === "space" ? ["1"] : [])
        : [];
    if (scoped !== null) {
      const parsed = JSON.parse(scoped).map(String);
      return parsed.length ? parsed : defaults;
    }
    if (type === "logistics" || defaults.length) {
      localStorage.setItem(scopedKey, JSON.stringify(defaults));
      return defaults;
    }
    if (location === "Quanzhou") {
      const legacy = JSON.parse(localStorage.getItem(favoriteKeys[type]) || "[]").map(String);
      const next = legacy.length ? legacy : defaults;
      localStorage.setItem(scopedKey, JSON.stringify(next));
      return next;
    }
    return defaults;
  }
  catch { return []; }
}

function favoriteStorageKey(type) {
  return `${favoriteKeys[type]}-${environmentId()}-${document.getElementById("location").value}`;
}

function optionSnapshotKey() {
  return `shangtong-option-snapshot-${environmentId()}-${document.getElementById("location").value}`;
}

function readOptionSnapshot() {
  const seeded = optionSnapshotSeed[`${environmentId()}:${document.getElementById("location").value}`] || { stores: [], warehouses: [], logistics: [] };
  try {
    const saved = JSON.parse(localStorage.getItem(optionSnapshotKey()) || "null");
    if (!saved || typeof saved !== "object") return seeded;
    const merge = (savedItems, seedItems, idField) => {
      const merged = new Map((seedItems || []).map(item => [String(item[idField]), item]));
      (Array.isArray(savedItems) ? savedItems : []).forEach(item => merged.set(String(item[idField]), item));
      return [...merged.values()];
    };
    return {
      stores: merge(saved.stores, seeded.stores, "disAInfoID"),
      warehouses: merge(saved.warehouses, seeded.warehouses, "spaceID"),
      logistics: merge(saved.logistics, seeded.logistics, "dCompanyID"),
    };
  } catch { return seeded; }
}

function writeOptionSnapshot(next) {
  try { localStorage.setItem(optionSnapshotKey(), JSON.stringify(next)); } catch {}
}

function rememberOptionSnapshot(type, items) {
  const snapshot = readOptionSnapshot();
  const key = type === "store" ? "stores" : type === "space" ? "warehouses" : "logistics";
  const idField = type === "store" ? "disAInfoID" : type === "space" ? "spaceID" : "dCompanyID";
  const merged = new Map((snapshot[key] || []).map(item => [String(item[idField]), item]));
  items.forEach(item => merged.set(String(item[idField]), item));
  snapshot[key] = [...merged.values()].slice(-100);
  writeOptionSnapshot(snapshot);
}

function applyFavoriteSnapshot() {
  const snapshot = readOptionSnapshot();
  shangtongStores = snapshot.stores.filter(item => favoriteIds("store").includes(String(item.disAInfoID)));
  shangtongWarehouses = snapshot.warehouses.filter(item => favoriteIds("space").includes(String(item.spaceID)));
  shangtongLogistics = snapshot.logistics.filter(item => favoriteIds("logistics").includes(String(item.dCompanyID)));
  renderFavoriteSelect("store");
  renderFavoriteSelect("space");
  renderFavoriteSelect("logistics");
  const sources = [
    [elements.storeSource, shangtongStores.length],
    [elements.warehouseSource, shangtongWarehouses.length],
    [elements.logisticsSource, shangtongLogistics.length],
  ];
  sources.forEach(([source, count]) => { source.textContent = `常用 · ${count} 项`; source.className = "data-source cache"; source.title = "常用项来自本地；输入关键字后从商通接口搜索"; });
  loadSkuLibrary();
  updateRunAvailability();
}

function renderFavoriteSelect(type, preferredValue) {
  const select = document.getElementById(type);
  const input = type === "store" ? elements.storeSearch : type === "space" ? elements.warehouseSearch : elements.logisticsSearch;
  const menu = type === "store" ? elements.storeMenu : type === "space" ? elements.spaceMenu : elements.logisticsMenu;
  const items = type === "store" ? shangtongStores : type === "space" ? shangtongWarehouses : shangtongLogistics;
  const idOf = item => String(type === "store" ? item.disAInfoID : type === "space" ? item.spaceID : item.dCompanyID);
  const labelOf = item => type === "store" ? item.storeName : type === "space" ? `${item.spaceName}（${item.spaceCode || item.spaceID}）` : item.companyName;
  const editing = document.activeElement === input;
  const query = input.value.trim().toLowerCase();
  const searching = query.length >= 1 && input.value !== input.dataset.selectedLabel;
  const otherLabel = type === "store" ? "店铺" : type === "space" ? "仓库" : "物流方式";
  const searchHint = searching ? (optionSearchPending ? `正在搜索其他${otherLabel}` : `没有更多${otherLabel}`) : `输入关键字搜索其他${otherLabel}`;
  const matchesQuery = item => !searching || `${labelOf(item)} ${idOf(item)}`.toLowerCase().includes(query);
  const favorites = favoriteIds(type).filter(id => items.some(item => idOf(item) === id));
  const favoriteSet = new Set(favorites);
  const favoriteItems = favorites.map(id => items.find(item => idOf(item) === id)).filter(item => item && matchesQuery(item));
  const otherItems = items.filter(item => !favoriteSet.has(idOf(item)) && matchesQuery(item));
  const options = list => list.map(item => `<option value="${idOf(item)}">${escapeHtml(labelOf(item))}</option>`).join("");
  const menuItems = list => list.map(item => `<button type="button" data-option-id="${idOf(item)}">${escapeHtml(labelOf(item))}</button>`).join("");
  select.innerHTML = `<option value=""></option>${options(items)}`;
  const fallback = type === "store" ? "885479272" : type === "space" ? "1" : "380";
  const preferred = String(preferredValue || "");
  select.value = "";
  if (preferred && [...select.options].some(option => option.value === preferred)) select.value = preferred;
  else if (!editing && !searching && favoriteItems.length) select.value = idOf(favoriteItems[0]);
  else if (!editing && !searching && [...select.options].some(option => option.value === fallback)) select.value = fallback;
  const selectedOption = [...select.options].find(option => option.value === select.value);
  if (!editing && selectedOption && (!input.value || input.value === input.dataset.selectedLabel)) {
    input.value = selectedOption.textContent;
    input.dataset.selectedLabel = selectedOption.textContent;
  }
  menu.innerHTML = favoriteItems.length || otherItems.length || searching
    ? `${favoriteItems.length ? `<span class="option-menu-title">常用</span>${menuItems(favoriteItems)}` : ""}${searching ? `<span class="option-menu-title">搜索结果</span>${otherItems.length ? menuItems(otherItems) : `<span class="option-menu-empty">${searchHint}</span>`}` : `<span class="option-menu-empty">${searchHint}</span>`}`
    : `<span class="option-menu-empty">${searchHint}</span>`;
  select.disabled = false;
  menu.querySelectorAll("[data-option-id]").forEach(button => button.addEventListener("click", () => selectCombinedOption(type, button.dataset.optionId)));
  menu.querySelector(`[data-option-id="${CSS.escape(select.value)}"]`)?.classList.add("selected");
  updateFavoriteButton(type);
}

function selectCombinedOption(type, value) {
  const select = document.getElementById(type);
  const input = type === "store" ? elements.storeSearch : type === "space" ? elements.warehouseSearch : elements.logisticsSearch;
  const menu = type === "store" ? elements.storeMenu : type === "space" ? elements.spaceMenu : elements.logisticsMenu;
  select.value = value;
  const selected = type === "store" ? shangtongStores.find(item => String(item.disAInfoID) === String(value)) : type === "space" ? shangtongWarehouses.find(item => String(item.spaceID) === String(value)) : shangtongLogistics.find(item => String(item.dCompanyID) === String(value));
  if (selected) rememberOptionSnapshot(type, [selected]);
  const label = select.selectedOptions[0]?.textContent || "";
  input.value = label;
  input.dataset.selectedLabel = label;
  menu.hidden = true;
  select.dispatchEvent(new Event("change", { bubbles: true }));
  updateRunAvailability();
}

function updateFavoriteButton(type) {
  const select = document.getElementById(type);
  const button = type === "store" ? elements.favoriteStore : type === "space" ? elements.favoriteWarehouse : elements.favoriteLogistics;
  const active = favoriteIds(type).includes(select.value);
  button.disabled = !select.value;
  button.classList.toggle("active", active);
  button.title = active ? "取消常用" : type === "store" ? "设为常用店铺" : type === "space" ? "设为常用仓库" : "设为常用物流方式";
  button.setAttribute("aria-label", button.title);
}

async function toggleFavorite(type) {
  const select = document.getElementById(type);
  if (!select.value || select.disabled) return;
  const current = favoriteIds(type);
  const active = current.includes(select.value);
  const next = active ? current.filter(id => id !== select.value) : [select.value, ...current];
  localStorage.setItem(favoriteStorageKey(type), JSON.stringify(next));
  const selected = type === "store" ? shangtongStores.find(item => String(item.disAInfoID) === select.value) : type === "space" ? shangtongWarehouses.find(item => String(item.spaceID) === select.value) : shangtongLogistics.find(item => String(item.dCompanyID) === select.value);
  if (selected) rememberOptionSnapshot(type, [selected]);
  applyFavoriteSnapshot();
  toast(active ? "已取消常用" : "已保存到常用，并置于下拉框顶部");
}

function renderFlow() {
  elements.flowList.innerHTML = steps.map((step, index) => `<div class="flow-item"><label><input type="checkbox" data-step="${step.key}" checked><span class="flow-icon"><i data-lucide="${step.icon}"></i></span><span class="flow-text">${step.label}</span><span class="flow-index">${String(index + 1).padStart(2, "0")}</span></label></div>`).join("");
  document.querySelectorAll("[data-step]").forEach((input, index, inputs) => input.addEventListener("change", () => {
    if (input.checked) inputs.forEach((item, itemIndex) => { if (itemIndex < index) item.checked = true; });
    else inputs.forEach((item, itemIndex) => { if (itemIndex > index) item.checked = false; });
    updateRisk();
  }));
  updateRisk(); icons();
}

function selectedSteps() { return [...document.querySelectorAll("[data-step]:checked")].map(item => item.dataset.step); }
function updateRisk() { const selected = selectedSteps().includes("push"); elements.riskRow.classList.toggle("disabled", !selected); elements.globalConfirm.disabled = !selected; if (!selected) elements.globalConfirm.checked = false; }

function addSkuRow(item = { sku: "", quantity: 1, price: 10 }) {
  const row = document.createElement("div");
  row.className = "sku-row";
  row.dataset.rowId = String(++skuRowId);
  row.innerHTML = `<div class="sku-combobox"><input class="sku-input" aria-label="SKU" value="${escapeHtml(item.sku)}"><button class="sku-menu-toggle" type="button" title="选择已保存SKU" aria-label="选择已保存SKU"><i data-lucide="chevron-down"></i></button><div class="sku-menu" hidden></div></div><input class="qty-input" aria-label="数量" type="number" value="${item.quantity}" min="1"><div class="input-prefix compact"><span>¥</span><input class="price-input" aria-label="单价" type="number" value="${Number(item.price).toFixed(2)}" min="0.01" step="0.01"></div><button class="icon-button small light remove-sku" title="删除SKU"><i data-lucide="trash-2"></i></button>`;
  row.querySelector(".sku-menu-toggle").addEventListener("click", event => {
    event.stopPropagation();
    const menu = row.querySelector(".sku-menu");
    document.querySelectorAll(".sku-menu").forEach(item => { if (item !== menu) item.hidden = true; });
    menu.hidden = !menu.hidden;
  });
  const skuInput = row.querySelector(".sku-input");
  const openSkuMenu = () => {
    const menu = row.querySelector(".sku-menu");
    document.querySelectorAll(".sku-menu").forEach(item => { if (item !== menu) item.hidden = true; });
    menu.hidden = false;
  };
  skuInput.addEventListener("focus", openSkuMenu);
  skuInput.addEventListener("click", openSkuMenu);
  row.querySelector(".remove-sku").addEventListener("click", () => {
    if (elements.skuRows.children.length === 1) return toast("至少保留一条商品明细", true);
    row.remove();
    updateRunAvailability();
  });
  elements.skuRows.appendChild(row);
  renderSkuMenu(row);
  updateRunAvailability();
  icons();
}

function selectSavedSku(row, selected) {
  row.querySelector(".sku-input").value = selected.sku;
  row.querySelector(".qty-input").value = selected.quantity;
  row.querySelector(".price-input").value = Number(selected.price).toFixed(2);
  row.querySelector(".sku-menu").hidden = true;
  updateRunAvailability();
}

function renderSkuMenu(row) {
  const menu = row.querySelector(".sku-menu");
  if (!menu) return;
  menu.innerHTML = warehouseSkuItems.length
    ? warehouseSkuItems.map((item, index) => `<div class="sku-menu-item"><button class="sku-menu-select" type="button" data-sku-index="${index}"><strong>${escapeHtml(item.sku)}</strong><span>默认 ${item.quantity} 件 · ¥${Number(item.price).toFixed(2)}</span></button><button class="sku-menu-delete" type="button" data-delete-sku="${escapeHtml(item.sku)}" title="从当前仓库的已保存SKU中删除" aria-label="删除已保存SKU ${escapeHtml(item.sku)}"><i data-lucide="trash-2"></i></button></div>`).join("")
    : '<div class="sku-menu-empty">当前仓库暂无已保存SKU</div>';
  menu.querySelectorAll("[data-sku-index]").forEach(button => button.addEventListener("click", () => selectSavedSku(row, warehouseSkuItems[Number(button.dataset.skuIndex)])));
  menu.querySelectorAll("[data-delete-sku]").forEach(button => button.addEventListener("click", event => deleteSavedSku(event, button.dataset.deleteSku)));
  icons();
}

async function deleteSavedSku(event, sku) {
  event.preventDefault();
  event.stopPropagation();
  const spaceId = document.getElementById("space").value;
  if (!spaceId || !sku) return;
  if (!window.confirm(`确认从当前仓库的已保存列表删除 ${sku}？`)) return;
  const response = await fetch(`/api/sku-library?${environmentQuery()}&spaceId=${encodeURIComponent(spaceId)}&sku=${encodeURIComponent(sku)}`, { method: "DELETE" });
  const data = await response.json();
  if (!response.ok) return toast(data.message || "删除已保存SKU失败", true);
  warehouseSkuItems = Array.isArray(data.items) ? data.items : [];
  elements.skuOptions.innerHTML = warehouseSkuItems.map(item => `<option value="${escapeHtml(item.sku)}">${escapeHtml(item.sku)} · 默认 ${item.quantity} 件 · ¥${Number(item.price).toFixed(2)}</option>`).join("");
  elements.skuRows.querySelectorAll(".sku-row").forEach(renderSkuMenu);
  toast(`已从当前仓库删除 ${sku}`);
}

async function loadSkuLibrary() {
  const spaceId = document.getElementById("space").value;
  if (loadedSkuSpaceId !== null && loadedSkuSpaceId !== spaceId) {
    elements.skuRows.innerHTML = "";
    addSkuRow({ sku: "", quantity: 1, price: 10 });
  }
  loadedSkuSpaceId = spaceId;
  if (!spaceId) {
    warehouseSkuItems = [];
    elements.skuOptions.innerHTML = "";
    elements.skuRows.querySelectorAll(".sku-row").forEach(renderSkuMenu);
    updateRunAvailability();
    return;
  }
  const response = await fetch(`/api/sku-library?${environmentQuery()}&spaceId=${encodeURIComponent(spaceId)}`);
  const data = await response.json();
  warehouseSkuItems = Array.isArray(data.items) ? data.items : [];
  elements.skuOptions.innerHTML = warehouseSkuItems.map(item => `<option value="${escapeHtml(item.sku)}">${escapeHtml(item.sku)} · 默认 ${item.quantity} 件 · ¥${Number(item.price).toFixed(2)}</option>`).join("");
  elements.skuRows.querySelectorAll(".sku-row").forEach(renderSkuMenu);
}

async function saveSkuLibrary() {
  const response = await fetch(`/api/sku-library?${environmentQuery()}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ spaceId: document.getElementById("space").value, items: skuItems() }),
  });
  const data = await response.json();
  if (!response.ok) return toast(data.message || "SKU保存失败", true);
  await loadSkuLibrary();
  toast(`已保存 ${skuItems().length} 个SKU到当前仓库`);
}

function skuItems() {
  return [...elements.skuRows.querySelectorAll(".sku-row")].map(row => ({
    sku: row.querySelector(".sku-input").value.trim(),
    quantity: Number(row.querySelector(".qty-input").value),
    price: Number(row.querySelector(".price-input").value),
  }));
}

async function preflight() {
  elements.refreshButton.querySelector("svg")?.classList.add("spin");
  try {
    const response = await fetch(`/api/preflight?${environmentQuery()}`);
    const data = await response.json();
    if (data.environment) applyEnvironment(data.environment);
    hasStoredShangtongCredential = Boolean(data.shangtongCredentialReady);
    const labels = { credential: "商通凭据", cookie: "Cookie", importScript: "导入脚本", pushScript: "推送脚本" };
    const hiddenChecks = new Set(["dbConfig", "wmsDbConfig", ...(currentEnvironment.credentialPromptOnMissing ? ["credential", "cookie"] : [])]);
    const visibleChecks = data.checks.filter(item => !hiddenChecks.has(item.key));
    const shangtongSession = currentEnvironment.credentialPromptOnMissing
      ? `<span class="check-chip ${data.shangtongCredentialReady ? "ready" : ""}"><i data-lucide="${data.shangtongCredentialReady ? "check" : "key-round"}"></i>商通 ${data.shangtongCredentialReady ? "已认证" : "首次执行时认证"}</span>`
      : "";
    const wmsLabel = data.wmsTokenReady ? "已认证" : "自动登录失败";
    elements.checks.innerHTML = visibleChecks.map(item => `<span class="check-chip ${item.ready ? "ready" : "missing"}"><i data-lucide="${item.ready ? "check" : "x"}"></i>${escapeHtml(item.label || labels[item.key] || item.key)}</span>`).join("") + shangtongSession + `<span class="check-chip ${data.wmsTokenReady ? "ready" : "missing"}"><i data-lucide="${data.wmsTokenReady ? "check" : "key-round"}"></i>WMS ${wmsLabel}</span>`;
    const ready = visibleChecks.filter(item => item.ready).length + (data.shangtongCredentialReady ? 1 : 0) + (data.wmsTokenReady ? 1 : 0);
    elements.environmentTitle.textContent = currentEnvironment.executionEnabled
      ? (data.missingConfigMessage || data.wmsAuthError || `${ready}/${visibleChecks.length + (currentEnvironment.credentialPromptOnMissing ? 2 : 1)} 项配置就绪`)
      : (currentEnvironment.setupMessage || "环境准备中");
    icons();
  } catch (error) { elements.environmentTitle.textContent = "环境检查失败"; toast(error.message, true); }
}

async function loadShangtongOptions(preferred = {}) {
  if (!preferred || typeof preferred !== "object" || Array.isArray(preferred)) preferred = {};
  const store = document.getElementById("store");
  const space = document.getElementById("space");
  const logistics = document.getElementById("logistics");
  if (!currentEnvironment.executionEnabled) {
    const message = "待 Project2 数据库接入";
    [store, space, logistics].forEach(select => { select.innerHTML = `<option value="">${message}</option>`; select.disabled = true; });
    [elements.storeSearch, elements.warehouseSearch, elements.logisticsSearch].forEach(input => {
      input.value = "";
      delete input.dataset.selectedLabel;
    });
    [elements.storeMenu, elements.spaceMenu, elements.logisticsMenu].forEach(menu => {
      menu.innerHTML = '<span class="option-menu-empty">待接入</span>';
      menu.hidden = true;
    });
    [elements.favoriteStore, elements.favoriteWarehouse, elements.favoriteLogistics].forEach(button => {
      button.disabled = true;
      button.classList.remove("active");
      button.title = "当前环境待接入";
    });
    [elements.storeSource, elements.warehouseSource, elements.logisticsSource].forEach(source => { source.textContent = "待接入"; source.className = "data-source"; });
    warehouseSkuItems = [];
    elements.skuRows.querySelectorAll(".sku-row").forEach(renderSkuMenu);
    return;
  }
  const ensureSelectHasValue = (select, value) => {
    const id = String(value || "");
    if (!id) return;
    if (![...select.options].some(option => option.value === id)) {
      const option = document.createElement("option");
      option.value = id;
      select.appendChild(option);
    }
    select.value = id;
  };
  ensureSelectHasValue(store, preferred.storeId);
  ensureSelectHasValue(space, preferred.spaceId);
  ensureSelectHasValue(logistics, preferred.logisticsId);
  const manualSearch = [elements.storeSearch, elements.warehouseSearch, elements.logisticsSearch]
    .some(input => input.value.trim().length >= 1 && input.value !== input.dataset.selectedLabel);
  if (!manualSearch && !preferred.force && !preferred.storeId && !preferred.spaceId && !preferred.logisticsId) {
    optionSearchPending = false;
    applyFavoriteSnapshot();
    return;
  }
  const requestId = ++optionRequestId;
  optionRequestController?.abort();
  const controller = new AbortController();
  optionRequestController = controller;
  const timeoutId = setTimeout(() => controller.abort(), 20000);
  try {
    const retainedIds = (type, currentValue) => [...new Set([...favoriteIds(type), currentValue].filter(Boolean))];
    const params = new URLSearchParams({
      storeIds: retainedIds("store", store.value).join(","),
      warehouseIds: retainedIds("space", space.value).join(","),
      logisticsIds: retainedIds("logistics", logistics.value).join(","),
      storeSearch: elements.storeSearch.value === elements.storeSearch.dataset.selectedLabel ? "" : elements.storeSearch.value.trim(),
      warehouseSearch: elements.warehouseSearch.value === elements.warehouseSearch.dataset.selectedLabel ? "" : elements.warehouseSearch.value.trim(),
      logisticsSearch: elements.logisticsSearch.value === elements.logisticsSearch.dataset.selectedLabel ? "" : elements.logisticsSearch.value.trim(),
      location: document.getElementById("location").value,
      environment: environmentId(),
    });
    const response = await fetch(`/api/shangtong-options?${params}`, { signal: controller.signal });
    const data = await response.json();
    if (requestId !== optionRequestId) return;
    if (!response.ok) throw new Error(data.message || "商通选项读取失败");
    const previousStore = store.value;
    const previousSpace = space.value;
    const previousLogistics = logistics.value;
    shangtongStores = data.stores;
    shangtongWarehouses = data.warehouses;
    shangtongLogistics = data.logistics;
    rememberOptionSnapshot("store", data.stores);
    rememberOptionSnapshot("space", data.warehouses);
    rememberOptionSnapshot("logistics", data.logistics);
    renderFavoriteSelect("store", previousStore);
    renderFavoriteSelect("space", previousSpace);
    renderFavoriteSelect("logistics", previousLogistics);
    const sourceText = data.source === "live" ? "商通" : "缓存";
    elements.storeSource.textContent = `${sourceText} · ${data.stores.length} 项`;
    elements.warehouseSource.textContent = `${sourceText} · ${data.warehouses.length} 项`;
    elements.logisticsSource.textContent = `${sourceText} · ${data.logistics.length} 项`;
    elements.storeSource.className = `data-source ${data.source}`;
    elements.warehouseSource.className = `data-source ${data.source}`;
    elements.logisticsSource.className = `data-source ${data.source}`;
    await loadSkuLibrary();
    updateRunAvailability();
  } catch (error) {
    if (requestId !== optionRequestId) return;
    store.innerHTML = '<option>读取失败</option>'; space.innerHTML = '<option>读取失败</option>'; logistics.innerHTML = '<option>读取失败</option>';
    const reason = error.name === "AbortError" ? "商通选项读取超时（20 秒），请重新检查环境" : error.message;
    [elements.storeSource, elements.warehouseSource, elements.logisticsSource].forEach(source => {
      source.textContent = "失败";
      source.title = reason;
      source.setAttribute("aria-label", reason);
    });
    toast(reason, true);
  } finally {
    clearTimeout(timeoutId);
    if (optionRequestController === controller) optionRequestController = null;
    if (requestId === optionRequestId) optionSearchPending = false;
  }
}

function queueOptionSearch() {
  clearTimeout(optionSearchTimer);
  optionSearchPending = true;
  optionSearchTimer = setTimeout(loadShangtongOptions, 120);
}

async function warmShangtongOptions() {
  try {
    const params = new URLSearchParams({
      location: document.getElementById("location").value,
      environment: environmentId(),
    });
    await fetch(`/api/shangtong-options?${params}`);
  } catch {}
}

function setupOptionCombobox(type) {
  const select = document.getElementById(type);
  const input = type === "store" ? elements.storeSearch : type === "space" ? elements.warehouseSearch : elements.logisticsSearch;
  const menu = type === "store" ? elements.storeMenu : type === "space" ? elements.spaceMenu : elements.logisticsMenu;
  const toggle = input.parentElement.querySelector(".option-menu-toggle");
  input.addEventListener("focus", () => {
    menu.hidden = false;
    if (input.value && input.value === input.dataset.selectedLabel) input.select();
  });
  input.addEventListener("input", () => {
    if (input.value !== input.dataset.selectedLabel) {
      delete input.dataset.selectedLabel;
      if (select.value) {
        select.value = "";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
    menu.hidden = false;
    renderFavoriteSelect(type, select.value);
    queueOptionSearch();
    updateFavoriteButton(type);
    updateRunAvailability();
  });
  toggle.addEventListener("click", event => {
    event.stopPropagation();
    document.querySelectorAll(".option-menu").forEach(item => { if (item !== menu) item.hidden = true; });
    menu.hidden = !menu.hidden;
    if (!menu.hidden) input.focus();
  });
}

async function changeLocation() {
  const location = document.getElementById("location").value;
  elements.storeSearch.value = "";
  elements.warehouseSearch.value = "";
  elements.logisticsSearch.value = "";
  delete elements.storeSearch.dataset.selectedLabel;
  delete elements.warehouseSearch.dataset.selectedLabel;
  delete elements.logisticsSearch.dataset.selectedLabel;
  elements.globalConfirm.checked = false;
  elements.globalConfirmLabel.textContent = `确认运行${location === "Guangzhou" ? "广州" : "泉州"}全局推送任务`;
  shangtongStores = [];
  shangtongWarehouses = [];
  shangtongLogistics = [];
  document.getElementById("store").innerHTML = '<option value="">正在读取当前区域店铺</option>';
  document.getElementById("space").innerHTML = '<option value="">正在读取当前区域仓库</option>';
  document.getElementById("logistics").innerHTML = '<option value="">正在读取当前区域物流方式</option>';
  document.getElementById("store").disabled = true;
  document.getElementById("space").disabled = true;
  document.getElementById("logistics").disabled = true;
  updateRunAvailability();
  await loadShangtongOptions();
  updateRunAvailability();
}

async function refillHistoryInput(record) {
  if (executionRunning) return toast("请等待当前任务结束后再回填", true);
  const input = record?.input;
  if (!input) return toast("这条记录没有可回填的参数", true);
  document.getElementById("orderNo").value = "";
  const orderCount = Number(input.orderCount);
  document.getElementById("orderCount").value = Number.isInteger(orderCount) && orderCount >= 1 ? orderCount : 1;
  if (input.location) document.getElementById("location").value = input.location;
  elements.globalConfirm.checked = false;
  elements.globalConfirmLabel.textContent = `确认运行${document.getElementById("location").value === "Guangzhou" ? "广州" : "泉州"}全局推送任务`;
  elements.storeSearch.value = "";
  elements.warehouseSearch.value = "";
  elements.logisticsSearch.value = "";
  delete elements.storeSearch.dataset.selectedLabel;
  delete elements.warehouseSearch.dataset.selectedLabel;
  delete elements.logisticsSearch.dataset.selectedLabel;
  await loadShangtongOptions({
    storeId: input.storeId,
    spaceId: input.spaceId,
    logisticsId: input.logistics,
    force: true,
  });
  if (input.storeId) selectCombinedOption("store", String(input.storeId));
  if (input.spaceId) selectCombinedOption("space", String(input.spaceId));
  if (input.logistics) selectCombinedOption("logistics", String(input.logistics));
  else if (input.logisticsName) elements.logisticsSearch.value = input.logisticsName;
  elements.skuRows.innerHTML = "";
  const items = Array.isArray(input.items) && input.items.length ? input.items : [{ sku: "", quantity: 1, price: 10 }];
  items.forEach(item => addSkuRow({
    sku: item.sku || "",
    quantity: Number.isInteger(Number(item.quantity)) && Number(item.quantity) >= 1 ? Number(item.quantity) : 1,
    price: Number(item.price) > 0 ? Number(item.price) : 10,
  }));
  updateRunAvailability();
  document.querySelector(".form-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
  toast("已回填订单参数");
}

function formData() {
  return {
    mode: "real",
    orderNo: document.getElementById("orderNo").value.trim(),
    orderCount: Number(document.getElementById("orderCount").value),
    storeId: document.getElementById("store").value,
    spaceId: document.getElementById("space").value,
    items: skuItems(),
    location: document.getElementById("location").value,
    logistics: document.getElementById("logistics").value,
    logisticsName: elements.logisticsSearch.value.trim(),
    steps: selectedSteps(),
    globalJobConfirmed: elements.globalConfirm.checked,
    environment: environmentId(),
  };
}

function missingOrderFields() {
  const missing = [];
  const orderCount = Number(document.getElementById("orderCount").value);
  if (!Number.isInteger(orderCount) || orderCount < 1 || orderCount > 20) missing.push("生成单数");
  if (!document.getElementById("store").value) missing.push("店铺");
  if (!document.getElementById("space").value) missing.push("商通仓库");
  if (!document.getElementById("location").value) missing.push("目标区域");
  if (!document.getElementById("logistics").value) missing.push("物流方式");
  const items = skuItems();
  if (!items.length || items.some(item => !item.sku || !Number.isInteger(item.quantity) || item.quantity < 1 || !Number.isFinite(item.price) || item.price <= 0)) missing.push("商品明细");
  return missing;
}

function updateRunAvailability() {
  const missing = missingOrderFields();
  const unavailable = !currentEnvironment.executionEnabled;
  elements.runButton.disabled = executionRunning || unavailable || missing.length > 0;
  elements.runButton.title = unavailable ? (currentEnvironment.setupMessage || "当前环境尚未接入执行链路") : (missing.length ? `请先填写：${missing.join("、")}` : "开始执行所选流程");
}

function renderJob(job) {
  elements.executionState.textContent = job.status === "running" ? "执行中" : job.status === "success" ? "执行完成" : "执行失败";
  elements.executionState.className = `execution-state ${job.status}`;
  elements.timeline.innerHTML = job.progress.map(item => `<div class="timeline-item ${item.status}"><span class="timeline-mark">${item.status === "success" ? '<i data-lucide="check"></i>' : item.status === "running" ? '<i data-lucide="loader-circle"></i>' : item.status === "failed" ? '<i data-lucide="x"></i>' : ""}</span><div><div class="timeline-label">${item.label}</div><div class="timeline-detail">${escapeHtml(item.detail || (item.status === "running" ? "正在处理" : "等待前置步骤"))}</div></div><span class="timeline-status">${item.status === "success" ? "完成" : item.status === "running" ? "进行中" : item.status === "failed" ? "失败" : "未执行"}</span></div>`).join("");
  elements.logOutput.innerHTML = job.logs.map(log => `<span class="${log.level === "success" ? "log-success" : ""}">[${new Date(log.at).toLocaleTimeString("zh-CN", { hour12: false })}] ${log.message}</span>`).join("\n");
  elements.logOutput.scrollTop = elements.logOutput.scrollHeight;
  if (job.result) renderResult(job.result);
  icons();
}

function renderResult(result) {
    const labels = { orderCount: "生成单数", skuCount: "每单SKU" };
    const listLabels = { orderNos: "商通订单号", wmsOrderNos: "WMS出库单", waveIds: "波次ID", pickingTaskIds: "拣货任务", shipmentBoxCodes: "装箱箱号" };
    elements.resultStrip.hidden = false;
    const legacyKeys = { orderNos: "orderNo", wmsOrderNos: "wmsOrderNo", waveIds: "waveId", pickingTaskIds: "pickingTaskId", shipmentBoxCodes: "shipmentBoxCode" };
    const summary = [
      ["orderCount", result.orderCount || `${result.orderNos?.length || 1} 单`],
      ["skuCount", result.skuCount || "1 种/单"],
    ];
    const lists = Object.entries(listLabels).map(([key, label]) => {
      const current = result[key];
      const legacy = result[legacyKeys[key]];
      return { key, label, values: Array.isArray(current) ? current : (current ? [current] : legacy ? [legacy] : []) };
    }).filter((list, index) => index === 0 || list.values.length);
    const rowCount = Math.max(0, ...lists.map(list => list.values.length));
    const renderSkuCell = skuItems => {
      if (!skuItems.length) return "-";
      return `<div class="result-skus">${skuItems.map(item => {
        const preMatch = item.preMatchQty;
        const preMatchHtml = preMatch == null ? "" : `<em class="prematch-qty${Number(preMatch) === 0 ? " prematch-zero" : ""}">预配${Number(preMatch)}</em>`;
        return `<span><code>${escapeHtml(item.sku)}</code>${preMatchHtml}<b>× ${item.quantity}</b></span>`;
      }).join("")}</div>`;
    };
    const rows = Array.from({ length: rowCount }, (_, index) => {
      const skuItems = Array.isArray(result.orderSkuItems?.[index]) ? result.orderSkuItems[index] : (Array.isArray(result.skuItems) ? result.skuItems : []);
      return `<tr><td>${index + 1}</td><td><code>${lists[0].values[index] || "-"}</code></td><td>${renderSkuCell(skuItems)}</td>${lists.slice(1).map(list => `<td><code>${list.values[index] || "-"}</code></td>`).join("")}</tr>`;
    }).join("");
    const copyButton = (key, label) => `<button type="button" class="copy-column" data-copy-key="${key}" title="复制${label}整列" aria-label="复制${label}整列"><i data-lucide="copy"></i></button>`;
    elements.resultStrip.innerHTML = `<div class="result-grid">${summary.map(([key, value]) => `<div class="result-item"><span>${labels[key]}</span><strong>${value}</strong></div>`).join("")}</div><div class="batch-result-table"><table><thead><tr><th>#</th><th><span class="column-heading">${lists[0].label}${copyButton(lists[0].key, lists[0].label)}</span></th><th>SKU明细</th>${lists.slice(1).map(list => `<th>${list.label}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>`;
    const copyValues = { [lists[0].key]: lists[0].values.map(String) };
    elements.resultStrip.querySelectorAll(".copy-column").forEach(button => button.addEventListener("click", async () => {
      const values = (copyValues[button.dataset.copyKey] || []).filter(value => value && value !== "-");
      if (!values.length) return toast("该列没有可复制的数据", true);
      try { await navigator.clipboard.writeText(values.join("\n")); toast(`已复制 ${values.length} 行`); }
      catch { toast("浏览器未允许访问剪贴板", true); }
    }));
    icons();
}

async function loadHistory(page = historyPage) {
  const response = await fetch(`/api/history?page=${page}&${environmentQuery()}&q=${encodeURIComponent(elements.historySearch?.value.trim() || "")}`);
  const data = await response.json();
  historyPage = Math.min(data.page, data.totalPages);
  historyRecords = data.records;
  elements.historyTotal.textContent = `共 ${data.total} 条`;
  elements.pageInfo.textContent = `${historyPage} / ${data.totalPages}`;
  elements.prevPage.disabled = historyPage <= 1;
  elements.nextPage.disabled = historyPage >= data.totalPages;
  elements.historyBody.innerHTML = data.records.length ? data.records.map(record => {
    const firstOrder = record.result?.orderNos?.[0] || record.result?.orderNo || "-";
    const failed = record.status === "failed";
    const canRetry = failed && ["wave", "picking", "scan", "packing", "verify"].includes(record.failedStep) && record.result?.wmsOrders?.length;
    return `<tr><td>${new Date(record.completedAt || record.createdAt).toLocaleString("zh-CN", { hour12: false })}</td><td>${record.input?.orderCount || 1} 单</td><td>${record.input?.items?.length || 1} 种</td><td><code>${firstOrder}</code></td><td><span class="history-status ${failed ? "failed" : "success"}" title="${escapeHtml(record.failureReason || "")}">${failed ? "失败" : "成功"}</span></td><td><div class="row-actions">${record.input ? `<button class="icon-button small light refill-history" data-id="${record.id}" title="回填订单参数"><i data-lucide="clipboard-paste"></i></button>` : ""}${record.result ? `<button class="icon-button small light view-history" data-id="${record.id}" title="查看结果"><i data-lucide="eye"></i></button>` : ""}${canRetry ? `<button class="icon-button small light retry-history" data-id="${record.id}" title="从失败步骤继续"><i data-lucide="rotate-cw"></i></button>` : ""}<button class="icon-button small light delete-history" data-id="${record.id}" title="删除记录"><i data-lucide="trash-2"></i></button></div></td></tr>`;
  }).join("") : `<tr><td colspan="6" class="history-empty">${elements.historySearch?.value.trim() ? "未找到匹配记录" : "暂无运行记录"}</td></tr>`;
  document.querySelectorAll(".refill-history").forEach(button => button.addEventListener("click", () => {
    const record = historyRecords.find(item => item.id === button.dataset.id);
    refillHistoryInput(record);
  }));
  document.querySelectorAll(".view-history").forEach(button => button.addEventListener("click", () => {
    const record = historyRecords.find(item => item.id === button.dataset.id);
    if (record?.result) { renderResult({ ...record.result, skuItems: record.result.skuItems || record.input?.items || [] }); elements.resultStrip.scrollIntoView({ behavior: "smooth", block: "start" }); }
  }));
  document.querySelectorAll(".delete-history").forEach(button => button.addEventListener("click", async () => {
    if (!window.confirm("确认删除这条本机运行记录？")) return;
    const response = await fetch(`/api/history/${button.dataset.id}`, { method: "DELETE" });
    if (!response.ok) return toast("删除失败", true);
    toast("运行记录已删除"); await loadHistory(historyPage);
  }));
  document.querySelectorAll(".retry-history").forEach(button => button.addEventListener("click", async () => {
    if (executionRunning) return toast("已有任务正在执行", true);
    if (!window.confirm("将读取真实状态并从失败步骤继续，已完成步骤不会重复。是否继续？")) return;
    const response = await fetch(`/api/history/${button.dataset.id}/retry?${environmentQuery()}`, { method: "POST" });
    const data = await response.json();
    if (!response.ok) return toast(data.message || "续跑失败", true);
    rememberActiveJob(data.id);
    markExecutionRunning("续跑中");
    poll(data.id);
  }));
  icons();
}

async function poll(id) {
  clearTimeout(pollTimer);
  rememberActiveJob(id);
  try {
    const response = await fetch(`/api/jobs/${id}`);
    if (response.status === 404) {
      forgetActiveJob(id);
      markExecutionIdle();
      return;
    }
    if (!response.ok) {
      pollTimer = setTimeout(() => poll(id), 1000);
      return;
    }
    const job = await response.json();
    if (!job?.status) {
      pollTimer = setTimeout(() => poll(id), 1000);
      return;
    }
    renderJob(job);
    if (job.status === "running") {
      markExecutionRunning("执行中");
      pollTimer = setTimeout(() => poll(id), 350);
      return;
    }
    forgetActiveJob(id);
    markExecutionIdle();
    if (job.status === "success") await loadHistory(1);
    toast(job.status === "success" ? "所选流程执行完成" : "流程执行失败", job.status !== "success");
  } catch {
    pollTimer = setTimeout(() => poll(id), 1000);
  }
}

async function resumeActiveJob() {
  let id = storedActiveJobId();
  if (!id) {
    try {
      const response = await fetch("/api/jobs");
      if (response.ok) {
        const data = await response.json();
        id = (Array.isArray(data.jobs) ? data.jobs : []).find(job => job.status === "running")?.id || "";
      }
    } catch {}
  }
  if (!id) return false;
  try {
    const response = await fetch(`/api/jobs/${id}`);
    if (!response.ok) {
      forgetActiveJob(id);
      return false;
    }
    const job = await response.json();
    if (job.status === "running") {
      renderJob(job);
      markExecutionRunning("执行中");
      poll(id);
      return true;
    }
    if (job.result) renderJob(job);
    forgetActiveJob(id);
    return false;
  } catch {
    return false;
  }
}

async function startExecution(event) {
  event?.preventDefault();
  event?.stopPropagation();
  try {
    elements.runButton.innerHTML = '<i data-lucide="loader-circle"></i><span>正在校验</span>';
    icons();
    const missing = missingOrderFields();
    if (missing.length) { resetRunButton(); return toast(`请先填写：${missing.join("、")}`, true); }
    // Saved credentials are verified by the API. Asking before the first request
    // races the preflight refresh and can silently cancel an otherwise valid run.
    let auth = null;
    executionRunning = true; updateRunAvailability(); elements.runButton.innerHTML = '<i data-lucide="loader-circle"></i><span>正在启动</span>'; icons();
    elements.resultStrip.hidden = true;
    const input = formData();
    if (auth) input.auth = auth;
    let response = await fetch(`/api/run?${environmentQuery()}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
    let data = await response.json();
    if (response.status === 401 && data.code === "SHANGTONG_LOGIN_REQUIRED" && !auth && currentEnvironment.credentialPromptOnMissing) {
      auth = await requestProject2Credentials();
      if (!auth) {
        executionRunning = false;
        updateRunAvailability();
        resetRunButton();
        return;
      }
      input.auth = auth;
      response = await fetch(`/api/run?${environmentQuery()}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
      data = await response.json();
    }
    if (response.status === 409 && data.code === "JOB_RUNNING" && data.id) {
      markExecutionRunning("执行中");
      poll(data.id);
      return;
    }
    if (!response.ok) throw new Error(data.message || "启动失败");
    if (currentEnvironment.credentialPromptOnMissing && auth) hasStoredShangtongCredential = true;
    rememberActiveJob(data.id);
    markExecutionRunning("执行中");
    poll(data.id);
  } catch (error) { executionRunning = false; updateRunAvailability(); resetRunButton(); toast(error.message, true); }
}

// Assign directly to the actual button as a resilient entry point. The page has
// no enclosing form, so this avoids any browser default-submit interference.
window.startExecution = startExecution;

// The button contains an icon element, and some embedded browser sessions do
// not reliably dispatch its click handler. Capture the pointer at document
// level so a click anywhere inside the command reaches the same workflow.
document.addEventListener("pointerup", event => {
  if (!event.target.closest("#runButton") || executionRunning) return;
  startExecution(event);
}, true);

window.addEventListener("error", event => {
  const message = event.error?.message || event.message;
  if (message) toast(`页面执行错误：${message}`, true);
});

window.addEventListener("unhandledrejection", event => {
  const message = event.reason?.message || String(event.reason || "未知错误");
  toast(`页面执行错误：${message}`, true);
});

elements.selectAll.addEventListener("click", () => { const inputs = [...document.querySelectorAll("[data-step]")]; const all = inputs.every(item => item.checked); inputs.forEach(item => item.checked = !all); elements.selectAll.textContent = all ? "全部选择" : "取消全选"; updateRisk(); });
elements.refreshButton.addEventListener("click", preflight);
elements.clearLog.addEventListener("click", () => elements.logOutput.textContent = "等待任务开始...");
elements.addSku.addEventListener("click", () => addSkuRow());
elements.saveSkuLibrary.addEventListener("click", saveSkuLibrary);
document.getElementById("space").addEventListener("change", loadSkuLibrary);
document.getElementById("store").addEventListener("change", () => updateFavoriteButton("store"));
document.getElementById("space").addEventListener("change", () => updateFavoriteButton("space"));
document.getElementById("logistics").addEventListener("change", () => updateFavoriteButton("logistics"));
elements.favoriteStore.addEventListener("click", () => toggleFavorite("store"));
elements.favoriteWarehouse.addEventListener("click", () => toggleFavorite("space"));
elements.favoriteLogistics.addEventListener("click", () => toggleFavorite("logistics"));
document.getElementById("location").addEventListener("change", changeLocation);
elements.environmentSelect.addEventListener("change", async () => {
  const selected = availableEnvironments.find(item => item.id === elements.environmentSelect.value);
  if (!selected || executionRunning) return;
  localStorage.setItem("shangtong-tool-environment", selected.id);
  clearProject2Credentials();
  applyEnvironment(selected);
  elements.storeSearch.value = "";
  elements.warehouseSearch.value = "";
  elements.logisticsSearch.value = "";
  [elements.storeSearch, elements.warehouseSearch, elements.logisticsSearch].forEach(input => delete input.dataset.selectedLabel);
  loadedSkuSpaceId = null;
  await Promise.all([preflight(), changeLocation(), loadHistory(1)]);
  toast(selected.executionEnabled ? `已切换到${selected.label}` : `${selected.label}配置待接入`);
});
setupOptionCombobox("store");
setupOptionCombobox("space");
setupOptionCombobox("logistics");
document.addEventListener("click", event => {
  if (!event.target.closest(".sku-combobox")) document.querySelectorAll(".sku-menu").forEach(menu => menu.hidden = true);
  if (!event.target.closest(".option-combobox")) document.querySelectorAll(".option-menu").forEach(menu => menu.hidden = true);
});
document.querySelector(".form-panel").addEventListener("input", updateRunAvailability);
document.querySelector(".form-panel").addEventListener("change", updateRunAvailability);
elements.prevPage.addEventListener("click", () => loadHistory(historyPage - 1));
elements.nextPage.addEventListener("click", () => loadHistory(historyPage + 1));
elements.historySearch.addEventListener("input", () => {
  clearTimeout(historySearchTimer);
  historySearchTimer = setTimeout(() => loadHistory(1), 200);
});
elements.historySearch.addEventListener("keydown", event => {
  if (event.key === "Enter") {
    event.preventDefault();
    clearTimeout(historySearchTimer);
    loadHistory(1);
  }
});
async function initialize() {
  try { await loadEnvironments(); }
  catch (error) { toast(error.message, true); }
  addSkuRow({ sku: "LC000015-9-M", quantity: 1, price: 10 });
  renderFlow();
  await Promise.all([preflight(), loadHistory(), loadShangtongOptions()]);
  updateRunAvailability();
  icons();
  void warmShangtongOptions();
  await resumeActiveJob();
}

initialize();
