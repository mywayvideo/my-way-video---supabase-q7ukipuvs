-- ============================================================
-- BATERIA SÓ SE RELACIONA COM EQUIPAMENTO QUE A ACEITA (07/12/2026)
-- As regras Batteries & Chargers -> Lighting / Monitors / Recorders / Wireless
-- estavam sem filtro e entregavam softbox E-Image e viewfinder URSA como
-- "use junto" da NP-FZ100 — nenhum dos dois aceita essa bateria.
-- Mesmo critério da regra de câmera: battery_mount da bateria x battery_system
-- do equipamento, pela chave canônica. Sem o atributo do outro lado, o par não
-- é provado e sai da lista (quando_falta = excluir).
-- ============================================================
UPDATE related_product_rules
   SET filtros_compatibilidade = jsonb_build_object(
         'spec','battery_mount',
         'target_spec','battery_system',
         'match','equal',
         'quando_falta','excluir'
       ),
       updated_at = now()
 WHERE id IN (
   'f9d3ce44-d2b8-439c-848e-520f9b115181',  -- -> Lighting
   '7d55ac15-47e3-4672-8496-5b60f12eb2c6',  -- -> Monitors
   '16727e9c-accb-498c-8874-38c541be7c50',  -- -> Recorders
   '8c5e4785-910b-412a-9ead-3a66e83e1b36'   -- -> Wireless Video Transmission
 );

-- A regra inversa Cameras -> Batteries & Chargers (essencial) compara
-- battery_system da câmera com o battery_mount da bateria. Aqui o lado
-- principal é a câmera, cuja spec real é battery_system, e o destino é a
-- bateria, cuja spec de encaixe é battery_mount.
UPDATE related_product_rules
   SET filtros_compatibilidade = jsonb_build_object(
         'spec','battery_system',
         'target_spec','battery_mount',
         'match','equal'
         -- sem quando_falta: bateria sem montagem cadastrada continua entrando
         -- marcada (a IA vê MatchSpec: NÃO) em vez de sumir da câmera
       ),
       updated_at = now()
 WHERE id = '1262a760-c3d2-4879-8915-61e44d3d4e18';
