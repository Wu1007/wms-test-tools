import json
import sys
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter


def main(input_path: str, output_path: str) -> None:
    payload = json.loads(Path(input_path).read_text(encoding="utf-8"))
    headers = [
        "订单号", "顾客姓名", "手机", "电话", "国家", "省", "市", "区", "地址",
        "卖家备注", "快递公司", "邮费", "邮编", "规格编码", "商品数量", "商品单价", "买家昵称",
    ]
    rows = []
    for order_no in payload["orders"]:
        for item in payload["items"]:
            rows.append([
                order_no, "tes11", "13666092401", "", "United States", "Illinois", "Athens", "", "23065 Grist Mill Lane",
                "", payload["logisticsName"], 0, "60129", item["sku"], item["quantity"], item["price"], "自动化测试",
            ])

    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "订单导入"
    sheet.append(headers)
    for row in rows:
        sheet.append(row)

    header_fill = PatternFill("solid", fgColor="D9EAD3")
    thin = Side(style="thin", color="C7D2CE")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    for row in sheet.iter_rows(min_row=1, max_row=len(rows) + 1, min_col=1, max_col=len(headers)):
        for cell in row:
            cell.border = border
            cell.alignment = Alignment(vertical="center", wrap_text=True)
    for cell in sheet[1]:
        cell.fill = header_fill
        cell.font = Font(bold=True, color="173E2A")
    for row_index in range(2, len(rows) + 2):
        sheet.cell(row_index, 15).number_format = "0"
        sheet.cell(row_index, 16).number_format = "0.00"
        sheet.row_dimensions[row_index].height = 22
    sheet.row_dimensions[1].height = 22
    for column in range(1, len(headers) + 1):
        sheet.column_dimensions[get_column_letter(column)].width = min(28, max(12, len(headers[column - 1]) * 2 + 4))
    sheet.freeze_panes = "A2"
    Path(output_path).parent.mkdir(parents=True, exist_ok=True)
    workbook.save(output_path)
    print(json.dumps({"rows": len(rows), "output": output_path}, ensure_ascii=False))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: build-import-workbook.py INPUT_JSON OUTPUT_XLSX")
    main(sys.argv[1], sys.argv[2])
