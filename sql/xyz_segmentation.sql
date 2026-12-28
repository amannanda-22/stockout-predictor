-- XYZ classes by coefficient of variation of weekly demand over 26 weeks.
-- Weekly totals remove the day-of-week pattern, which is not instability.
WITH RECURSIVE weeks(n) AS (
  SELECT 0 UNION ALL SELECT n + 1 FROM weeks WHERE n < 25
), weekly AS (
  SELECT p.sku, w.n, COALESCE(SUM(s.units), 0) AS units
  FROM products p
  CROSS JOIN weeks w
  LEFT JOIN sales_history s ON s.sku = p.sku
    AND s.date > date(:business_date, '-' || ((w.n + 1) * 7) || ' days')
    AND s.date <= date(:business_date, '-' || (w.n * 7) || ' days')
  WHERE date(:business_date, '-' || (w.n * 7) || ' days') >= p.first_sale
  GROUP BY p.sku, w.n
), spread AS (
  SELECT sku, COUNT(*) AS weeks, AVG(units) AS weekly_mean,
    SQRT(MAX(AVG(units * units * 1.0) - AVG(units) * AVG(units), 0)) AS weekly_sd
  FROM weekly GROUP BY sku
)
SELECT sku, weeks, weekly_mean, weekly_sd,
  CASE WHEN weekly_mean > 0 THEN weekly_sd / weekly_mean END AS cv,
  CASE
    WHEN weekly_mean > 0 AND weekly_sd / weekly_mean < :first_threshold THEN 'X'
    WHEN weekly_mean > 0 AND weekly_sd / weekly_mean < :second_threshold THEN 'Y'
    ELSE 'Z'
  END AS xyz
FROM spread
ORDER BY cv
