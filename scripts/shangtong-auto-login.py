import argparse
import json
import os
import sys

root = os.environ.get("SHANGTONG_FLASK_ROOT", "").strip()
if not root:
    sys.stderr.write("SHANGTONG_FLASK_ROOT is not set\n")
    sys.exit(2)
sys.path.insert(0, root)
os.chdir(root)

from common.Setup import Setup

parser = argparse.ArgumentParser()
parser.add_argument("--env", default="test")
parser.add_argument("--location", default="QUANZHOU")
args = parser.parse_args()
headers = Setup().slogin(env=args.env, location=args.location) or {}
cookie = headers.get("Cookie") or headers.get("cookie") or ""
if not cookie:
    raise SystemExit("shangtong auto login returned empty cookie")
print(json.dumps({"cookie": cookie}, ensure_ascii=False))
