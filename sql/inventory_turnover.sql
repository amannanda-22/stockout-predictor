-- Unit turnover over the last 180 days: units sold / average units held, annualised.
-- Units are used because the source data carries no purchase cost.
WITH held AS (
  SELECT sku, AVG(on_hand) AS average_stock
  FROM inventory_snapshots WHERE date > date(:business_date, '-180 days') GROUP BY sku
), sold AS (
  SELECT sku, SUM(units) AS units
  FROM sales_history WHERE date > date(:business_date, '-180 days') GROUP BY sku
)
SELECT p.sku, p.name, p.category, COALESCE(sold.units, 0) AS units_sold,
  ROUND(held.average_stock, 1) AS average_stock,
  ROUND(COALESCE(sold.units, 0) * (365.0 / 180) / NULLIF(held.average_stock, 0), 1) AS annual_turns,
  NTILE(4) OVER (ORDER BY COALESCE(sold.units, 0) / NULLIF(held.average_stock, 0)) AS turnover_quartile
FROM products p
JOIN held ON held.sku = p.sku
LEFT JOIN sold ON sold.sku = p.sku
ORDER BY annual_turns DESC
