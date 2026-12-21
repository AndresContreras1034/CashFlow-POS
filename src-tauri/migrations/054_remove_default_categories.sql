-- Las categorías las crea cada negocio: se retiran las que traía la instalación
-- siempre que ningún producto las use (las que ya tienen productos se conservan).
DELETE FROM categories c
WHERE c.name IN (
    'Perfumes y Fragancias', 'Joyería y Accesorios', 'Juguetes', 'Ropa',
    'Detalles y Regalos', 'Bisutería', 'Cosméticos', 'Sin categoría'
)
AND NOT EXISTS (SELECT 1 FROM products p WHERE p.category_id = c.id);
