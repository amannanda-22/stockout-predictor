-- Stock-out episodes in the last 180 days. Consecutive days are grouped with the
-- gaps-and-islands technique. Stock levels are simulated; demand is real.
WITH empty_days AS (
  SELECT sku, date, unmet_demand,
    julianday(date) - ROW_NUMBER() OVER (PARTITION BY sku ORDER BY date) AS island
  FROM inventory_snapshots
  WHERE on_hand <= 0 AND date > date(:business_date, '-180 days')
), episodes AS (
  SELECT sku, MIN(date) AS started_on, MAX(date) AS ended_on, COUNT(*) AS days,
    SUM(unmet_demand) AS unmet_units
  FROM empty_days GROUP BY sku, island
)
SELECT p.sku, p.name, p.category, COUNT(*) AS episodes, SUM(days) AS days_out,
  MAX(days) AS longest_episode, ROUND(SUM(unmet_units), 0) AS unmet_units, MAX(ended_on) AS last_day_out
FROM episodes e JOIN products p ON p.sku = e.sku
GROUP BY p.sku, p.name, p.category
ORDER BY days_out DESC, unmet_units DESC
