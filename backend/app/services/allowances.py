"""Calendar-year allowances. Entitlements reset on January 1; unused amounts do not carry over."""
from datetime import date


def business_days(start: date, end: date, half_day: bool = False) -> float:
    if end < start:
        return 0.0
    if half_day:
        return 0.5 if start == end and start.weekday() < 5 else 0.0
    weeks, remainder = divmod((end - start).days + 1, 7)
    return float(weeks * 5 + sum((start.weekday() + i) % 7 < 5 for i in range(remainder)))


def leave_in_year(row: dict, year: int) -> float:
    start = max(date.fromisoformat(str(row['start_date'])), date(year, 1, 1))
    end = min(date.fromisoformat(str(row['end_date'])), date(year, 12, 31))
    return business_days(start, end, bool(row.get('half_day')))


def allocations(start: date, end: date, half_day: bool = False) -> dict[int, float]:
    return {year: leave_in_year({'start_date': start, 'end_date': end, 'half_day': half_day}, year)
            for year in range(start.year, end.year + 1)}


def claims_in_year(claims: list[dict], year: int) -> list[dict]:
    return [r for r in claims if str(r['incurred_on'])[:4] == str(year)]
