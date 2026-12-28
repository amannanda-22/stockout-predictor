-- Open purchase orders, oldest promise first, with days overdue.
SELECT o.id, s.name AS supplier, o.ordered_on, o.expected_on,
  COUNT(i.sku) AS product_lines, SUM(i.quantity) AS units,
  MAX(CAST(julianday(:business_date) - julianday(o.expected_on) AS INTEGER), 0) AS days_overdue
FROM purchase_orders o
JOIN suppliers s ON s.id = o.supplier_id
JOIN purchase_order_items i ON i.purchase_order_id = o.id
WHERE o.status = 'open'
GROUP BY o.id, s.name, o.ordered_on, o.expected_on
ORDER BY o.expected_on, o.id
