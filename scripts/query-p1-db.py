import argparse
import json
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "vendor"))
import pymysql


ALLOWED_START = re.compile(r"^\s*(SELECT|SHOW|DESCRIBE|DESC|EXPLAIN|WITH)\b", re.I)
FORBIDDEN = re.compile(
    r"\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP|CREATE|TRUNCATE|RENAME|GRANT|REVOKE|CALL|DO|HANDLER|LOAD|LOCK|UNLOCK|SET)\b"
    r"|\bINTO\s+(OUTFILE|DUMPFILE)\b|\b(LOAD_FILE|SLEEP|BENCHMARK)\s*\(",
    re.I,
)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--database")
    parser.add_argument("--sql", required=True)
    parser.add_argument("--param", action="append", default=[])
    parser.add_argument("--limit", type=int, default=200)
    args = parser.parse_args()

    sql = args.sql.strip().rstrip(";").strip()
    if not ALLOWED_START.match(sql) or FORBIDDEN.search(sql) or ";" in sql or "--" in sql or "/*" in sql:
        raise ValueError("Only one read-only SQL statement is allowed.")
    if not 1 <= args.limit <= 1000:
        raise ValueError("--limit must be between 1 and 1000.")

    connection = pymysql.connect(
        host=os.environ["P1_DB_HOST"],
        port=int(os.environ.get("P1_DB_PORT", "3306")),
        user=os.environ["P1_DB_USER"],
        password=os.environ["P1_DB_PASSWORD"],
        database=args.database,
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
            cursor.execute(sql, args.param)
            rows = cursor.fetchmany(args.limit + 1)
            for row in rows[: args.limit]:
                print(json.dumps(row, ensure_ascii=False, default=str))
            print(json.dumps({"row_count": min(len(rows), args.limit), "truncated": len(rows) > args.limit}))
    finally:
        connection.rollback()
        connection.close()


if __name__ == "__main__":
    main()
