-- EQUIVALENTE em produtos relacionados (37491) — aprovado por Patrick em 05/12/2026.
--
-- Substitui a heurística antiga (regra_relacionados_v2), que gravou 624 equivalentes errados:
--   Canon RF 600mm f/4  -> Sony FE 400mm f/2.8
--   Hollyland LARK M2   -> E-Image PM-976 (shotgun)
--   Canon CINE-SERVO 40-1200mm -> ele mesmo (outra montagem)
--
-- Princípio: a decisão é DETERMINÍSTICA e o motivo gravado em ai_related_meta é derivado do
-- match, nunca texto livre de IA. Sem atributo NOS DOIS LADOS, não gera nada.
--
-- Idempotente: pode ser reaplicada (CREATE OR REPLACE / DROP CONSTRAINT IF EXISTS / INSERT .. NOT EXISTS).

-- 1) tipo_relacao passa a aceitar 'equivalente'
ALTER TABLE public.related_product_rules DROP CONSTRAINT IF EXISTS related_product_rules_tipo_relacao_check;
ALTER TABLE public.related_product_rules
  ADD CONSTRAINT related_product_rules_tipo_relacao_check
  CHECK (tipo_relacao = ANY (ARRAY['essencial'::text, 'complemento'::text, 'licenca'::text, 'suporte'::text, 'equivalente'::text]));

-- 2) Versão do motor (o recálculo em lote usa para saber o que já está na regra corrente)
CREATE OR REPLACE FUNCTION public.equivalente_motor_versao()
RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT 'equivalente_v3.2'::text $$;

-- 3) Helpers
CREATE OR REPLACE FUNCTION public.equiv_num(p text)
RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p IS NULL THEN NULL
    ELSE nullif(regexp_replace(regexp_replace(lower(btrim(p)), '^[tf]', ''), '[^0-9.]+', '', 'g'), '')::numeric
  END
$$;

CREATE OR REPLACE FUNCTION public.equiv_sensor_key(p text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT nullif(regexp_replace(lower(btrim(p)), '[^a-z0-9/]+', '', 'g'), '')
$$;

-- Identidade do item sem a variante comercial (mount, servo kit, body only, kit com lente).
-- Duas linhas com a mesma identidade são o MESMO produto, não equivalentes.
CREATE OR REPLACE FUNCTION public.equiv_core_name(p_name text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT public.spec_norm(
    regexp_replace(
      regexp_replace(
        regexp_replace(
          regexp_replace(
            regexp_replace(coalesce(p_name,''), '\([^)]*\)', ' ', 'g'),
            '\m(with|com)\M\s+.*$', ' ', 'gi'
          ),
          '\mlens\M', ' ', 'gi'
        ),
        '\mt(?=[0-9])', ' ', 'gi'
      ),
      '\m(body|only)\M', ' ', 'gi'
    )
  )
$$;

-- Chave de deduplicação da lista: variantes de mount do mesmo item não ocupam lugar.
CREATE OR REPLACE FUNCTION public.equiv_variant_key(p_name text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT public.spec_norm(
    regexp_replace(
      regexp_replace(public.equiv_core_name(p_name), '\m(pl|ef|rf|mft|b4|e|l|sony|canon|arri)\M', ' ', 'gi'),
      '\m(body|only|kit|bundle|combo)\M', ' ', 'gi'
    )
  )
$$;

CREATE OR REPLACE FUNCTION public.equiv_spec(p_id uuid, p_key text)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT c.spec_value FROM public.product_cache c
   WHERE c.product_id = p_id AND c.spec_key = p_key
   LIMIT 1
$$;

-- Classe de uso da câmera: câmera de cinema não é equivalente de híbrida, DSLR ou PTZ.
CREATE OR REPLACE FUNCTION public.equiv_classe(p_name text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_name ~* '\mptz\M' THEN 'ptz'
    WHEN p_name ~* 'dslr' THEN 'dslr'
    WHEN p_name ~* 'mirrorless' OR p_name ~* '\mzv-?e' OR p_name ~* '\milce'
         OR p_name ~* '\ma[179](c|r|s)?[0-9]' OR p_name ~* '\ma1\M'
         OR p_name ~* '\meos r[0-9]' OR p_name ~* '\meos m[0-9]' THEN 'mirrorless'
    WHEN p_name ~* 'camcorder|handycam' THEN 'camcorder'
    WHEN p_name ~* 'cinema|motion picture|pyxis|ursa|burano|venice'
         OR p_name ~* '\meos c[0-9]{2,3}\M' OR p_name ~* '\mfx[0-9]' OR p_name ~* '\mcine' THEN 'cinema'
    ELSE NULL
  END
$$;

-- Classe da lente: óptica de cinema (T-stop / CN-E / CINE-SERVO) não é equivalente de still (f/).
CREATE OR REPLACE FUNCTION public.equiv_classe_lente(p_name text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_name ~* '\m(cn-e|cn-r|cn7x|cine|cinema|compact-servo|cine-servo|cp\.?3|cp2)\M'
      OR p_name ~* '\mt[0-9](\.[0-9])?\M' THEN 'cine'
    WHEN p_name ~* 'f/[0-9]' OR p_name ~* '\mf\s*[0-9](\.[0-9])?\M' THEN 'still'
    ELSE NULL
  END
$$;

CREATE OR REPLACE FUNCTION public.equiv_natureza(p_min numeric, p_max numeric)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_min IS NULL OR p_max IS NULL THEN NULL
              WHEN p_min = p_max THEN 'prime'
              ELSE 'zoom' END
$$;

-- Focal: prime só com prime (delta <= 20%); zoom só com zoom (sobreposição >= 70% do menor intervalo).
CREATE OR REPLACE FUNCTION public.equiv_focal_match(
  p_amin numeric, p_amax numeric, p_bmin numeric, p_bmax numeric,
  p_overlap numeric DEFAULT 0.70, p_primes numeric DEFAULT 0.20)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  a_prime boolean; b_prime boolean;
  alo numeric; ahi numeric; blo numeric; bhi numeric;
  inter numeric; span numeric;
BEGIN
  IF p_amin IS NULL OR p_amax IS NULL OR p_bmin IS NULL OR p_bmax IS NULL THEN
    RETURN false;
  END IF;
  a_prime := (p_amin = p_amax);
  b_prime := (p_bmin = p_bmax);

  IF a_prime <> b_prime THEN
    RETURN false;
  END IF;

  IF a_prime AND b_prime THEN
    RETURN (abs(p_amin - p_bmin) / greatest(p_amin, p_bmin)) <= p_primes;
  END IF;

  alo := least(p_amin, p_amax); ahi := greatest(p_amin, p_amax);
  blo := least(p_bmin, p_bmax); bhi := greatest(p_bmin, p_bmax);

  inter := greatest(0, least(ahi, bhi) - greatest(alo, blo));
  span  := least(ahi - alo, bhi - blo);
  IF span <= 0 THEN RETURN false; END IF;
  RETURN (inter / span) >= p_overlap;
END;
$$;

-- 4) O MATCHER. Devolve o motivo (derivado do match) ou NULL quando não é equivalente.
--    O critério mora em filtros_compatibilidade, sem coluna nova:
--    {"modo":"equivalente","funcao":"camera","exigir":["sensor_format","lens_mount"],
--     "tolerancia":{"abertura_stops_max":1.0,"preco_razao_min":0.6,"preco_razao_max":1.6},
--     "cruzar_marca":true}
CREATE OR REPLACE FUNCTION public.equiv_candidate_ok(p_id uuid, p_cand uuid, p_rule jsonb)
RETURNS text LANGUAGE plpgsql STABLE AS $$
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

  v_ka := public.equiv_core_name(v_a.name);
  v_kb := public.equiv_core_name(v_b.name);
  IF v_ka IS NOT NULL AND v_ka = v_kb THEN RETURN NULL; END IF;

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

  v_pa := nullif(v_a.price_usd,0);
  v_pb := nullif(v_b.price_usd,0);
  IF v_pa IS NULL OR v_pb IS NULL OR v_pa <= 0 OR v_pb <= 0 THEN RETURN NULL; END IF;
  v_ratio := v_pb / v_pa;
  IF v_ratio < v_pmin OR v_ratio > v_pmax THEN RETURN NULL; END IF;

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
  ELSE
    RETURN NULL;
  END IF;

  RETURN v_reason;
END;
$$;

-- 5) Sugestões de equivalente para um produto (mesma categoria = mesma função; cruza marca)
CREATE OR REPLACE FUNCTION public.suggest_equivalentes(p_product_id uuid)
RETURNS TABLE(related_id uuid, reason text, rule_id uuid, regra text, score numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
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
             + abs(ln(d.price_usd / v_prod.price_usd)) AS score
        FROM dedup d
    )
    SELECT rr.id, rr.motivo, r.id, 'equivalente'::text, rr.score
      FROM ranqueado rr
     ORDER BY rr.score
     LIMIT greatest(coalesce(r.max_sugestoes,3),1);
  END LOOP;
END;
$$;

-- 6) Aplica em UM produto, preservando complementares/manuais e sem duplicar entre os dois arrays
CREATE OR REPLACE FUNCTION public.apply_equivalentes(p_product_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_versao text := public.equivalente_motor_versao();
  v_prod products%rowtype;
  v_keep_ids uuid[] := '{}';
  v_keep_meta jsonb := '{}'::jsonb;
  v_eq_ids uuid[] := '{}';
  v_eq_meta jsonb := '{}'::jsonb;
  v_removed int := 0;
  v_skipped int := 0;
  r record;
  k text;
BEGIN
  IF NOT (public.is_admin() OR public.is_catalog_staff()
          OR coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'role','') = 'service_role'
          OR current_user IN ('postgres','supabase_admin')) THEN
    RAISE EXCEPTION 'Sem permissão para recalcular equivalentes.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_prod FROM products WHERE id = p_product_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('product_id', p_product_id, 'erro', 'produto nao encontrado');
  END IF;

  FOR k IN SELECT jsonb_object_keys(coalesce(v_prod.ai_related_meta,'{}'::jsonb)) LOOP
    IF (v_prod.ai_related_meta->k->>'tipo') IS DISTINCT FROM 'equivalente' THEN
      v_keep_ids := v_keep_ids || k::uuid;
      v_keep_meta := v_keep_meta || jsonb_build_object(k, v_prod.ai_related_meta->k);
    ELSE
      v_removed := v_removed + 1;
    END IF;
  END LOOP;

  FOR r IN SELECT * FROM public.suggest_equivalentes(p_product_id) LOOP
    IF r.related_id = ANY(coalesce(v_prod.manual_related_ids,'{}'::uuid[])) THEN
      v_skipped := v_skipped + 1; CONTINUE;
    END IF;
    IF r.related_id = ANY(v_keep_ids) THEN
      v_skipped := v_skipped + 1; CONTINUE;
    END IF;
    IF r.related_id = ANY(v_eq_ids) THEN CONTINUE; END IF;
    v_eq_ids := v_eq_ids || r.related_id;
    v_eq_meta := v_eq_meta || jsonb_build_object(r.related_id::text, jsonb_build_object(
      'tipo','equivalente','confidence','alta','reason', r.reason,
      'rule_id', r.rule_id,'motor', v_versao));
  END LOOP;

  UPDATE products
     SET ai_related_ids = v_eq_ids || coalesce(v_keep_ids,'{}'::uuid[]),
         ai_related_meta = v_eq_meta || v_keep_meta,
         updated_at = now()
   WHERE id = p_product_id;

  RETURN jsonb_build_object('product_id', p_product_id,
    'equivalentes', coalesce(array_length(v_eq_ids,1),0),
    'removidos', v_removed,
    'preservados', coalesce(array_length(v_keep_ids,1),0),
    'ignorados', v_skipped);
END;
$$;

-- 7) Recálculo em lote (idempotente, keyset por id)
CREATE OR REPLACE FUNCTION public.recalc_equivalentes(p_limit int DEFAULT 400, p_after uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_versao text := public.equivalente_motor_versao();
  r record;
  v_total int := 0; v_eq int := 0; v_rem int := 0; v_last uuid := p_after;
  res jsonb;
BEGIN
  IF NOT (public.is_admin() OR public.is_catalog_staff()
          OR coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'role','') = 'service_role'
          OR current_user IN ('postgres','supabase_admin')) THEN
    RAISE EXCEPTION 'Sem permissão para recalcular equivalentes.' USING ERRCODE = '42501';
  END IF;

  FOR r IN
    SELECT p.id FROM products p
     WHERE (p_after IS NULL OR p.id > p_after)
       AND NOT coalesce(p.is_discontinued,false)
       AND NOT EXISTS (SELECT 1 FROM jsonb_each(coalesce(p.ai_related_meta,'{}'::jsonb)) m
                        WHERE m.value->>'tipo' = 'equivalente'
                          AND m.value->>'motor' = v_versao)
       AND ( EXISTS (SELECT 1 FROM related_product_rules x
                      WHERE x.ativa AND x.tipo_relacao='equivalente'
                        AND (x.categoria_origem = p.category_id
                             OR (x.bidirecional AND x.categoria_alvo = p.category_id)))
             OR EXISTS (SELECT 1 FROM jsonb_each(coalesce(p.ai_related_meta,'{}'::jsonb)) m
                         WHERE m.value->>'tipo' = 'equivalente') )
     ORDER BY p.id LIMIT p_limit
  LOOP
    res := public.apply_equivalentes(r.id);
    v_total := v_total + 1;
    v_eq := v_eq + coalesce((res->>'equivalentes')::int, 0);
    v_rem := v_rem + coalesce((res->>'removidos')::int, 0);
    v_last := r.id;
  END LOOP;

  RETURN jsonb_build_object('produtos', v_total, 'equivalentes_gravados', v_eq,
    'equivalentes_removidos', v_rem, 'ultimo_id', v_last, 'motor', v_versao);
END;
$$;

GRANT EXECUTE ON FUNCTION public.suggest_equivalentes(uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_equivalentes(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.recalc_equivalentes(int,uuid) TO authenticated, service_role;

-- 8) Regras-semente: a página da FX3 tem de mostrar a Canon EOS C50/C80
INSERT INTO public.related_product_rules
  (categoria_origem, categoria_alvo, tipo_relacao, prioridade, max_sugestoes, filtros_compatibilidade, bidirecional, ativa, observacoes)
SELECT c.id, c.id, 'equivalente', 1, 3,
       '{"modo":"equivalente","funcao":"camera","exigir":["sensor_format","lens_mount"],"tolerancia":{"abertura_stops_max":1.0,"preco_razao_min":0.6,"preco_razao_max":1.6},"cruzar_marca":true}'::jsonb,
       true, true, 'Equivalente de câmera: mesmo sensor, mesma classe de uso, preço 0,6x-1,6x, cruzando marca (FX3 mostra C50/C80)'
  FROM public.categories c WHERE c.name = 'Cameras'
  AND NOT EXISTS (SELECT 1 FROM public.related_product_rules x
                   WHERE x.categoria_origem=c.id AND x.categoria_alvo=c.id AND x.tipo_relacao='equivalente');

INSERT INTO public.related_product_rules
  (categoria_origem, categoria_alvo, tipo_relacao, prioridade, max_sugestoes, filtros_compatibilidade, bidirecional, ativa, observacoes)
SELECT c.id, c.id, 'equivalente', 1, 3,
       '{"modo":"equivalente","funcao":"lente","exigir":["focal_min","focal_max","aperture"],"tolerancia":{"abertura_stops_max":1.0,"preco_razao_min":0.6,"preco_razao_max":1.6,"focal_overlap_min":0.70,"focal_primos_delta":0.20},"cruzar_marca":true}'::jsonb,
       true, true, 'Equivalente de lente: prime com prime, zoom com zoom, abertura até 1 stop, preço 0,6x-1,6x, cruzando marca'
  FROM public.categories c WHERE c.name = 'Lenses'
  AND NOT EXISTS (SELECT 1 FROM public.related_product_rules x
                   WHERE x.categoria_origem=c.id AND x.categoria_alvo=c.id AND x.tipo_relacao='equivalente');

NOTIFY pgrst, 'reload schema';
