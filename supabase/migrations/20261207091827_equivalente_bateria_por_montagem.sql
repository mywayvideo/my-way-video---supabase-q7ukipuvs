-- ============================================================
-- EQUIVALENTE DE BATERIA = MESMA MONTAGEM (regra do Patrick, 06/12/2026)
-- Capacidade (Wh) NÃO importa: V-Mount 60Wh e 90Wh servem nas mesmas câmeras.
-- Defeito corrigido: equiv_candidate_ok não tinha ramo 'bateria' (caía no ELSE
-- RETURN NULL) e a faixa de preço 0,2x-5x barrava pares legítimos
-- (BPFL75 US$129 vs BPGL95B US$735 = 0,176x). Além disso, os valores de
-- battery_mount chegam das fichas com prefixo de marca e variantes
-- ("Canon BP-820" vs "BP-820", "Canon LP-E6NH" vs "LP-E6"), então igualdade
-- literal de texto perdia pares reais.
-- ============================================================

-- 1) Chave canônica de montagem da bateria.
--    Não usa is_real_battery_spec(): ele rejeita qualquer valor com "mount"
--    (V-Mount, B-Mount, Gold Mount), que são justamente os mounts que importam.
CREATE OR REPLACE FUNCTION public.battery_mount_key(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $function$
  WITH n AS (
    SELECT nullif(btrim(regexp_replace(
      public.spec_norm(p_text),
      '^(canon|sony|blackmagic design|blackmagic|panasonic|nikon|fujifilm|dji|red|arri|nanlite|aputure|smallhd|atomos|swit|core swx|id) ',
      ''
    )), '') AS s
  )
  SELECT CASE
    WHEN s IS NULL THEN NULL
    WHEN s IN ('nao aplicavel','na aplicavel','n a','na','none','null','nenhum','nenhuma','sem bateria','-') THEN NULL
    WHEN s ~ '\mgold mount\M' OR s ~ '\manton bauer\M' THEN 'mount:gold'
    WHEN s ~ '\m(v mount|v lock|vmount)\M' THEN 'mount:v'
    WHEN s ~ '\mb mount\M' THEN 'mount:b'
    WHEN s ~ '\mlp e6'  THEN 'model:lp-e6'      -- LP-E6, LP-E6N, LP-E6NH, LP-E6P
    WHEN s ~ '\mlp e17' THEN 'model:lp-e17'
    WHEN s ~ '\mlp e19' THEN 'model:lp-e19'
    WHEN s ~ '\mlp el\M' THEN 'model:lp-el'
    WHEN s ~ '\m(bp a|bp an)\M' THEN 'model:bp-a'
    WHEN s ~ '\mbp u\M' THEN 'model:bp-u'
    WHEN s ~ '\mbp 820\M' THEN 'model:bp-820'
    WHEN s ~ '\mnp fz100\M' THEN 'model:np-fz100'
    WHEN s ~ '\mnp fw50\M' THEN 'model:np-fw50'
    WHEN s ~ '\mnp sa100\M' THEN 'model:np-sa100'
    WHEN s ~ '\mnp bj1\M' THEN 'model:np-bj1'
    WHEN s ~ '\mnp fm500\M' THEN 'model:np-fm500'
    WHEN s ~ '\mnp fv\M' THEN 'model:np-fv'
    WHEN s ~ '\ml series\M' OR s ~ '\mnp f?[0-9]{3}\M' THEN 'mount:l-series'
    ELSE 'model:' || s   -- igualdade literal: só casa com a mesma grafia normalizada
  END
  FROM n;
$function$;

COMMENT ON FUNCTION public.battery_mount_key(text) IS
'Chave canônica de montagem de bateria (V-Mount, B-Mount, Gold Mount, NP-FZ100, LP-E6...). Usada pelo equivalente de bateria, onde a montagem é o critério e a capacidade não conta.';

-- 2) equiv_candidate_ok: ramo 'bateria' + faixa de preço só onde ela faz sentido.
CREATE OR REPLACE FUNCTION public.equiv_candidate_ok(p_id uuid, p_cand uuid, p_rule jsonb)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v_funcao  text    := coalesce(p_rule->>'funcao','camera');
  v_exigir  text[]  := coalesce((SELECT array_agg(x) FROM jsonb_array_elements_text(coalesce(p_rule->'exigir','[]'::jsonb)) x), '{}');
  v_stops   numeric := coalesce((p_rule->'tolerancia'->>'abertura_stops_max')::numeric, 1.0);
  v_pmin    numeric := coalesce((p_rule->'tolerancia'->>'preco_razao_min')::numeric, 0.6);
  v_pmax    numeric := coalesce((p_rule->'tolerancia'->>'preco_razao_max')::numeric, 1.6);
  v_overlap numeric := coalesce((p_rule->'tolerancia'->>'focal_overlap_min')::numeric, 0.70);
  v_primes  numeric := coalesce((p_rule->'tolerancia'->>'focal_primos_delta')::numeric, 0.20);
  v_classe_obrig boolean := coalesce((p_rule->'tolerancia'->>'classe_obrigatoria')::boolean, true);
  v_kit_ok  boolean := coalesce((p_rule->'tolerancia'->>'comparar_kit')::boolean, false);
  v_a products%rowtype;
  v_b products%rowtype;
  v_ka text; v_kb text;
  v_pa numeric; v_pb numeric;
  v_ratio numeric;
  v_av numeric; v_bv numeric;
  v_amin numeric; v_amax numeric; v_bmin numeric; v_bmax numeric;
  v_key text;
  v_reason text;
  v_sensor text;
BEGIN
  IF p_id = p_cand THEN RETURN NULL; END IF;

  SELECT * INTO v_a FROM products WHERE id = p_id;
  SELECT * INTO v_b FROM products WHERE id = p_cand;
  IF v_a.id IS NULL OR v_b.id IS NULL THEN RETURN NULL; END IF;
  IF coalesce(v_a.is_discontinued,false) OR coalesce(v_b.is_discontinued,false) THEN RETURN NULL; END IF;
  IF coalesce(v_a.is_accessory,false) OR coalesce(v_b.is_accessory,false) THEN RETURN NULL; END IF;

  -- mesmo item em outra variante (mount, servo kit) não é equivalente
  v_ka := public.equiv_core_name(v_a.name);
  v_kb := public.equiv_core_name(v_b.name);
  IF v_ka IS NOT NULL AND v_ka = v_kb THEN RETURN NULL; END IF;

  -- corpo x kit com lente não é equivalente
  IF v_funcao = 'camera' AND NOT v_kit_ok THEN
    IF (v_a.name ~* '\mwith\M.*\mlens\M|\mkit\M.*\mlens\M')
       <> (v_b.name ~* '\mwith\M.*\mlens\M|\mkit\M.*\mlens\M') THEN
      RETURN NULL;
    END IF;
  END IF;

  -- SEM ATRIBUTO NOS DOIS LADOS NÃO GERA
  FOREACH v_key IN ARRAY v_exigir LOOP
    IF public.equiv_spec(p_id, v_key) IS NULL OR public.equiv_spec(p_cand, v_key) IS NULL THEN
      RETURN NULL;
    END IF;
  END LOOP;

  -- faixa de preço (não se aplica a bateria: o critério é a montagem, e o
  -- catálogo tem bateria com price_usd 0 sem preço publicado)
  IF v_funcao <> 'bateria' THEN
    v_pa := nullif(v_a.price_usd,0);
    v_pb := nullif(v_b.price_usd,0);
    IF v_pa IS NULL OR v_pb IS NULL OR v_pa <= 0 OR v_pb <= 0 THEN RETURN NULL; END IF;
    v_ratio := v_pb / v_pa;
    IF v_ratio < v_pmin OR v_ratio > v_pmax THEN RETURN NULL; END IF;
  END IF;

  IF v_funcao = 'camera' THEN
    v_sensor := public.equiv_spec(p_id,'sensor_format');
    v_kb := public.equiv_sensor_key(v_sensor);
    v_ka := public.equiv_sensor_key(public.equiv_spec(p_cand,'sensor_format'));
    IF v_kb IS NULL OR v_ka IS NULL OR v_kb <> v_ka THEN RETURN NULL; END IF;
    IF v_classe_obrig THEN
      v_ka := public.equiv_classe(v_a.name);
      v_kb := public.equiv_classe(v_b.name);
      IF v_ka IS NOT NULL AND v_kb IS NOT NULL AND v_ka <> v_kb THEN RETURN NULL; END IF;
    END IF;
    v_reason := format('Equivalente: sensor %s nos dois e preço comparável (US$ %s vs US$ %s).',
      v_sensor, to_char(v_pa,'FM999G999'), to_char(v_pb,'FM999G999'));

  ELSIF v_funcao = 'lente' THEN
    -- lente de cinema não é equivalente de lente still
    IF v_classe_obrig THEN
      v_ka := public.equiv_classe_lente(v_a.name);
      v_kb := public.equiv_classe_lente(v_b.name);
      IF v_ka IS NOT NULL AND v_kb IS NOT NULL AND v_ka <> v_kb THEN RETURN NULL; END IF;
    END IF;

    v_amin := public.equiv_num(public.equiv_spec(p_id,'focal_min'));
    v_amax := public.equiv_num(public.equiv_spec(p_id,'focal_max'));
    v_bmin := public.equiv_num(public.equiv_spec(p_cand,'focal_min'));
    v_bmax := public.equiv_num(public.equiv_spec(p_cand,'focal_max'));

    IF NOT public.equiv_focal_match(v_amin, v_amax, v_bmin, v_bmax, v_overlap, v_primes) THEN
      RETURN NULL;
    END IF;

    v_av := public.equiv_num(public.equiv_spec(p_id,'aperture'));
    v_bv := public.equiv_num(public.equiv_spec(p_cand,'aperture'));
    IF v_av IS NULL OR v_bv IS NULL OR v_av <= 0 OR v_bv <= 0 THEN RETURN NULL; END IF;
    IF abs(2 * ln(v_bv / v_av) / ln(2)) > v_stops THEN RETURN NULL; END IF;

    v_reason := format('Equivalente: focal %s-%smm (%s), abertura %s vs %s (até %s stop) e preço comparável.',
      public.equiv_spec(p_id,'focal_min'), public.equiv_spec(p_id,'focal_max'),
      public.equiv_natureza(v_amin, v_amax),
      public.equiv_spec(p_id,'aperture'), public.equiv_spec(p_cand,'aperture'),
      to_char(v_stops,'FM9.0'));

  ELSIF v_funcao = 'bateria' THEN
    -- Só bateria com bateria: carregador/adaptador não é equivalente de bateria.
    IF NOT (public.compat_is_battery(p_id) AND public.compat_is_battery(p_cand)) THEN
      RETURN NULL;
    END IF;

    -- MESMA MONTAGEM. Capacidade (capacity_wh) NÃO entra: 60Wh e 98Wh V-Mount
    -- servem nas mesmas câmeras (regra do Patrick).
    v_ka := public.battery_mount_key(public.equiv_spec(p_id,'battery_mount'));
    v_kb := public.battery_mount_key(public.equiv_spec(p_cand,'battery_mount'));
    IF v_ka IS NULL OR v_kb IS NULL OR v_ka <> v_kb THEN RETURN NULL; END IF;

    v_reason := format('Equivalente: mesma montagem (%s). Capacidade não entra na comparação.',
      public.equiv_spec(p_id,'battery_mount'));
  ELSE
    RETURN NULL;
  END IF;

  RETURN v_reason;
END;
$function$;

-- 3) suggest_equivalentes: score não pode quebrar com preço 0 (ln(0) / divisão por 0).
CREATE OR REPLACE FUNCTION public.suggest_equivalentes(p_product_id uuid)
 RETURNS TABLE(related_id uuid, reason text, rule_id uuid, regra text, score numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_prod products%rowtype;
  r record;
BEGIN
  SELECT * INTO v_prod FROM products WHERE id = p_product_id;
  IF NOT FOUND OR coalesce(v_prod.is_discontinued,false) THEN RETURN; END IF;

  FOR r IN
    SELECT * FROM related_product_rules x
     WHERE x.ativa AND x.tipo_relacao = 'equivalente'
       AND (x.categoria_origem = v_prod.category_id
            OR (x.bidirecional AND x.categoria_alvo = v_prod.category_id))
     ORDER BY x.prioridade
  LOOP
    RETURN QUERY
    WITH cand AS (
      SELECT p.id, p.name, p.manufacturer_id, p.price_usd,
             public.equiv_candidate_ok(p_product_id, p.id, r.filtros_compatibilidade) AS motivo
        FROM products p
       WHERE p.id <> p_product_id
         AND p.category_id = v_prod.category_id
         AND NOT coalesce(p.is_discontinued,false)
         AND NOT coalesce(p.is_accessory,false)
         AND NOT (p.id = ANY(coalesce(v_prod.rejected_related_ids,'{}'::uuid[])))
    ), validos AS (
      SELECT * FROM cand WHERE motivo IS NOT NULL
    ), dedup AS (
      SELECT DISTINCT ON (public.equiv_variant_key(name)) *
        FROM validos
       ORDER BY public.equiv_variant_key(name), price_usd
    ), ranqueado AS (
      SELECT d.id, d.motivo,
             (CASE WHEN coalesce((r.filtros_compatibilidade->>'cruzar_marca')::boolean, true)
                    AND d.manufacturer_id IS DISTINCT FROM v_prod.manufacturer_id THEN 0 ELSE 1 END)::numeric * 10
             -- preço é só desempate de ordem, nunca critério: sem preço dos dois
             -- lados, usa 5 (mesma ordem relativa, sem erro de log de zero)
             + CASE WHEN coalesce(d.price_usd,0) > 0 AND coalesce(v_prod.price_usd,0) > 0
                    THEN abs(ln(d.price_usd / v_prod.price_usd))
                    ELSE 5 END AS score
        FROM dedup d
    )
    SELECT rr.id, rr.motivo, r.id, 'equivalente'::text, rr.score
      FROM ranqueado rr
     ORDER BY rr.score
     LIMIT greatest(coalesce(r.max_sugestoes,3),1);
  END LOOP;
END;
$function$;
