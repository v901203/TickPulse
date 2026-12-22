import json
import re
import subprocess
from pathlib import Path

OUTPUT = Path(__file__).resolve().parents[1] / "dist/data/heatmap.json"


def report(path, query):
    url = f"https://www.twse.com.tw/rwd/zh/{path}?response=json&{query}"
    data = json.loads(subprocess.check_output(["curl", "-fsSL", "--retry", "3", "--max-time", "45", url]))
    if data.get("stat") != "OK":
        raise ValueError(f"Incomplete report: {path}")
    return data


def market(date=""):
    data = report("afterTrading/MI_INDEX", "type=ALLBUT0999" + ("&date=" + date if date else ""))
    table = next(t for t in data["tables"] if "證券代號" in t["fields"])
    prices, stocks = {}, []
    for values in table["data"]:
        row = dict(zip(table["fields"], values))
        code = row["證券代號"].strip()
        close = row["收盤價"].replace(",", "")
        if not re.fullmatch(r"\d+(\.\d+)?", close) or float(close) <= 0:
            continue
        close = prices[code] = float(close)
        if not re.fullmatch(r"[1-9]\d{3}", code):
            continue
        sign = re.sub("<[^>]+>", "", row["漲跌(+/-)"]).strip()
        change = row["漲跌價差"].replace(",", "")
        if not re.fullmatch(r"\d+(\.\d+)?", change) or (float(change) and sign not in ("+", "-")):
            continue
        delta = float(change) * (-1 if sign == "-" else 1)
        turnover = int(row["成交金額"].replace(",", ""))
        if turnover and close > delta:
            stocks.append(dict(code=code, name=row["證券名稱"].strip(), close=close,
                               percent=round(100*delta/(close-delta), 2), turnover=turnover))
    return data["date"], prices, sorted(stocks, key=lambda stock: -stock["turnover"])


date, prices, stocks = market()
margin = report("marginTrading/MI_MARGN", "selectType=ALL")
if margin["date"] != date:
    price_date, prices, _ = market(margin["date"])
    if price_date != margin["date"]:
        raise ValueError("Margin valuation date mismatch")
summary, details = margin["tables"][:2]
amount = next(row for row in summary["data"] if row[0] == "融資金額(仟元)")
balance, previous = [1000*int(value.replace(",", "")) for value in (amount[-1], amount[-2])]
balance_col = details["fields"].index("今日餘額")
collateral = covered = units = 0
for row in details["data"]:
    code = row[0].strip()
    lots = int(row[balance_col].replace(",", ""))
    units += lots
    if code in prices and not code.endswith(("U", "K")):
        collateral += prices[code]*lots*1000
        covered += lots
if not stocks or not balance or not units or not covered:
    raise ValueError("Incomplete market snapshot")
result = dict(date=date, stocks=stocks, marginDate=margin["date"], balance=balance, previous=previous,
              ratio=round(100*collateral/balance, 2), coverage=round(100*covered/units, 3))
OUTPUT.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf8")
print(date, len(stocks), margin["date"], balance, result["ratio"], result["coverage"])
