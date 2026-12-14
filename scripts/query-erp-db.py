import argparse
import json
import os
import re
import sys
from pathlib import Path

# On Linux servers prefer distro pymysql (often 1.0.x on Python 3.6).
# Windows keeps the vendored copy unless already importable.
if os.environ.get("SHANGTONG_FORCE_VENDOR_PYMYSQL") == "1" or sys.platform.startswith("win"):
    sys.path.insert(0, str(Path(__file__).resolve().parent / "vendor"))
try:
    import pymysql
except ImportError:
    sys.path.insert(0, str(Path(__file__).resolve().parent / "vendor"))
    import pymysql


ALLOWED_START = re.compile(r"^\s*(SELECT|SHOW|DESCRIBE|DESC|EXPLAIN|WITH)\b", re.I)
FORBIDDEN = re.compile(
    r"\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP|CREATE|TRUNCATE|RENAME|GRANT|REVOKE|CALL|DO|HANDLER|LOAD|LOCK|UNLOCK|SET)\b"
    r"|\bINTO\s+(OUTFILE|DUMPFILE)\b|\b(LOAD_FILE|SLEEP|BENCHMARK)\s*\(",
    re.I,
)


def parse_args():
    parser = argparse.ArgumentParser(description="Run one read-only query against ERP/WMS MySQL.")
    parser.add_argument("--database", help="Database name, such as nsy_wms.")
    parser.add_argument("--sql", required=True, help="One parameterized read-only SQL statement.")
    parser.add_argument("--params", default="[]", help="JSON array of parameter values.")
    parser.add_argument("--param", action="append", help="One string parameter; repeat as needed.")
    parser.add_argument("--limit", type=int, default=200, help="Maximum rows printed (1-1000).")
    return parser.parse_args()


def validate_sql(sql):
    stripped = sql.strip().rstrip(";").strip()
    if not ALLOWED_START.match(stripped) or FORBIDDEN.search(stripped):
        raise ValueError("Only read-only SELECT/SHOW/DESCRIBE/DESC/EXPLAIN/WITH SQL is allowed.")
    if ";" in stripped or "--" in stripped or "/*" in stripped or "*/" in stripped:
        raise ValueError("Multiple statements and SQL comments are not allowed.")
    return stripped


def main():
    args = parse_args()
    if not 1 <= args.limit <= 1000:
        raise ValueError("--limit must be between 1 and 1000.")
    params = args.param if args.param is not None else json.loads(args.params)
    if not isinstance(params, list):
        raise ValueError("--params must be a JSON array.")

    config_path = Path(os.environ.get("TEST_ERP_DB_CONFIG") or os.environ.get("WMS_DB_CONFIG") or "")
    if not config_path.is_file():
        raise ValueError("TEST_ERP_DB_CONFIG is missing or does not point to a JSON config file.")

    sql = validate_sql(args.sql)
    config = json.loads(config_path.read_text(encoding="utf-8"))
    database = args.database or config.get("default_database") or None
    connection = pymysql.connect(
        host=config["host"],
        port=int(config.get("port", 3306)),
        user=config["user"],
        password=config["password"],
        database=database,
        charset="utf8mb4",
        cursorclass=pymysql.cursors.DictCursor,
        connect_timeout=8,
        read_timeout=30,
        write_timeout=5,
        autocommit=False,
    )
    try:
        with connection.cursor() as cursor:
            cursor.execute("SET SESSION TRANSACTION READ ONLY")
            cursor.execute("SET SESSION MAX_EXECUTION_TIME=20000")
            cursor.execute(sql, params)
            rows = cursor.fetchmany(args.limit + 1)
            for row in rows[: args.limit]:
                print(json.dumps(row, ensure_ascii=False, default=str))
            print(json.dumps({"row_count": min(len(rows), args.limit), "truncated": len(rows) > args.limit}))
    finally:
        connection.rollback()
        connection.close()


if __name__ == "__main__":
    main()
