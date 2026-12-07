-- ============================================================
-- LIMPEZA DO VÍNCULO ANTIGO NÃO PROVADO (07/12/2026)
-- O filtro corrigido vale para o que o motor GRAVA a partir de agora, mas
-- apply_equivalentes() preserva de propósito os vínculos não-equivalentes já
-- existentes (para não apagar trabalho da curadoria). Os pares criados pelo
-- motor antigo, sem filtro, sobrevivem a isso: a Canon LP-E17 (9967B002)
-- continuava ligada ao softbox E-Image, ao LED tube, ao viewfinder URSA e a
-- duas câmeras de outra montagem (LP-E6, NP-F570).
-- Aqui só os que violam a regra da própria categoria saem. Backup completo.
-- ============================================================
CREATE TABLE IF NOT EXISTS public._bak_bateria_relacionados_20261207 AS
SELECT p.id, p.sku, p.ai_related_ids, p.ai_related_meta
  FROM products p
 WHERE p.category = 'Batteries & Chargers';

WITH violacoes AS (
  SELECT b.id AS bateria_id, (m.key)::uuid AS relacionado_id
    FROM products b
    JOIN jsonb_each(coalesce(b.ai_related_meta,'{}'::jsonb)) m ON true
    JOIN products p ON p.id = (m.key)::uuid
    JOIN categories c ON c.id = p.category_id
   WHERE b.category = 'Batteries & Chargers'
     AND (
       -- (1) bateria não se usa junto com iluminação nem com monitor
       c.name IN ('Lighting','Monitors')
       -- (2) montagem diferente: não é equivalente, não é complemento
       OR (
         public.battery_mount_key((SELECT pc.spec_value FROM product_cache pc
                                    WHERE pc.product_id = b.id AND pc.spec_key = 'battery_mount')) IS NOT NULL
         AND public.battery_mount_key(coalesce(
               (SELECT pc.spec_value FROM product_cache pc
                 WHERE pc.product_id = p.id AND pc.spec_key = 'battery_system'),
               (SELECT pc.spec_value FROM product_cache pc
                 WHERE pc.product_id = p.id AND pc.spec_key = 'battery_mount'))) IS NOT NULL
         AND public.battery_mount_key((SELECT pc.spec_value FROM product_cache pc
                                        WHERE pc.product_id = b.id AND pc.spec_key = 'battery_mount'))
             IS DISTINCT FROM
             public.battery_mount_key(coalesce(
               (SELECT pc.spec_value FROM product_cache pc
                 WHERE pc.product_id = p.id AND pc.spec_key = 'battery_system'),
               (SELECT pc.spec_value FROM product_cache pc
                 WHERE pc.product_id = p.id AND pc.spec_key = 'battery_mount')))
       )
     )
), remover AS (
  SELECT bateria_id, array_agg(relacionado_id) AS ids FROM violacoes GROUP BY 1
)
UPDATE products p
   SET ai_related_ids = coalesce((
         SELECT array_agg(x) FROM unnest(coalesce(p.ai_related_ids,'{}'::uuid[])) x
          WHERE x <> ALL (r.ids)
       ), '{}'::uuid[]),
       ai_related_meta = coalesce(p.ai_related_meta,'{}'::jsonb) - (
         SELECT array_agg(k::text) FROM unnest(r.ids) k
       ),
       updated_at = now()
  FROM remover r
 WHERE p.id = r.bateria_id;
