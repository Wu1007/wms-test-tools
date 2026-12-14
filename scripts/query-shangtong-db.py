import argparse
import json
import os
import re
import sys
from pathlib import Path

import pymssql

ALLOWED_START = re.compile(r"^\s*(SELECT|WITH)\b", re.I)
FORBIDDEN = re.compile(
    r"\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP|CREATE|TRUNCATE|EXEC|EXECUTE|MERGE|GRANT|REVOKE)\b",
    re.I,
)


def validate_sql(sql):
    stripped = sql.strip().rstrip(";").strip()
    if not ALLOWED_START.match(stripped) or FORBIDDEN.search(stripped) or ";" in stripped:
        raise ValueError("Only one read-only SELECT statement is allowed.")
    return stripped


def parse_server(value):
    text = str(value or "").strip()
    if "," in text:
        host, port = text.split(",", 1)
        return host.strip(), int(port.strip() or "1433")
    if ":" in text:
        host, port = text.rsplit(":", 1)
        return host.strip(), int(port.strip() or "1433")
    return text, 1433


def main():
    parser = argparse.ArgumentParser(description="Run one read-only query against ShangTong SQL Server.")
    parser.add_argument("--sql", required=True)
    parser.add_argument("--params", default="[]")
    parser.add_argument("--config", default=os.environ.get("SHANGTONG_DB_CONFIG", ""))
    args = parser.parse_args()
    config_path = Path(args.config)
    if not config_path.is_file():
        raise ValueError("SHANGTONG_DB_CONFIG is missing or does not point to a JSON config file.")
    params = json.loads(args.params)
    if not isinstance(params, list):
        raise ValueError("--params must be a JSON array.")
    sql = re.sub(r"@p\d+", "%s", validate_sql(args.sql))
    config = json.loads(config_path.read_text(encoding="utf-8"))
    host, port = parse_server(config["server"])
    conn = pymssql.connect(
        server=host,
        port=port,
        user=config["user"],
        password=config["password"],
        database=config["database"],
        login_timeout=8,
        timeout=30,
        charset="utf8",
    )
    try:
        cursor = conn.cursor(as_dict=True)
        cursor.execute(sql, tuple(params))
        rows = cursor.fetchall() or []
        print(json.dumps({"rows": rows}, ensure_ascii=False, default=str))
    finally:
        conn.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({"toolError": str(error)}), file=sys.stderr)
        sys.exit(1)
