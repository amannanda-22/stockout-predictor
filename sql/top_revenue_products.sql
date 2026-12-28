-- Best sellers by revenue in the last 90 days, ranked overall and within category.
SELECT RANK() OVER (ORDER BY SUM(s.revenue) DESC) AS rank,
  p.sku, p.name, p.category,
  ROUND(SUM(s.revenue), 2) AS revenue,
  SUM(s.units) AS units,
  RANK() OVER (PARTITION BY p.category ORDER BY SUM(s.revenue) DESC) AS rank_in_category
FROM sales_history s
JOIN products p ON p.sku = s.sku
WHERE s.date > date(:business_date, '-90 days')
GROUP BY p.sku, p.name, p.category
ORDER BY revenue DESC
LIMIT 25
