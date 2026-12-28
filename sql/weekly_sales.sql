-- Weekly units and revenue, week-on-week change and a four-week moving average.
WITH weekly AS (
  SELECT date(date, '-' || ((CAST(strftime('%w', date) AS INTEGER) + 6) % 7) || ' days') AS week_start,
    SUM(units) AS units, ROUND(SUM(revenue), 2) AS revenue, COUNT(DISTINCT date) AS trading_days
  FROM sales_history GROUP BY week_start
)
SELECT week_start, units, revenue, trading_days,
  ROUND((units - LAG(units) OVER (ORDER BY week_start)) * 100.0
    / LAG(units) OVER (ORDER BY week_start), 1) AS change_percent,
  ROUND(AVG(units) OVER (ORDER BY week_start ROWS 3 PRECEDING), 0) AS moving_average_4w
FROM weekly
ORDER BY week_start DESC
