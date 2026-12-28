-- Units per product in the last 28 days against the 28 days before.
WITH period AS (
  SELECT sku,
    SUM(CASE WHEN date > date(:business_date, '-28 days') THEN units ELSE 0 END) AS last_28,
    SUM(CASE WHEN date <= date(:business_date, '-28 days') THEN units ELSE 0 END) AS previous_28
  FROM sales_history WHERE date > date(:business_date, '-56 days') GROUP BY sku
)
SELECT p.sku, p.name, p.category, last_28, previous_28,
  ROUND((last_28 - previous_28) * 100.0 / NULLIF(previous_28, 0), 1) AS change_percent
FROM period JOIN products p ON p.sku = period.sku
ORDER BY last_28 DESC
