"""Cache TWSE five-second index observations as Taipei session hourly candles."""
import json
import subprocess
from datetime import datetime
from pathlib import Path

directory = Path(__file__).resolve().parents[1] / "dist/data"
output = directory / "taiex_hours.json"
dates = [row["date"] for row in json.loads((directory / "sector_data.json").read_text("utf8"))[-30:]]
saved = json.loads(output.read_text("utf8")) if output.exists() else {}
history = {}
for day in dates:
    if day in saved and day != dates[-1]:
        history[day] = saved[day]
        continue
    url = "https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_INDEX?response=json&date=" + day
    report = json.loads(subprocess.check_output(["curl", "-fsSL", "--retry", "3", "--max-time", "45", url]))
    if report.get("date") != day or report.get("stat") != "OK":
        raise ValueError(f"Missing index report for {day}")
    column = report["fields"].index("發行量加權股價指數")
    buckets = {}
    for row in sorted(report["data"], key=lambda item: item[0]):
        clock = row[0]
        if not "09:00:00" <= clock <= "13:30:00":
            continue
        price = float(row[column].replace(",", ""))
        timestamp = int(datetime.strptime(day + clock[:2] + "+0800", "%Y%m%d%H%z").timestamp()*1000)
        bar = buckets.setdefault(timestamp, dict(timestamp=timestamp, open=price, high=price, low=price))
        bar.update(high=max(bar["high"], price), low=min(bar["low"], price), close=price)
    if len(buckets) != 5:
        raise ValueError(f"Incomplete session for {day}")
    history[day] = list(buckets.values())
output.write_text(json.dumps(history, separators=(",", ":")) + "\n", encoding="utf8")
