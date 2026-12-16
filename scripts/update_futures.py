"""Build unadjusted near-month TX daily candles from FinMind session reports."""

import json
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlencode

output = Path(__file__).resolve().parents[1] / "dist/data/tx_daily.json"
taipei = timezone(timedelta(hours=8))
today = datetime.now(taipei).date()
query = urlencode(dict(dataset="TaiwanFuturesDaily", data_id="TX",
                       start_date=today - timedelta(days=365), end_date=today))
payload = json.loads(subprocess.check_output([
    "curl", "--fail", "--silent", "--show-error", "--retry", "3", "--max-time", "90",
    "https://api.finmindtrade.com/api/v4/data?" + query]))
sessions = {}
for row in payload["data"]:
    month = row["contract_date"]
    if len(month) != 6 or not month.isdigit() or row["futures_id"] != "TX":
        continue
    if row["volume"] > 0 and min(row[key] for key in ("open", "max", "min", "close")) > 0:
        sessions.setdefault(row["date"], {}).setdefault(month, {})[row["trading_session"]] = row

bars = []
for day, contracts in sorted(sessions.items()):
    parts = contracts[min(contracts)]
    if "position" not in parts:
        continue
    ordered = [parts[key] for key in ("after_market", "position") if key in parts]
    timestamp = datetime.fromisoformat(day + "T13:45:00+08:00").timestamp()
    bars.append(dict(timestamp=int(timestamp * 1000), open=ordered[0]["open"],
                     high=max(row["max"] for row in ordered), low=min(row["min"] for row in ordered),
                     close=ordered[-1]["close"], volume=sum(row["volume"] for row in ordered)))
if len(bars) < 180 or (output.exists() and bars[-1]["timestamp"] < json.loads(output.read_text())[-1]["timestamp"]):
    raise ValueError("Incomplete TX history")
output.write_text(json.dumps(bars, separators=(",", ":")) + "\n", encoding="ascii")
print(f"TX: {len(bars)} trading days")
