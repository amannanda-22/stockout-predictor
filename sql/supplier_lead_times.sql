-- Measured lead time per supplier from received orders, with on-time rate.
WITH received AS (
  SELECT supplier_id, julianday(received_on) - julianday(ordered_on) AS days,
    received_on <= expected_on AS on_time,
    ROW_NUMBER() OVER (PARTITION BY supplier_id ORDER BY julianday(received_on) - julianday(ordered_on)) AS position,
    COUNT(*) OVER (PARTITION BY supplier_id) AS orders
  FROM purchase_orders WHERE status = 'received'
)
SELECT s.id, s.name, MAX(r.orders) AS orders_received,
  ROUND(AVG(r.days), 1) AS average_days,
  ROUND(SQRT(MAX(AVG(r.days * r.days) - AVG(r.days) * AVG(r.days), 0)), 1) AS spread_days,
  MIN(r.days) AS fastest, MAX(r.days) AS slowest,
  MIN(CASE WHEN r.position >= 0.9 * r.orders THEN r.days END) AS p90_days,
  ROUND(AVG(r.on_time) * 100, 0) AS on_time_percent
FROM received r JOIN suppliers s ON s.id = r.supplier_id
GROUP BY s.id, s.name
ORDER BY average_days
