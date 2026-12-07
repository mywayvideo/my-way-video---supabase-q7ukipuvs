-- ============================================================
-- FILTRO DA REGRA É DECISÃO DO BANCO, NÃO DO index.ts
-- Antes: generate-related-products montava `filterCfg = {}` e `specField = null`
-- e o filtro declarado em related_product_rules.filtros_compatibilidade era
-- simplesmente descartado — a regra dizia {spec:'battery_system',match:'equal'}
-- e o motor aceitava QUALQUER item da categoria de destino.
-- Aqui a decisão fica numa função só, testável, e a edge apenas aplica o veredito.
-- ============================================================

CREATE OR REPLACE FUNCTION public.compat_filter_verdicts(
  p_main uuid,
  p_cands uuid[],
  p_filter jsonb
)
RETURNS TABLE(cand uuid, veredito text, detalhe text)
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $function$
DECLARE
  v_spec   text := nullif(btrim(coalesce(p_filter->>'spec','')), '');
  v_target text := nullif(btrim(coalesce(p_filter->>'target_spec','')), '');
  v_modo   text := coalesce(nullif(btrim(coalesce(p_filter->>'match','')),''), 'equal');
  v_main_raw text;
  v_key_a  text;
  v_key_b  text;
  v_cand   uuid;
BEGIN
  -- Sem filtro declarado não há o que decidir aqui.
  IF v_spec IS NULL THEN
    RETURN QUERY SELECT c, 'match'::text, 'regra sem filtro'::text FROM unnest(p_cands) c;
    RETURN;
  END IF;

  v_target := coalesce(v_target, v_spec);
  v_main_raw := public.equiv_spec(p_main, v_spec);

  FOREACH v_cand IN ARRAY p_cands LOOP
    v_key_a := nullif(btrim(v_main_raw), '');
    v_key_b := nullif(btrim(public.equiv_spec(v_cand, v_target)), '');

    IF v_key_a IS NULL OR v_key_b IS NULL THEN
      cand := v_cand;
      veredito := 'sem_atributo';
      detalhe := format('lado sem %s/%s', v_spec, v_target);
      RETURN NEXT;
      CONTINUE;
    END IF;

    -- Bateria: a montagem é o encaixe, e ela não é igualdade de texto.
    -- "Canon BP-820" e "BP-820" são a mesma montagem; "V-Mount (placa V-Lock)" e
    -- "V-Mount" também. battery_mount_key reduz as duas grafias à mesma chave.
    IF v_spec IN ('battery_mount','battery_system')
       OR v_target IN ('battery_mount','battery_system') THEN
      v_key_a := public.battery_mount_key(v_key_a);
      v_key_b := public.battery_mount_key(v_key_b);
      IF v_key_a IS NULL OR v_key_b IS NULL THEN
        cand := v_cand; veredito := 'sem_atributo';
        detalhe := 'montagem de bateria não reconhecida'; RETURN NEXT; CONTINUE;
      END IF;
      IF v_key_a = v_key_b THEN
        cand := v_cand; veredito := 'match';
        detalhe := format('montagem %s', v_key_a); RETURN NEXT;
      ELSE
        cand := v_cand; veredito := 'no_match';
        detalhe := format('montagem %s != %s', v_key_a, v_key_b); RETURN NEXT;
      END IF;
      CONTINUE;
    END IF;

    -- Mídia: slot da câmera aceita o tipo do cartão (regra própria, já existente).
    IF v_spec = 'media_slot' AND v_target = 'card_type' THEN
      IF public.media_compatible(v_key_a, v_key_b) THEN
        cand := v_cand; veredito := 'match'; detalhe := 'slot aceita a mídia'; RETURN NEXT;
      ELSE
        cand := v_cand; veredito := 'no_match'; detalhe := 'slot não aceita a mídia'; RETURN NEXT;
      END IF;
      CONTINUE;
    END IF;

    IF v_modo = 'contains' THEN
      IF public.spec_norm(v_key_a) LIKE '%' || public.spec_norm(v_key_b) || '%'
         OR public.spec_norm(v_key_b) LIKE '%' || public.spec_norm(v_key_a) || '%' THEN
        cand := v_cand; veredito := 'match'; detalhe := 'contém'; RETURN NEXT;
      ELSE
        cand := v_cand; veredito := 'no_match'; detalhe := 'não contém'; RETURN NEXT;
      END IF;
    ELSE
      IF public.spec_norm(v_key_a) = public.spec_norm(v_key_b) THEN
        cand := v_cand; veredito := 'match'; detalhe := 'igual'; RETURN NEXT;
      ELSE
        cand := v_cand; veredito := 'no_match';
        detalhe := format('%s != %s', v_key_a, v_key_b); RETURN NEXT;
      END IF;
    END IF;
  END LOOP;
END;
$function$;

COMMENT ON FUNCTION public.compat_filter_verdicts(uuid, uuid[], jsonb) IS
'Decide, para cada candidato, se o filtro declarado na regra casa: match / no_match / sem_atributo. Bateria compara montagem (battery_mount_key), mídia usa media_compatible().';

-- Grant: a edge chama com service_role; a revisão do catálogo pode testar com staff.
GRANT EXECUTE ON FUNCTION public.compat_filter_verdicts(uuid, uuid[], jsonb) TO authenticated, service_role;

-- ============================================================
-- REGRA BATERIA -> CÂMERA: declarar o atributo que prova o encaixe.
-- Aqui o lado principal é a bateria e o destino é a câmera, então a comparação
-- é battery_mount (bateria) x battery_system (câmera) — a mesma chave canônica.
-- quando_falta = excluir: sem o atributo não há como provar que a câmera aceita
-- essa bateria, e o defeito era exatamente um vínculo não provado.
-- ============================================================
UPDATE related_product_rules
   SET filtros_compatibilidade = jsonb_build_object(
         'spec','battery_mount',
         'target_spec','battery_system',
         'match','equal',
         'quando_falta','excluir'
       ),
       updated_at = now()
 WHERE id = '99a9fd86-eb78-4554-963c-943984220d3e';
