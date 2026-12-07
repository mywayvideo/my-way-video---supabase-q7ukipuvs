import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { createClient } from 'npm:@supabase/supabase-js@2.39.3'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, x-supabase-client-platform, apikey, content-type',
}

interface ExtractionResult {
  lens_mount?: string | null
  battery_system?: string | null
  media_slot?: string | null
  card_type?: string | null
  software_family?: string | null
  [key: string]: any
}

interface RankedCandidate {
  id: string
  confidence: 'alta' | 'media' | 'baixa'
  reason: string
  rule_id?: string | null
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Método não permitido.' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }

  try {
    const bodyText = await req.text()
    let body: any = {}
    if (bodyText) {
      try {
        body = JSON.parse(bodyText)
      } catch {
        // Ignora erro de parse
      }
    }

    const { productId, force } = body

    if (!productId) {
      return new Response(JSON.stringify({ error: 'O campo productId é obrigatório.' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') || ''
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
    if (!supabaseUrl || !supabaseKey) {
      throw new Error('Configurações do Supabase ausentes no servidor.')
    }
    const supabase = createClient(supabaseUrl, supabaseKey)

    const openAiKey = Deno.env.get('OPENAI_API_KEY')
    if (!openAiKey) {
      return new Response(
        JSON.stringify({ error: 'Chave da API da OpenAI não configurada no servidor.' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      )
    }

    // 1. Buscar os detalhes do produto principal (com categoria_id e categoria texto)
    const { data: mainProduct, error: mainError } = await supabase
      .from('products')
      .select(
        'id, name, description, technical_info, category, category_id, manual_related_ids, rejected_related_ids, ai_related_ids, ai_related_meta',
      )
      .eq('id', productId)
      .maybeSingle()

    if (mainError || !mainProduct) {
      return new Response(JSON.stringify({ error: 'Produto não encontrado.' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const rejectedIds: string[] = Array.isArray(mainProduct.rejected_related_ids)
      ? mainProduct.rejected_related_ids
      : []
    const manualIds: string[] = Array.isArray(mainProduct.manual_related_ids)
      ? mainProduct.manual_related_ids
      : []

    // Resolver category_id se ainda não estiver preenchido
    let mainCategoryId = mainProduct.category_id
    if (!mainCategoryId && mainProduct.category) {
      const { data: foundCat } = await supabase
        .from('categories')
        .select('id')
        .ilike('name', mainProduct.category.trim())
        .limit(1)
        .maybeSingle()
      if (foundCat?.id) {
        mainCategoryId = foundCat.id
      }
    }

    // ============================================================
    // CAMADA 1 — Extração de atributos-chave para product_cache
    // ============================================================
    // Atributos de compatibilidade: lens_mount, battery_system, media_slot/card_type, software_family
    const { data: existingSpecs } = await supabase
      .from('product_cache')
      .select('spec_key, spec_value, confidence')
      .eq('product_id', productId)

    const currentSpecs: Record<string, { value: string; confidence: number }> = {}
    if (existingSpecs) {
      for (const row of existingSpecs) {
        if (row.spec_key) {
          currentSpecs[row.spec_key] = {
            value: row.spec_value,
            confidence: Number(row.confidence || 0.8),
          }
        }
      }
    }

    const neededSpecs = [
      'lens_mount',
      'battery_system',
      'media_slot',
      'card_type',
      'software_family',
    ]
    const hasHighConfSpecs = neededSpecs.some(
      (k) =>
        currentSpecs[k] && currentSpecs[k].confidence >= 0.8 && currentSpecs[k].value !== 'N/A',
    )

    let extractedSpecs: ExtractionResult = {}
    if (hasHighConfSpecs && !force) {
      // Já existem specs no cache com confiança alta
      for (const k of neededSpecs) {
        if (currentSpecs[k]) {
          extractedSpecs[k] = currentSpecs[k].value
        }
      }
    } else {
      // Extrair via gpt-4o-mini
      const extractSystemPrompt = `Você é um engenheiro de produto audiovisual especialista em catalogação e compatibilidade técnica de equipamentos (Sony, Canon, Blackmagic, RED, Panasonic, DJI etc.).
Extraia os atributos de compatibilidade aplicáveis ao produto em análise.
Responda EXCLUSIVAMENTE em formato JSON com as chaves:
- lens_mount: se aplicável (ex.: "Sony E", "Canon RF", "PL", "L-Mount", "MFT", "EF"). Se não aplicável ou não mencionado, null.
- battery_system: se aplicável (ex.: "NP-F", "BP-U", "V-Mount", "Gold Mount", "LP-E6", "NP-FZ100"). Se não aplicável ou não mencionado, null.
- media_slot: tipo de slot/mídia aceita pela câmera/gravador (ex.: "CFexpress Type A", "CFexpress Type B", "SDXC UHS-II", "SxS", "CFast 2.0"). Se não aplicável, null.
- card_type: se o produto for uma mídia/cartão/leitor, o tipo (ex.: "CFexpress Type A", "CFexpress Type B", "SDXC", "SxS", "CFast"). Se não aplicável, null.
- software_family: se o produto for software/licença ou equipamento com licença opcional (ex.: "DaVinci Resolve", "Sony Catalyst", "Cinema RAW Light"). Se não aplicável, null.
- confidence: número entre 0.0 e 1.0 indicando sua certeza baseada nos dados fornecidos.`

      const extractUserPrompt = `PRODUTO:
Nome: ${mainProduct.name}
Categoria: ${mainProduct.category || 'N/A'}
Descrição: ${mainProduct.description || 'N/A'}
Info Técnica: ${mainProduct.technical_info || 'N/A'}`

      try {
        const extractResp = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${openAiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: 'gpt-4o-mini',
            messages: [
              { role: 'system', content: extractSystemPrompt },
              { role: 'user', content: extractUserPrompt },
            ],
            response_format: { type: 'json_object' },
            temperature: 0.1,
          }),
        })

        if (extractResp.ok) {
          const raw = await extractResp.json()
          const parsed = JSON.parse(raw.choices?.[0]?.message?.content || '{}')
          const conf = typeof parsed.confidence === 'number' ? parsed.confidence : 0.85

          // Gravar cada spec relevante em product_cache
          const entriesToUpsert: any[] = []
          for (const k of neededSpecs) {
            const val = parsed[k]
            // C5: "Não aplicável" não é spec. Antes só se descartava '' e 'null',
            // então "Não aplicável" (39 linhas em battery_system, 25 em media_slot)
            // virava valor e o casamento passava por "ambos preenchidos".
            const isNotApplicable = (s: string) =>
              /^\s*(n[ãa]o\s*aplic[áa]vel|not\s*applicable|n\/?a|n\.a\.?|nenhum|none|null|-|—)\s*$/i.test(
                s,
              )

            if (
              val &&
              typeof val === 'string' &&
              val.trim() !== '' &&
              val.toLowerCase() !== 'null' &&
              !isNotApplicable(val)
            ) {
              extractedSpecs[k] = val.trim()
              entriesToUpsert.push({
                product_id: productId,
                spec_key: k,
                spec_value: val.trim(),
                confidence: conf,
                source: 'ai_extraction_layer1',
                cached_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              })
            }
          }

          if (entriesToUpsert.length > 0) {
            for (const entry of entriesToUpsert) {
              // C4d (06/12/2026): a chamada do supabase-js devolve um builder que só
              // vira requisição com await/then — ele NÃO tem .catch(). O
              // `.upsert(...).catch(...)` lançava "is not a function" em toda execução
              // e, como estava dentro do try do extrator, abortava a CAMADA 1 inteira:
              // nenhuma spec era gravada em product_cache e o próprio catch engolia,
              // deixando só uma linha de log. Medido em produção a cada chamada.
              const { error: cacheErr } = await supabase
                .from('product_cache')
                .upsert(entry, { onConflict: 'product_id,spec_key' } as any)
              if (cacheErr) {
                console.warn('Erro ao salvar em product_cache:', cacheErr.message)
              }
            }
          }
        }
      } catch (err: any) {
        console.warn('Falha na camada 1 de extração:', err.message)
      }
    }

    // ============================================================
    // CAMADA 2 — Pré-seleção determinística via SQL das regras ativas
    // ============================================================
    // Buscar regras ativas para a categoria do produto (diretas ou bidirecionais inversas)
    let activeRules: any[] = []
    if (mainCategoryId) {
      const { data: directRules } = await supabase
        .from('related_product_rules' as any)
        .select('*')
        .eq('ativa', true)
        .eq('categoria_origem', mainCategoryId)

      const { data: bidiRules } = await supabase
        .from('related_product_rules' as any)
        .select('*')
        .eq('ativa', true)
        .eq('bidirecional', true)
        .eq('categoria_alvo', mainCategoryId)

      // Unir evitando duplicatas
      const ruleMap = new Map<string, any>()
      ;(directRules || []).forEach((r: any) => ruleMap.set(r.id, { ...r, is_inverted: false }))
      ;(bidiRules || []).forEach((r: any) => {
        if (!ruleMap.has(r.id)) {
          // Inverter origem/alvo para a busca de candidatos
          ruleMap.set(r.id, {
            ...r,
            is_inverted: true,
            target_category_effective: r.categoria_origem,
          })
        }
      })
      activeRules = Array.from(ruleMap.values()).sort(
        (a: any, b: any) => (a.prioridade || 10) - (b.prioridade || 10),
      )

      // EQUIVALENTE NÃO É SIMILAR (05/12/2026). Equivalente é decidido no banco por
      // public.suggest_equivalentes(), com atributo conferido NOS DOIS LADOS e motivo
      // derivado do match. Deixar a regra equivalente aqui faria o candidato entrar no
      // prompt como "similar" e a IA voltaria a escrever motivo livre — que é exatamente
      // o defeito do regra_relacionados_v2 (RF 600mm -> Sony 400mm, LARK M2 -> shotgun).
      activeRules = activeRules.filter((r: any) => r.tipo_relacao !== 'equivalente')
    }

    // Carregar nomes de todas as categorias para permitir busca por category string também
    const { data: allCategories } = await supabase.from('categories').select('id, name')
    const categoryNameMap = new Map<string, string>()
    const categoryIdByName = new Map<string, string>()
    ;(allCategories || []).forEach((c) => {
      categoryNameMap.set(c.id, c.name)
      categoryIdByName.set(c.name.toLowerCase().trim(), c.id)
    })

    interface CandidatePoolItem {
      id: string
      name: string
      category: string | null
      description: string | null
      rule_id: string
      rule_type: string
      priority: number
      target_spec_match: boolean
      has_attribute_on_both_sides: boolean
      specs: Record<string, string>
      /** Categoria de destino da regra que originou o candidato (C4). */
      rule_target_category?: string | null
    }

    // SIMILAR ≠ COMPATÍVEL.
    // Similar = mesma função/auxiliar; compatível = acessório que se conecta (outra RPC).
    // Quem já é acessório compatível deste produto nunca entra em ai_related_ids.
    const { data: compatRows } = await supabase
      .from('product_compatibilities')
      .select('accessory_id')
      .eq('product_id', productId)
    const compatAccessoryIds = (compatRows || []).map((r: any) => r.accessory_id).filter(Boolean)

    const candidatePool: CandidatePoolItem[] = []
    const excludedIds = new Set<string>([
      productId,
      ...rejectedIds,
      ...manualIds,
      ...compatAccessoryIds,
    ])

    /** Categoria de destino efetiva de uma regra, considerando a direção invertida. */
    const destinoDaRegra = (rule: any): string | null =>
      (rule.is_inverted ? rule.categoria_origem : rule.categoria_alvo) || null

    // Categoria cujo relacionamento interno já é decidido por EQUIVALENTE.
    // Ali o fallback de mesma categoria não pode rodar, senão uma bateria sem
    // complemento provado recebe outra bateria de montagem diferente como
    // "similar" (NP-FZ100 junto de V-Mount) — o oposto da regra do Patrick.
    const categoriaTemEquivalente =
      activeRules.some((r: any) => r.tipo_relacao === 'equivalente') ||
      (mainCategoryId
        ? (
            await supabase
              .from('related_product_rules' as any)
              .select('id')
              .eq('ativa', true)
              .eq('tipo_relacao', 'equivalente')
              .eq('categoria_origem', mainCategoryId)
              .limit(1)
          ).data?.length
          ? true
          : false
        : false)

    for (const rule of activeRules) {
      if (!mainCategoryId) continue

      // C3 (original) — SIMILAR = MESMA FUNÇÃO: o candidato a similar saía da MESMA
      // categoria do produto, porque a categoria-alvo da regra (ex.: Cameras →
      // Lenses) é por definição outra função. Isso continua valendo para 'similar'.
      //
      // C4 (06/12/2026) — COMPLEMENTAR NÃO É SIMILAR: o complemento é justamente o
      // produto de OUTRA categoria que se usa junto (Tripods & Rigs → Cameras). Com
      // mainCategoryId fixo, o complemento nunca saía da categoria de origem: o
      // tripé trazia tripé (67 produtos sem relacionamento). O destino do candidato
      // passa a ser a categoria da regra, respeitando a inversão da bidirecional.
      // 'equivalente' fica FORA daqui: é decidido por apply_equivalentes() no banco,
      // e as regras equivalentes nem chegam a este laço (ver filtro acima).
      // C4b (06/12/2026): a tabela NÃO tem tipo 'similar'. Todo tipo existente
      // (complemento, essencial, licenca, suporte) relaciona categorias DIFERENTES —
      // Cameras→Lenses, Memory Cards→Card Readers. Fixar mainCategoryId em qualquer
      // um deles produz pares sem sentido: a Canon C80 recebia uma Blackmagic como
      // "essencial" e a IA, vendo contradição, devolvia lista vazia. O destino é
      // sempre a categoria da regra; só o fallback de mesma categoria usa mainCategoryId.
      const destinoRule = destinoDaRegra(rule)
      const destinoCatId = destinoRule || mainCategoryId
      const targetCatId = destinoCatId
      // C4: o fallback por NOME tem de ser o nome da categoria de DESTINO. Se caísse
      // no nome do produto principal, a busca por `category.ilike.%Tripods%` rodaria
      // para uma regra cujo destino é Cameras — e o filtro final (por category_id)
      // descartaria tudo em silêncio.
      const targetCatName =
        categoryNameMap.get(destinoCatId) ||
        (destinoCatId === mainCategoryId ? mainProduct.category || '' : '')
      // C5b (07/12/2026) — O CORTE VEM ANTES DO FILTRO. Com o filtro da regra
      // valendo, cortar 12 candidatos por ORDEM ALFABÉTICA escolhe os errados: a
      // NP-FZ100 recebia os 12 primeiros de Cameras (todos URSA, V-Mount), o
      // filtro reprovava os 12 e a lista saía VAZIA, embora 38 câmeras do
      // catálogo aceitem NP-FZ100. Em regra com spec, varre a categoria inteira
      // (Cameras = 321) e deixa o filtro separar.
      const filtroDeclarado: any = rule.filtros_compatibilidade || {}
      const temFiltroDeSpec =
        typeof filtroDeclarado?.spec === 'string' && filtroDeclarado.spec.trim() !== ''
      const limitCandidates = temFiltroDeSpec ? 800 : Math.max(rule.max_sugestoes * 4, 12)

      // Buscar produtos da categoria alvo (pelo category_id ou pelo nome da categoria)
      // C3: order by explícito (sem ele o "limit" devolvia sempre os primeiros
      // registros da tabela) e nunca acessório (acessório é território do
      // vínculo de compatibilidade, não do similar).
      let query = supabase
        .from('products')
        .select('id, name, description, category, category_id')
        .neq('id', productId)
        .eq('is_discontinued', false)
        .eq('is_accessory', false)
        .order('name', { ascending: true })
        .order('id', { ascending: true })

      if (targetCatId) {
        // C4: sem o casamento literal o filtro por category_id descarta o candidato
        // em silêncio e a regra parece "respeitada" sem produzir nada.
        if (targetCatName && targetCatName.trim() !== '') {
          query = query.or(`category_id.eq.${targetCatId},category.ilike.%${targetCatName}%`)
        } else {
          query = query.eq('category_id', targetCatId)
        }
      } else if (targetCatName) {
        query = query.ilike('category', `%${targetCatName}%`)
      } else {
        continue
      }

      const { data: targetCandidatesRaw } = await query.limit(limitCandidates)
      // C3/C4: o candidato tem de estar na categoria de DESTINO da regra. Para
      // 'similar' o destino é a própria categoria do produto; para 'complemento' é
      // a categoria da regra (já invertida quando bidirecional).
      const targetCandidates = (targetCandidatesRaw || []).filter(
        (c: any) => !targetCatId || c.category_id === targetCatId,
      )
      if (targetCandidates.length === 0) continue

      // ------------------------------------------------------------
      // FILTRO DECLARADO NA REGRA (C5, 07/12/2026)
      // Antes: `const filterCfg = {}` e `specField = null`. O filtro que a regra
      // declara em related_product_rules.filtros_compatibilidade era descartado,
      // então a regra {spec:'battery_system', match:'equal'} aceitava QUALQUER item
      // da categoria de destino — a NP-FZ100 recebia softbox E-Image e viewfinder
      // URSA, dois produtos que não aceitam essa bateria.
      // A decisão agora é do banco (compat_filter_verdicts), que sabe comparar
      // montagem de bateria (battery_mount_key) e slot de mídia (media_compatible);
      // aqui só se aplica o veredito. Igualdade de texto crua não serve: a ficha
      // grava "Canon BP-820" e "BP-820", "V-Mount (placa V-Lock)" e "V-Mount".
      // ------------------------------------------------------------
      const filterCfg: any = rule.filtros_compatibilidade || {}
      const specField: string | null =
        typeof filterCfg?.spec === 'string' && filterCfg.spec.trim() !== '' ? filterCfg.spec : null
      const targetSpecField: string | null =
        typeof filterCfg?.target_spec === 'string' && filterCfg.target_spec.trim() !== ''
          ? filterCfg.target_spec
          : specField
      // quando_falta: 'excluir' = regra que exige PROVA. Sem o atributo nos dois
      // lados, ou com atributo que não casa, o candidato não entra. É o caso de
      // bateria -> equipamento: não provar que aceita a bateria é motivo para não
      // relacionar. Padrão 'incluir' = comportamento anterior (entra marcado e a
      // IA decide), usado pelas regras que ainda não têm o atributo no catálogo.
      const strict: boolean = filterCfg?.quando_falta === 'excluir'

      // Se há filtro de compatibilidade, buscar specs dos candidatos no product_cache
      const candIds = targetCandidates.map((c) => c.id).filter((id) => !excludedIds.has(id))
      let candSpecsMap: Record<string, Record<string, string>> = {}
      let verdictsMap: Record<string, { veredito: string; detalhe: string }> = {}
      if (candIds.length > 0) {
        const { data: cSpecs } = await supabase
          .from('product_cache')
          .select('product_id, spec_key, spec_value')
          .in('product_id', candIds)
        if (cSpecs) {
          for (const cs of cSpecs) {
            if (!candSpecsMap[cs.product_id]) candSpecsMap[cs.product_id] = {}
            if (cs.spec_key) candSpecsMap[cs.product_id][cs.spec_key] = cs.spec_value
          }
        }

        if (specField) {
          const { data: vRows, error: vErr } = await supabase.rpc('compat_filter_verdicts', {
            p_main: productId,
            p_cands: candIds,
            p_filter: filterCfg,
          })
          if (vErr) {
            // Sem veredito não se inventa match: cai no ramo 'sem_atributo' e
            // respeita quando_falta. Nunca aceitar tudo em silêncio.
            console.error('[filtro] falha ao avaliar filtro da regra:', vErr.message)
          } else {
            for (const v of (vRows || []) as any[]) {
              verdictsMap[v.cand] = { veredito: v.veredito, detalhe: v.detalhe }
            }
          }
        }
      }

      for (const cand of targetCandidates) {
        if (excludedIds.has(cand.id)) continue

        const candSpecs = candSpecsMap[cand.id] || {}

        let match = false
        let hasBoth = false

        if (!specField) {
          // Regra sem filtro de spec (ex.: Tripés para Câmeras)
          match = true
          hasBoth = false
        } else {
          const verdict = verdictsMap[cand.id]?.veredito
          if (verdict === 'match') {
            // atributo presente dos dois lados e casou
            match = true
            hasBoth = true
          } else if (verdict === 'no_match') {
            // atributo presente dos dois lados e NÃO casou. Em regra que exige
            // prova isso é incompatibilidade: sai da lista. Nas outras, entra
            // rebaixado (a IA vê MatchSpec: NÃO) — comportamento anterior.
            if (strict) continue
            match = false
            hasBoth = true
          } else {
            // sem_atributo (ou falha ao avaliar): depende da política da regra
            if (strict) continue
            match = true
            hasBoth = false
          }
        }

        candidatePool.push({
          id: cand.id,
          name: cand.name,
          category: cand.category,
          description: cand.description,
          rule_id: rule.id,
          rule_type: rule.tipo_relacao,
          priority: rule.prioridade || 10,
          target_spec_match: match,
          has_attribute_on_both_sides: hasBoth,
          specs: candSpecs,
          rule_target_category: destinoCatId,
        })
      }
    }

    // C4 (06/12/2026) — FALLBACK SÓ PARA O SLOT "similar", NUNCA PARA O COMPLEMENTO.
    // Contexto: sem candidato nenhum, o pipeline limpava ai_related_ids e o produto
    // ficava sem relacionamento. O fallback preenche esse vazio com produtos da MESMA
    // categoria, rotulados rule_type 'similar' e rule_id 'mesma_categoria'.
    //
    // Por que ele não mascara a correção do complemento: a categoria do complemento
    // corrigida só sai vazia quando a categoria de destino não tem produto elegível
    // (ex.: só acessórios). Nesses casos não existe "use junto" verdadeiro a oferecer,
    // e o fallback NÃO inventa um: ele devolve mesma categoria, com regra explícita
    // 'mesma_categoria' e tipo 'similar' na meta — nunca 'complementar'. Se a categoria
    // de destino tiver QUALQUER produto não-descontinuado, o pool do complemento não
    // fica vazio e o fallback nem roda.
    //
    // Critério: só entra quando (a) o pool inteiro ficou vazio E (b) o produto tem
    // categoria E (c) a categoria dele tem ao menos um outro produto elegível — é a
    // única saída honesta para "não há com o que relacionar por regra".
    if (candidatePool.length === 0 && mainCategoryId && !categoriaTemEquivalente) {
      const { data: sameCat } = await supabase
        .from('products')
        .select('id, name, description, category, category_id')
        .neq('id', productId)
        .eq('category_id', mainCategoryId)
        .eq('is_discontinued', false)
        .eq('is_accessory', false)
        .order('name', { ascending: true })
        .order('id', { ascending: true })
        .limit(20)

      for (const cand of sameCat || []) {
        if (excludedIds.has(cand.id)) continue
        candidatePool.push({
          id: cand.id,
          name: cand.name,
          category: cand.category,
          description: cand.description,
          rule_id: 'mesma_categoria',
          rule_type: 'similar',
          priority: 50,
          target_spec_match: false,
          has_attribute_on_both_sides: false,
          specs: {},
        })
      }
    }

    // C1/C2: compatibilidade sai da MESMA RPC que a revisão do catálogo usa.
    // Uma versão só, sem IA, gravando sempre em `sugerido`.
    const applyCompat = async () => {
      try {
        const { data: compatApplied, error: compatErr } = await supabase.rpc(
          'apply_suggested_compatibilities',
          { p_product_id: productId },
        )
        if (compatErr) {
          console.error('[compat] falha ao aplicar sugestões:', compatErr.message)
          return { applied: null, error: compatErr.message }
        }
        return { applied: compatApplied, error: null }
      } catch (e: any) {
        console.error('[compat] exceção ao aplicar sugestões:', e?.message)
        return { applied: null, error: e?.message || 'erro ao aplicar compatibilidades' }
      }
    }

    /**
     * EQUIVALENTE — decidido no banco (public.apply_equivalentes).
     * Aqui só disparamos e lemos o resultado: a decisão de quem é equivalente de quem
     * não passa por IA, e o motivo gravado vem do match, não de texto gerado.
     */
    const applyEquivalentes = async () => {
      try {
        const { data, error } = await supabase.rpc('apply_equivalentes', {
          p_product_id: productId,
        })
        if (error) {
          console.error('[equiv] falha ao aplicar equivalentes:', error.message)
          return { applied: null, error: error.message, ids: [], meta: {} }
        }

        // relê o que ficou gravado (equivalente + complementares preservados)
        const { data: row } = await supabase
          .from('products')
          .select('ai_related_ids, ai_related_meta')
          .eq('id', productId)
          .maybeSingle()

        return {
          applied: data,
          error: null,
          ids: (row?.ai_related_ids as string[]) || [],
          meta: (row?.ai_related_meta as Record<string, any>) || {},
        }
      } catch (e: any) {
        console.error('[equiv] exceção ao aplicar equivalentes:', e?.message)
        return {
          applied: null,
          error: e?.message || 'erro ao aplicar equivalentes',
          ids: [],
          meta: {},
        }
      }
    }

    if (candidatePool.length === 0) {
      const compat = await applyCompat()

      const { error: emptyUpdateError } = await supabase
        .from('products')
        .update({ ai_related_ids: [], ai_related_meta: {} })
        .eq('id', productId)
      if (emptyUpdateError) {
        console.error('[related] falha ao limpar similares:', emptyUpdateError.message)
      }

      // equivalente entra DEPOIS da limpeza, senão o UPDATE acima apagaria o resultado
      const equiv = await applyEquivalentes()

      return new Response(
        JSON.stringify({
          success: true,
          ai_related_ids: equiv.ids,
          ai_related_meta: equiv.meta,
          total_candidates_analyzed: 0,
          compat_applied: compat.applied,
          compat_error: compat.error,
          equivalentes_applied: equiv.applied,
          equivalentes_error: equiv.error,
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      )
    }

    // Limitar candidatos enviados à IA para um conjunto enxuto (máximo 20 itens)
    // Dando preferência a:
    // 1) target_spec_match = true
    // 2) menor prioridade da regra
    const sortedPool = [...candidatePool].sort((a, b) => {
      if (a.target_spec_match && !b.target_spec_match) return -1
      if (!a.target_spec_match && b.target_spec_match) return 1
      return a.priority - b.priority
    })

    // C4 — com o complemento saindo da categoria correta, uma única categoria de
    // destino pode encher o pool (Cameras tem 301 produtos) e empurrar as outras
    // regras para fora do corte de 20: o tripé voltaria só com câmeras e sem áudio.
    // Distribui o corte por categoria de destino, mantendo a ordem de prioridade.
    const destinosComRegra = Array.from(
      new Set(
        activeRules.map((r: any) => destinoDaRegra(r) || mainCategoryId).filter((c: any) => !!c),
      ),
    )
    const cotaPorDestino = Math.max(1, Math.ceil(20 / Math.max(1, destinosComRegra.length)))
    const vistosPorDestino = new Map<string, number>()
    const selecionados: CandidatePoolItem[] = []

    // Desduplicar por ID mantendo a melhor regra
    const uniquePoolMap = new Map<string, CandidatePoolItem>()
    for (const item of sortedPool) {
      if (!uniquePoolMap.has(item.id)) {
        uniquePoolMap.set(item.id, item)
      }
    }

    for (const item of Array.from(uniquePoolMap.values())) {
      if (selecionados.length >= 20) break
      const chave = item.rule_target_category || 'sem_categoria'
      const usados = vistosPorDestino.get(chave) || 0
      if (usados >= cotaPorDestino) continue
      vistosPorDestino.set(chave, usados + 1)
      selecionados.push(item)
    }
    // Completa as vagas que sobraram (destinos com menos produtos que a cota)
    if (selecionados.length < 20) {
      const jaSelecionados = new Set(selecionados.map((i) => i.id))
      for (const item of Array.from(uniquePoolMap.values())) {
        if (selecionados.length >= 20) break
        if (jaSelecionados.has(item.id)) continue
        selecionados.push(item)
      }
    }
    const finalCandidates = selecionados.slice(0, 20)

    // ============================================================
    // CAMADA 3 — IA ranqueia e gera justificativa curta por item
    // ============================================================
    const rankSystemPrompt = `Você é um engenheiro sênior de soluções audiovisuais profissionais.
Sua missão é AVALIAR e RANQUEAR os candidatos pré-selecionados para o Produto Principal.
Os candidatos vêm das regras de relacionamento da categoria do produto, não de uma
comparação de substitutos: "essencial" e "complemento" aqui significam ACESSÓRIO OU
EQUIPAMENTO QUE SE USA JUNTO (lente, tripé, bateria, mídia, monitor, transmissor), e
não concorrente. Só descarte um candidato quando ele for fisicamente incompatível com o
produto principal — nunca por ser de outra categoria ou de outro fabricante.

REGRAS ESTRITAS:
1. Você DEVE escolher SOMENTE itens da lista "CANDIDATOS PRÉ-SELECIONADOS". É PROIBIDO inventar IDs ou sugerir produtos fora da lista. Itens de fora serão sumariamente descartados.
2. Para cada item selecionado, forneça:
   - "id": string com o UUID exato do candidato
   - "confidence": "alta" | "media" | "baixa"
     * "alta": quando a compatibilidade é 100% garantida (ex: bateria do mesmo sistema, bocal idêntico, licença compatível).
     * "media": quando o item é altamente complementar/pertinente mas a spec exata não foi conferida ou é um acessório amplo.
     * "baixa": quando há dúvida sobre compatibilidade física/versão de firmware ou faltam dados técnicos.
   - "reason": justificativa técnica curta em português (ex.: "Bateria NP-FZ100 com sistema compatível", "Lente mount Sony E com cobertura Full Frame", "Cartão SDXC UHS-II para gravação 4K").
3. Ordene o array "ranked_suggestions" do mais essencial/relevante para o menos essencial.
5. Devolver "ranked_suggestions" VAZIO é resposta inválida quando a lista de candidatos não está vazia: escolha os que fizerem sentido e marque "baixa" nos duvidosos.
4. Responda APENAS com um objeto JSON:
{
  "ranked_suggestions": [
    { "id": "uuid", "confidence": "alta", "reason": "..." }
  ]
}`

    const rankUserPrompt = `PRODUTO PRINCIPAL:
ID: ${mainProduct.id}
Nome: ${mainProduct.name}
Categoria: ${mainProduct.category || 'N/A'}
Atributos extraídos: ${JSON.stringify(extractedSpecs)}
Descrição: ${mainProduct.description || 'N/A'}

CANDIDATOS PRÉ-SELECIONADOS:
${finalCandidates
  .map(
    (c) =>
      `- ID: ${c.id} | Nome: ${c.name} | Cat: ${c.category || 'N/A'} | Tipo: ${c.rule_type}${c.has_attribute_on_both_sides ? ` | MatchSpec: ${c.target_spec_match ? 'SIM' : 'NÃO'}` : ''}`,
  )
  .join('\n')}`

    const openAiResponse = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${openAiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        messages: [
          { role: 'system', content: rankSystemPrompt },
          { role: 'user', content: rankUserPrompt },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.2,
      }),
    })

    if (!openAiResponse.ok) {
      const errText = await openAiResponse.text()
      console.error('Erro na chamada de ranking OpenAI:', errText)
      throw new Error('Falha ao comunicar com a inteligência artificial para ranqueamento.')
    }

    const aiData = await openAiResponse.json()
    const aiContent = aiData.choices?.[0]?.message?.content || '{}'

    let rankedSuggestions: RankedCandidate[] = []
    try {
      const parsed = JSON.parse(aiContent)
      if (Array.isArray(parsed.ranked_suggestions)) {
        rankedSuggestions = parsed.ranked_suggestions
      }
    } catch (e: any) {
      console.error('Erro ao decodificar ranking da IA:', e)
      throw new Error('Resposta da IA em formato inválido.')
    }

    // Filtrar estritamente apenas candidatos presentes no pool pré-selecionado (fora não entra)
    const validCandidateMap = new Map(finalCandidates.map((c) => [c.id, c]))
    const finalAiRelatedIds: string[] = []
    const aiRelatedMeta: Record<
      string,
      {
        tipo: string
        confidence: 'alta' | 'media' | 'baixa'
        reason: string
        rule_id: string | null
      }
    > = {}

    // C4 — O SITE PRECISA SEPARAR "USE JUNTO" DE "PODE SUBSTITUIR".
    // apply_equivalentes() já grava tipo='equivalente'. Aqui o vínculo complementar
    // passa a gravar tipo='complementar' (mesmo vocabulário do legado, que é o que o
    // front lê). 'similar' é o fallback de mesma categoria, que não é nem um nem outro.
    // O equivalente NUNCA é gravado por este caminho — ele é sobrescrito no banco.
    for (const item of rankedSuggestions) {
      if (!item.id || !validCandidateMap.has(item.id)) {
        // Ignora qualquer item fora do conjunto
        continue
      }
      if (finalAiRelatedIds.includes(item.id)) continue

      const poolItem = validCandidateMap.get(item.id)!
      let confidence: 'alta' | 'media' | 'baixa' =
        item.confidence === 'alta' || item.confidence === 'media' || item.confidence === 'baixa'
          ? item.confidence
          : 'media'

      // Se a regra determinística casou specs dos dois lados com perfeição, garantir nível 'alta'
      if (poolItem.target_spec_match && poolItem.has_attribute_on_both_sides) {
        confidence = 'alta'
      } else if (!poolItem.target_spec_match && poolItem.has_attribute_on_both_sides) {
        // Se tinha spec dos dois lados e não bateu, rebaixa para baixa
        confidence = 'baixa'
      }

      finalAiRelatedIds.push(item.id)
      const tipoVinculo =
        poolItem.rule_id === 'mesma_categoria'
          ? 'similar'
          : poolItem.rule_type === 'complemento' || poolItem.rule_type === 'similar'
            ? 'complementar'
            : poolItem.rule_type
      aiRelatedMeta[item.id] = {
        tipo: tipoVinculo,
        confidence,
        reason: item.reason || 'Produto complementar selecionado por inteligência artificial.',
        rule_id: poolItem.rule_id || null,
      }
    }

    // C4c (06/12/2026) — A IA NÃO É A DECISÃO, É O RANQUEAMENTO.
    // Medido: no MESMO produto (tripé LS-PRO80C) a gpt-4o-mini devolveu
    // ranked_suggestions: [] em 2 de 3 chamadas e 5 itens na terceira, com o mesmo
    // pool de 20 candidatos. Lista vazia apagava o relacionamento que a REGRA já
    // tinha decidido — o produto ficava sem "use junto" por instabilidade do modelo.
    // Quando a IA devolve vazio, o pool determinístico (já filtrado por categoria de
    // destino e ordenado por prioridade da regra) preenche até max_sugestoes por
    // destino, com confidence 'media' e motivo derivado do par de categorias.
    if (finalAiRelatedIds.length === 0 && finalCandidates.length > 0) {
      const motivoPorTipo = (tipo: string, destinoNome: string): string => {
        if (tipo === 'complemento')
          return `Complementar: pertence a ${destinoNome}, categoria que se usa junto.`
        if (tipo === 'essencial')
          return `Essencial: item de ${destinoNome} necessário para operar o equipamento.`
        if (tipo === 'licenca') return `Licença de ${destinoNome} aplicável a este equipamento.`
        if (tipo === 'suporte') return `Suporte: item de ${destinoNome} para leitura/uso da mídia.`
        return `Relacionado: item de ${destinoNome}.`
      }
      const TETO_FALLBACK = 6
      const usadosPorDestino = new Map<string, number>()
      for (const poolItem of finalCandidates) {
        if (finalAiRelatedIds.length >= TETO_FALLBACK) break
        if (finalAiRelatedIds.includes(poolItem.id)) continue
        const chave = poolItem.rule_target_category || 'sem_categoria'
        // max_sugestoes da regra é o limite natural por destino; 2 é o padrão da tabela.
        const limite = Math.max(1, poolItem.priority === 50 ? 1 : 2)
        const usados = usadosPorDestino.get(chave) || 0
        if (usados >= limite) continue
        usadosPorDestino.set(chave, usados + 1)
        finalAiRelatedIds.push(poolItem.id)
        aiRelatedMeta[poolItem.id] = {
          tipo:
            poolItem.rule_id === 'mesma_categoria'
              ? 'similar'
              : poolItem.rule_type === 'complemento' || poolItem.rule_type === 'similar'
                ? 'complementar'
                : poolItem.rule_type,
          confidence: 'media',
          reason: motivoPorTipo(
            poolItem.rule_type,
            categoryNameMap.get(poolItem.rule_target_category || '') || 'categoria relacionada',
          ),
          rule_id: poolItem.rule_id || null,
        }
      }
    }

    // C5c (07/12/2026) — TETO POR DESTINO NO RESULTADO DA IA.
    // Com o filtro valendo, a NP-FZ100 passou a listar 20 câmeras (todas NP-FZ100):
    // certo no par, errado no volume. O catálogo nunca passou de 6 itens em
    // ai_related_ids (média 2,8) e a regra declara max_sugestoes. Corta por destino
    // respeitando o max_sugestoes da regra que originou o item, com teto global 6.
    const maxPorRegra = new Map<string, number>()
    activeRules.forEach((r: any) => maxPorRegra.set(r.id, Math.max(1, r.max_sugestoes || 3)))
    const TETO_GLOBAL = 6
    const contagemPorDestino = new Map<string, number>()
    const idsFinais: string[] = []
    for (const id of finalAiRelatedIds) {
      if (idsFinais.length >= TETO_GLOBAL) break
      const poolItem = validCandidateMap.get(id)
      const chave = poolItem?.rule_target_category || 'sem_categoria'
      const limite =
        poolItem?.rule_id === 'mesma_categoria' ? 1 : maxPorRegra.get(poolItem?.rule_id || '') || 3
      const usados = contagemPorDestino.get(chave) || 0
      if (usados >= limite) continue
      contagemPorDestino.set(chave, usados + 1)
      idsFinais.push(id)
    }

    // 5. Persistir em products: ai_related_ids + ai_related_meta (similares da IA)
    //    O equivalente entra logo depois: ele é decidido no banco, não pela IA.
    const { error: updateError } = await supabase
      .from('products')
      .update({
        ai_related_ids: idsFinais,
        ai_related_meta: Object.fromEntries(
          idsFinais.filter((id) => aiRelatedMeta[id]).map((id) => [id, aiRelatedMeta[id]]),
        ),
      })
      .eq('id', productId)

    if (updateError) {
      console.error('Erro ao atualizar ai_related_ids/meta em products:', updateError)
      throw new Error('Não foi possível salvar os produtos relacionados no banco de dados.')
    }

    // Compatibilidade também neste caminho: os dois pipelines rodam juntos,
    // tanto pelo cadastro (individual, lote, importação) quanto na edição.
    const compat = await applyCompat()
    const equiv = await applyEquivalentes()

    return new Response(
      JSON.stringify({
        success: true,
        productId,
        ai_related_ids: equiv.ids,
        ai_related_meta: equiv.meta,
        extracted_specs: extractedSpecs,
        total_candidates_analyzed: finalCandidates.length,
        compat_applied: compat.applied,
        compat_error: compat.error,
        equivalentes_applied: equiv.applied,
        equivalentes_error: equiv.error,
      }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    )
  } catch (error: any) {
    console.error('Erro inesperado em generate-related-products:', error)
    return new Response(
      JSON.stringify({ error: error.message || 'Ocorreu um erro interno no servidor.' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    )
  }
})
