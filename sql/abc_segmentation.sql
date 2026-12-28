-- ABC classes by sales value over the last 365 days.
-- A product is A while the share accumulated *before* it is below the first threshold.
WITH value AS (
  SELECT p.sku, p.name, p.category, COALESCE(SUM(s.revenue), 0) AS sales_value
  FROM products p
  LEFT JOIN sales_history s ON s.sku = p.sku AND s.date > date(:business_date, '-365 days')
  GROUP BY p.sku, p.name, p.category
), ranked AS (
  SELECT *,
    sales_value / SUM(sales_value) OVER () AS share,
    SUM(sales_value) OVER (ORDER BY sales_value DESC, sku ROWS UNBOUNDED PRECEDING)
      / SUM(sales_value) OVER () AS cumulative_share
  FROM value
)
SELECT sku, name, category, ROUND(sales_value, 2) AS sales_value, share, cumulative_share,
  CASE
    WHEN cumulative_share - share < :first_threshold THEN 'A'
    WHEN cumulative_share - share < :second_threshold THEN 'B'
    ELSE 'C'
  END AS abc
FROM ranked
ORDER BY sales_value DESC, sku
