import { AdminLayout } from '@/components/admin/AdminLayout'
import { DashboardAdminMetrics } from './DashboardAdminMetrics'
import { useAdminDashboard } from '@/hooks/useAdminDashboard'
import { PainelMedicaoSeo } from './PainelMedicaoSeo'

export default function AdminMetricsPage() {
  const dashboardParams = useAdminDashboard()

  return (
    <AdminLayout breadcrumb="Métricas e Relatórios">
      <div className="max-w-6xl mx-auto space-y-8 animate-fade-in">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Métricas e Relatórios</h1>
          <p className="text-muted-foreground mt-2">
            Acompanhe o desempenho de vendas, os acessos em tempo real e a busca orgânica do site.
          </p>
        </div>

        <section>
          <h2 className="text-xl font-semibold mb-1">Busca e audiência</h2>
          <p className="text-sm text-muted-foreground mb-4">
            Números do Google Analytics e do Search Console, gravados uma vez por dia.
          </p>
          <PainelMedicaoSeo />
        </section>

        <section>
          <h2 className="text-xl font-semibold mb-1">Vendas e acessos</h2>
          <p className="text-sm text-muted-foreground mb-4">
            Painel comercial interno: clientes, pedidos, receita e usuários online.
          </p>
          <DashboardAdminMetrics {...dashboardParams} />
        </section>
      </div>
    </AdminLayout>
  )
}
