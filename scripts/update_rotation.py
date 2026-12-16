"""Build the latest 45 TWSE industry turnover reports for the static chart."""

import json
import re
import subprocess
from datetime import datetime, timedelta
from pathlib import Path

OUTPUT = Path(__file__).resolve().parents[1] / "dist/data/sector_data.json"
URL = "https://www.twse.com.tw/rwd/zh/afterTrading/BFIAMU?response=json"


def report(day=None):
    url = URL + ("&date=" + day if day else "")
    raw = subprocess.check_output(["curl", "--fail", "--silent", "--show-error",
                                   "--retry", "3", "--max-time", "30", url])
    data = json.loads(raw)
    if data.get("stat") != "OK":
        if day and "沒有符合條件" in data.get("stat", ""):
            return None
        raise ValueError(f"Unexpected TWSE status: {data.get('stat')}")
    date = data["date"]
    if day and date != day:
        raise ValueError(f"Unexpected report date {date} for {day}")
    name_col = data["fields"].index("分類指數名稱")
    amount_col = data["fields"].index("成交金額")
    amounts = {}
    for row in data["data"]:
        name = row[name_col].strip()
        if not name.endswith("類指數") or name in ("電子類指數", "化學生技醫療類指數"):
            continue
        amount = str(row[amount_col]).replace(",", "")
        if not re.fullmatch(r"[0-9]+", amount):
            raise ValueError(f"Invalid turnover for {name}")
        amounts[name.removesuffix("類指數")] = int(amount)
    if len(amounts) < 30 or sum(amounts.values()) <= 0:
        raise ValueError("Incomplete industry report")
    return {"date": date, "amounts": amounts}


def stock_amounts(day, codes):
    url = ("https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX"
           f"?response=json&type=ALLBUT0999&date={day}")
    data = json.loads(subprocess.check_output(["curl", "--fail", "--silent", "--show-error",
                                               "--retry", "3", "--max-time", "45", url]))
    if data.get("stat") != "OK" or data.get("date") != day:
        raise ValueError(f"Missing TWSE stock report for {day}")
    table = next(t for t in data["tables"] if "證券代號" in t.get("fields", []))
    code_col = table["fields"].index("證券代號")
    amount_col = table["fields"].index("成交金額")
    amounts = {}
    for row in table["data"]:
        code = row[code_col].strip()
        if code in codes:
            value = str(row[amount_col]).replace(",", "")
            if not re.fullmatch(r"[0-9]+", value):
                raise ValueError(f"Incomplete turnover: {day} {code}")
            amounts[code] = int(value)
    if amounts.keys() != codes:
        raise ValueError(f"Missing constituents: {day} {codes - amounts.keys()}")
    return amounts


def main():
    latest = report()
    saved = json.loads(OUTPUT.read_text("utf-8")) if OUTPUT.exists() else []
    if saved and latest["date"] < saved[-1]["date"]:
        raise ValueError("TWSE returned an older latest report")
    history = {item["date"]: item for item in saved}
    history[latest["date"]] = latest
    cursor = datetime.strptime(latest["date"], "%Y%m%d")
    reports = []
    for _ in range(90):
        day = cursor.strftime("%Y%m%d")
        if day in history:
            reports.append(history[day])
        elif cursor.weekday() < 5:
            item = report(day)
            if item:
                reports.append(item)
        if len(reports) == 45:
            break
        cursor -= timedelta(days=1)
    if len(reports) != 45:
        raise ValueError("Insufficient history")
    themes = json.loads(OUTPUT.with_name("themes.json").read_text("utf-8"))
    codes = {code for members in themes.values() for code in members}
    if len(codes) != sum(map(len, themes.values())):
        raise ValueError("Theme constituents must be unique")
    for item in reports:
        if item.get("stocks", {}).keys() != codes:
            item["stocks"] = stock_amounts(item["date"], codes)
    OUTPUT.parent.mkdir(exist_ok=True)
    tmp = OUTPUT.with_suffix(".tmp")
    tmp.write_text(json.dumps(reports[::-1], ensure_ascii=False, separators=(",", ":")) + "\n",
                   encoding="utf-8", newline="\n")
    tmp.replace(OUTPUT)
    print(f"{len(reports)} reports through {latest['date']}")


if __name__ == "__main__":
    main()
