import { useCallback, useEffect, useMemo, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { AdminLayout } from '@/components/admin/AdminLayout'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { useToast } from '@/hooks/use-toast'
import { compatibilityService, type PendingSuggestion } from '@/services/compatibilityService'

/**
 * FILA GLOBAL de sugestões de compatibilidade (status 'sugerido').
 *
 * Por que esta tela existe (23/11/2026): a revisão só existia DENTRO do
 * formulário de um produto (`CompatibilitySection`). Quem não soubesse qual
 * produto abrir não tinha como encontrar os vínculos pendentes — 390 linhas
 * ficaram sem lugar de revisão. Pergunta do Patrick: "onde eu encontro?".
 * A resposta era: em nenhum lugar. Esta página é o lugar.
 *
 * Aprovar aqui faz o acessório aparecer no site (a política pública lê só
 * `status = 'aprovado'`). Rejeitar mantém fora do site. Nada é apagado: a
 * decisão é reversível por quem tem acesso ao banco.
 */
export default function AdminCompatibilityReviewPage() {
  const { toast } = useToast()
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [rows, setRows] = useState<PendingSuggestion[]>([])
  const [selecionados, setSelecionados] = useState<Set<string>>(new Set())
  const [term, setTerm] = useState('')

  const recarregar = useCallback(async () => {
    setLoading(true)
    try {
      const lista = await compatibilityService.fetchPendingSuggestions(500)
      setRows(lista)
      setSelecionados(new Set())
    } catch (e: any) {
      toast({
        title: 'Erro ao carregar sugestões',
        description: e?.message || 'Tente novamente.',
        variant: 'destructive',
      })
    } finally {
      setLoading(false)
    }
  }, [toast])

  useEffect(() => {
    recarregar()
  }, [recarregar])

  const filtradas = useMemo(() => {
    const t = term.trim().toLowerCase()
    if (!t) return rows
    return rows.filter(
      (r) =>
        (r.mainName || '').toLowerCase().includes(t) ||
        (r.mainSku || '').toLowerCase().includes(t) ||
        (r.accName || '').toLowerCase().includes(t) ||
        (r.accSku || '').toLowerCase().includes(t) ||
        (r.justificativa || '').toLowerCase().includes(t),
    )
  }, [rows, term])

  const todosMarcados = filtradas.length > 0 && filtradas.every((r) => selecionados.has(r.id))

  const alternarTodos = () => {
    const novo = new Set(selecionados)
    if (todosMarcados) filtradas.forEach((r) => novo.delete(r.id))
    else filtradas.forEach((r) => novo.add(r.id))
    setSelecionados(novo)
  }

  const alternar = (id: string) => {
    const novo = new Set(selecionados)
    if (novo.has(id)) novo.delete(id)
    else novo.add(id)
    setSelecionados(novo)
  }

  const decidir = async (ids: string[], status: 'aprovado' | 'rejeitado') => {
    if (ids.length === 0) return
    const verbo = status === 'aprovado' ? 'aprovar' : 'rejeitar'
    if (
      !window.confirm(
        `Confirma ${verbo} ${ids.length} ${ids.length === 1 ? 'vínculo' : 'vínculos'}?` +
          (status === 'aprovado' ? '\n\nAprovados passam a aparecer no site.' : ''),
      )
    ) {
      return
    }
    setBusy(true)
    try {
      await compatibilityService.setManyLinksStatus(ids, status)
      toast({
        title: status === 'aprovado' ? 'Vínculos aprovados' : 'Sugestões rejeitadas',
        description: `${ids.length} ${ids.length === 1 ? 'vínculo atualizado' : 'vínculos atualizados'}.`,
      })
      await recarregar()
    } catch (e: any) {
      toast({
        title: 'Não foi possível atualizar',
        description: e?.message || 'Tente novamente.',
        variant: 'destructive',
      })
    } finally {
      setBusy(false)
    }
  }

  const marcados = Array.from(selecionados)

  return (
    <AdminLayout breadcrumb="Revisar Compatibilidade">
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight">Revisar sugestões</h1>
            <p className="text-muted-foreground mt-1">
              Vínculos de compatibilidade que a rotina automática propôs e ninguém decidiu. Aprovar
              faz o acessório aparecer no site.
            </p>
          </div>
          <Button variant="outline" onClick={recarregar} disabled={loading || busy}>
            {loading ? (
              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            ) : (
              <RefreshCw className="w-4 h-4 mr-2" />
            )}
            Recarregar
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-3 p-4 border rounded-lg bg-muted/5">
          <Input
            placeholder="Filtrar por produto, SKU ou justificativa..."
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            className="max-w-md"
          />
          <span className="text-sm text-muted-foreground">
            {filtradas.length} pendente{filtradas.length === 1 ? '' : 's'}
            {selecionados.size > 0 ? ` · ${selecionados.size} marcado(s)` : ''}
          </span>
          <div className="ml-auto flex gap-2">
            <Button
              variant="outline"
              disabled={marcados.length === 0 || busy}
              onClick={() => decidir(marcados, 'rejeitado')}
            >
              Rejeitar marcados
            </Button>
            <Button
              disabled={marcados.length === 0 || busy}
              onClick={() => decidir(marcados, 'aprovado')}
            >
              Aprovar marcados
            </Button>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground py-8">
            <Loader2 className="w-4 h-4 animate-spin" /> Carregando sugestões...
          </div>
        ) : filtradas.length === 0 ? (
          <p className="text-sm text-muted-foreground py-8">
            {rows.length === 0
              ? 'Nenhuma sugestão pendente. Tudo revisado.'
              : 'Nenhum resultado para este filtro.'}
          </p>
        ) : (
          <div className="border rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-muted/40">
                <tr>
                  <th className="p-3 w-10">
                    <Checkbox checked={todosMarcados} onCheckedChange={alternarTodos} />
                  </th>
                  <th className="p-3 text-left font-semibold">Produto principal</th>
                  <th className="p-3 text-left font-semibold">Acessório</th>
                  <th className="p-3 text-left font-semibold">Justificativa</th>
                  <th className="p-3 text-left font-semibold">Criado em</th>
                  <th className="p-3 text-right font-semibold">Decisão</th>
                </tr>
              </thead>
              <tbody>
                {filtradas.map((r) => (
                  <tr key={r.id} className="border-t">
                    <td className="p-3">
                      <Checkbox
                        checked={selecionados.has(r.id)}
                        onCheckedChange={() => alternar(r.id)}
                      />
                    </td>
                    <td className="p-3">
                      <div className="font-medium">{r.mainName}</div>
                      {r.mainSku && (
                        <div className="text-xs text-muted-foreground">{r.mainSku}</div>
                      )}
                    </td>
                    <td className="p-3">
                      <div className="font-medium">{r.accName}</div>
                      <div className="text-xs text-muted-foreground">
                        {r.accSku || '—'}
                        {r.accDescontinuado && (
                          <span className="ml-2 text-amber-600 font-semibold">descontinuado</span>
                        )}
                      </div>
                    </td>
                    <td className="p-3 text-xs text-muted-foreground max-w-[280px]">
                      {r.justificativa || '—'}
                    </td>
                    <td className="p-3 text-xs text-muted-foreground whitespace-nowrap">
                      {new Date(r.createdAt).toLocaleDateString('pt-BR')}
                    </td>
                    <td className="p-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => decidir([r.id], 'aprovado')}
                        className="text-emerald-600 hover:text-emerald-500 font-semibold text-xs mr-3 disabled:opacity-50"
                      >
                        Aprovar
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => decidir([r.id], 'rejeitado')}
                        className="text-muted-foreground hover:text-destructive font-semibold text-xs disabled:opacity-50"
                      >
                        Rejeitar
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p className="text-xs text-muted-foreground">
          Aprovar ou rejeitar aqui não apaga nada: o vínculo muda de status e pode ser revisto no
          formulário do produto. Sugestões cuja regra não existe mais continuam na lista — rejeitar
          é a ação correta para elas.
        </p>
      </div>
    </AdminLayout>
  )
}
