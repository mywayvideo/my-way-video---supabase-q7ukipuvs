import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase/client'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  Loader2,
  TrendingUp,
  Search,
  MousePointerClick,
  Eye,
  Users,
  MessageCircle,
} from 'lucide-react'

type LinhaPainel = {
  dia: string
  sessoes: number | null
  sessoes_organicas: number | null
  usuarios_totais: number | null
  usuarios_ativos: number | null
  pageviews: number | null
  busca_interna: number | null
  ver_produto: number | null
  pedido_consulta: number | null
  impressoes: number | null
  cliques: number | null
  posicao_media: number | null
  termos_top10: number | null
}

const num = (v: number | null | undefined) => (v === null || v === undefined ? 0 : Number(v))
const br = (v: number | null | undefined) => num(v).toLocaleString('pt-BR')
// Ausência de medição NÃO é zero: o Search Console publica com 2 a 3 dias de atraso
// e o dia de hoje ainda está em andamento. Zero é um número; "sem medição" é outro.
const med = (v: number | null | undefined) =>
  v === null || v === undefined ? '—' : Number(v).toLocaleString('pt-BR')

function diaBR(iso: string) {
  const [a, m, d] = iso.split('-')
  return `${d}/${m}`
}

function Indicador({
  titulo,
  valor,
  sufixo,
  origem,
  ajuda,
  icone,
}: {
  titulo: string
  valor: string
  sufixo?: string
  origem: string
  ajuda: string
  icone: React.ReactNode
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">{titulo}</CardTitle>
        <div className="text-muted-foreground">{icone}</div>
      </CardHeader>
      <CardContent>
        <div className="text-2xl font-bold">
          {valor}
          {sufixo ? (
            <span className="text-sm font-normal text-muted-foreground ml-1">{sufixo}</span>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground mt-1">{ajuda}</p>
        <Badge variant="outline" className="mt-2 text-[10px]">
          {origem}
        </Badge>
      </CardContent>
    </Card>
  )
}

export function PainelMedicaoSeo() {
  const [linhas, setLinhas] = useState<LinhaPainel[]>([])
  const [termos, setTermos] = useState<
    { termo: string; cliques: number; impressoes: number; posicao: number }[]
  >([])
  const [carregando, setCarregando] = useState(true)
  const [erro, setErro] = useState('')

  useEffect(() => {
    let vivo = true
    ;(async () => {
      const { data, error } = await (supabase as any)
        .from('analytics_painel')
        .select('*')
        .order('dia', { ascending: false })
        .limit(30)

      if (!vivo) return
      if (error) {
        setErro('Não consegui ler os números de medição: ' + error.message)
        setCarregando(false)
        return
      }
      setLinhas((data || []) as LinhaPainel[])

      // termos: o que o Search Console registrou (guardado no detalhe do dia)
      const { data: det } = await (supabase as any)
        .from('analytics_snapshots')
        .select('detalhe')
        .eq('fonte', 'gsc')
        .eq('metrica', 'termos')
        .order('dia', { ascending: false })
        .limit(1)
      if (
        vivo &&
        det &&
        det[0] &&
        det[0].detalhe &&
        Array.isArray((det[0].detalhe as any).termos)
      ) {
        setTermos((det[0].detalhe as any).termos)
      }
      setCarregando(false)
    })()
    return () => {
      vivo = false
    }
  }, [])

  if (carregando) {
    return (
      <div className="flex items-center gap-2 text-muted-foreground py-8">
        <Loader2 className="w-4 h-4 animate-spin" /> Carregando números de busca…
      </div>
    )
  }

  if (erro) {
    return (
      <Card>
        <CardContent className="py-6 text-sm text-destructive">{erro}</CardContent>
      </Card>
    )
  }

  if (linhas.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Ainda não há número de busca</CardTitle>
          <CardDescription>
            Os números do Google Analytics e do Search Console aparecem aqui a partir do primeiro
            dia de coleta. A série é gravada uma vez por dia, então o painel não depende de o Google
            responder na hora em que você abre a tela.
          </CardDescription>
        </CardHeader>
      </Card>
    )
  }

  const hoje = linhas[0]
  const ontem = linhas[1]
  const variacao = (atual: number | null, anterior: number | null | undefined) => {
    if (!anterior) return null
    const d = ((num(atual) - num(anterior)) / num(anterior)) * 100
    return isFinite(d) ? d : null
  }
  const vSessoes = variacao(hoje.sessoes, ontem?.sessoes)
  const totalBusca = linhas.reduce((s, l) => s + num(l.busca_interna), 0)
  const totalConsulta = linhas.reduce((s, l) => s + num(l.pedido_consulta), 0)
  const totalCliques = linhas.reduce((s, l) => s + num(l.cliques), 0)

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <Indicador
          titulo="Sessões (último dia)"
          valor={br(hoje.sessoes)}
          origem="Google Analytics"
          ajuda={
            vSessoes === null
              ? 'Sem dia anterior para comparar'
              : `${vSessoes >= 0 ? '+' : ''}${vSessoes.toFixed(0)}% sobre o dia anterior`
          }
          icone={<Users className="w-4 h-4" />}
        />
        <Indicador
          titulo="Sessões orgânicas"
          valor={br(hoje.sessoes_organicas)}
          origem="Google Analytics"
          ajuda="Tráfego vindo de busca — é o número N1 do objetivo"
          icone={<TrendingUp className="w-4 h-4" />}
        />
        <Indicador
          titulo="Visitantes únicos"
          valor={br(hoje.usuarios_totais)}
          origem="Google Analytics"
          ajuda="Pessoas distintas que abriram o site no dia — metrica totalUsers do GA4."
          icone={<Users className="w-4 h-4" />}
        />
        <Indicador
          titulo="Cliques no Google"
          valor={br(totalCliques)}
          origem="Search Console"
          ajuda={
            hoje.impressoes === null || hoje.impressoes === undefined
              ? 'Search Console ainda não publicou este dia'
              : `${br(hoje.impressoes)} impressões no último dia registrado`
          }
          icone={<MousePointerClick className="w-4 h-4" />}
        />
        <Indicador
          titulo="Termos no top 10"
          valor={br(hoje.termos_top10)}
          origem="Search Console"
          ajuda={
            hoje.posicao_media === null || hoje.posicao_media === undefined
              ? 'Search Console ainda não publicou este dia'
              : `Posição média ${num(hoje.posicao_media).toFixed(1)} — número N3 do objetivo`
          }
          icone={<Search className="w-4 h-4" />}
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Indicador
          titulo="Buscas no site"
          valor={br(totalBusca)}
          origem="Eventos do site"
          sufixo="no período"
          ajuda="Busca interna registrada desde o primeiro dia de coleta"
          icone={<Search className="w-4 h-4" />}
        />
        <Indicador
          titulo="Produtos abertos"
          valor={br(linhas.reduce((s, l) => s + num(l.ver_produto), 0))}
          origem="Eventos do site"
          sufixo="no período"
          ajuda="Abertura de página de produto"
          icone={<Eye className="w-4 h-4" />}
        />
        <Indicador
          titulo="Pedidos de consulta"
          valor={br(totalConsulta)}
          origem="Eventos do site"
          sufixo="no período"
          ajuda="WhatsApp, consultor de IA ou orçamento"
          icone={<MessageCircle className="w-4 h-4" />}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Dia a dia</CardTitle>
          <CardDescription>
            Uma linha por dia coletado. A série começa quando a tag entrou no site, em 07/12/2026. O
            Search Console publica com 2 a 3 dias de atraso, por isso os últimos dias aparecem com
            "—" nas colunas do Google: é ausência de medição, não zero.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Dia</TableHead>
                  <TableHead className="text-right">Sessões</TableHead>
                  <TableHead className="text-right">Visitantes únicos</TableHead>
                  <TableHead className="text-right">Orgânicas</TableHead>
                  <TableHead className="text-right">Buscas</TableHead>
                  <TableHead className="text-right">Produtos</TableHead>
                  <TableHead className="text-right">Consultas</TableHead>
                  <TableHead className="text-right">Impressões</TableHead>
                  <TableHead className="text-right">Cliques</TableHead>
                  <TableHead className="text-right">Posição</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {linhas.map((l) => (
                  <TableRow key={l.dia}>
                    <TableCell className="font-mono">{diaBR(l.dia)}</TableCell>
                    <TableCell className="text-right">{br(l.sessoes)}</TableCell>
                    <TableCell className="text-right">{med(l.usuarios_totais)}</TableCell>
                    <TableCell className="text-right">{br(l.sessoes_organicas)}</TableCell>
                    <TableCell className="text-right">{br(l.busca_interna)}</TableCell>
                    <TableCell className="text-right">{br(l.ver_produto)}</TableCell>
                    <TableCell className="text-right">{br(l.pedido_consulta)}</TableCell>
                    <TableCell className="text-right">{med(l.impressoes)}</TableCell>
                    <TableCell className="text-right">{med(l.cliques)}</TableCell>
                    <TableCell className="text-right">
                      {l.posicao_media === null || l.posicao_media === undefined
                        ? '—'
                        : num(l.posicao_media).toFixed(1)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      {termos.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Termos que trouxeram cliques</CardTitle>
            <CardDescription>Últimos 28 dias, direto do Search Console.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Termo</TableHead>
                    <TableHead className="text-right">Cliques</TableHead>
                    <TableHead className="text-right">Impressões</TableHead>
                    <TableHead className="text-right">Posição</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {termos.slice(0, 20).map((t) => (
                    <TableRow key={t.termo}>
                      <TableCell>{t.termo}</TableCell>
                      <TableCell className="text-right">{br(t.cliques)}</TableCell>
                      <TableCell className="text-right">{br(t.impressoes)}</TableCell>
                      <TableCell className="text-right">{num(t.posicao).toFixed(1)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  )
}

export default PainelMedicaoSeo
