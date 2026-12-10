import fs from "node:fs/promises";
import { SpreadsheetFile, Workbook } from "@oai/artifact-tool";

const [inputPath, outputPath, previewPath] = process.argv.slice(2);
if (!inputPath || !outputPath) throw new Error("Input JSON and output workbook paths are required.");

const input = JSON.parse(await fs.readFile(inputPath, "utf8"));
const headers = [
  "订单号", "顾客姓名", "手机", "电话", "国家", "省", "市", "区", "地址",
  "卖家备注", "快递公司", "邮费", "邮编", "规格编码", "商品数量", "商品单价", "买家昵称",
];
const rows = input.orders.flatMap(order => input.items.map(item => [
  order,
  "tes11",
  "13666092401",
  "",
  "United States",
  "Illinois",
  "Athens",
  "",
  "23065 Grist Mill Lane",
  "",
  input.logisticsName,
  0,
  "60129",
  item.sku,
  item.quantity,
  item.price,
  "自动化测试",
]));

const workbook = Workbook.create();
const sheet = workbook.worksheets.add("订单导入");
sheet.getRangeByIndexes(0, 0, rows.length + 1, headers.length).values = [headers, ...rows];
sheet.getRangeByIndexes(0, 0, 1, headers.length).format = {
  fill: "#D9EAD3",
  font: { bold: true, color: "#173E2A" },
  wrapText: true,
};
sheet.getRangeByIndexes(0, 0, rows.length + 1, headers.length).format.borders = {
  preset: "all",
  style: "thin",
  color: "#C7D2CE",
};
sheet.getRangeByIndexes(1, 14, rows.length, 1).format.numberFormat = "0";
sheet.getRangeByIndexes(1, 15, rows.length, 1).format.numberFormat = "0.00";
sheet.getUsedRange().format.autofitColumns();
sheet.getRange("A:Q").format.rowHeight = 22;
sheet.freezePanes.freezeRows(1);

const inspection = await workbook.inspect({
  kind: "table",
  sheetId: "订单导入",
  range: `A1:Q${rows.length + 1}`,
  include: "values,formulas",
  tableMaxRows: Math.min(rows.length + 1, 25),
  tableMaxCols: 17,
  maxChars: 12000,
});
const errors = await workbook.inspect({
  kind: "match",
  searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A",
  options: { useRegex: true, maxResults: 100 },
  summary: "import workbook formula error scan",
});
if (previewPath) {
  const preview = await workbook.render({ sheetName: "订单导入", range: `A1:Q${rows.length + 1}`, scale: 1 });
  await fs.writeFile(previewPath, new Uint8Array(await preview.arrayBuffer()));
}
const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(outputPath);
process.stdout.write(JSON.stringify({ rows: rows.length, inspection: inspection.ndjson, errors: errors.ndjson }));
