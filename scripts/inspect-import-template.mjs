import { FileBlob, SpreadsheetFile } from "@oai/artifact-tool";

const templatePath = process.argv[2];
if (!templatePath) throw new Error("Template path is required.");

const input = await FileBlob.load(templatePath);
const workbook = await SpreadsheetFile.importXlsx(input);
const inspection = await workbook.inspect({
  kind: "workbook,sheet,table,region",
  maxChars: 12000,
  tableMaxRows: 12,
  tableMaxCols: 30,
  tableMaxCellChars: 120,
});
process.stdout.write(inspection.ndjson);
