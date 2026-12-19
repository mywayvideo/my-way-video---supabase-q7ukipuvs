import { useEffect } from 'react'
import { useLegalSettings } from '@/hooks/use-legal-settings'
import { usePolicyLanguage } from '@/hooks/use-policy-language'
import type { PolicyContentByLanguage } from '@/content/legal/types'
import { cn } from '@/lib/utils'

interface PolicyPageProps {
  content: PolicyContentByLanguage
}

function LanguageToggle({
  active,
  onClick,
  label,
  ariaPressed,
}: {
  active: boolean
  onClick: () => void
  label: string
  ariaPressed: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={ariaPressed}
      className={cn(
        'rounded-full px-3 py-1 text-xs font-semibold uppercase tracking-wide transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
        active ? 'bg-white text-zinc-900' : 'bg-zinc-800 text-zinc-400 hover:text-white',
      )}
    >
      {label}
    </button>
  )
}

/**
 * Layout compartilhado pelas quatro páginas de política (Privacy, Terms,
 * Refund, Shipping). Renderiza o documento no idioma escolhido, com
 * alternador EN | Português junto ao título e contatos/data vindos do banco.
 */
export default function PolicyPage({ content }: PolicyPageProps) {
  const { address, phone, adminEmail } = useLegalSettings()
  const { language, setLanguage } = usePolicyLanguage()

  const policy = content[language]
  const formattedDate = new Date().toLocaleString(language === 'pt' ? 'pt-BR' : 'en-US', {
    month: 'long',
    year: 'numeric',
  })

  // Título da aba idêntico ao título exibido, no idioma ativo — e reagindo à
  // troca EN|PT. Necessário porque o HTML pré-renderizado (vite-plugin-seo-pages)
  // entrega cada rota com um <title> fixo em português que não existe no código
  // ("Termos de Uso", "Política de Devolução"); aqui ele é sobrescrito no cliente.
  useEffect(() => {
    document.title = `${policy.title} | My Way Video`
  }, [policy.title])

  const contactLabels =
    language === 'pt'
      ? { email: 'E-mail', phone: 'Telefone', address: 'Endereço' }
      : { email: 'Email', phone: 'Phone', address: 'Address' }

  return (
    <main className="min-h-screen pt-32 pb-24 bg-background">
      <div className="container mx-auto px-6 max-w-4xl">
        <div className="mb-12 border-b border-border/20 pb-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h1 className="text-4xl md:text-5xl font-black tracking-tight mb-4">
                {policy.title}
              </h1>
              <p className="text-zinc-500 font-medium">
                {policy.lastUpdatedLabel}: {formattedDate}
              </p>
            </div>
            <div
              className="flex items-center gap-1 rounded-full border border-white/10 bg-zinc-900/60 p-1"
              role="group"
              aria-label={
                language === 'pt' ? 'Escolher idioma do documento' : 'Choose document language'
              }
            >
              <LanguageToggle
                active={language === 'en'}
                onClick={() => setLanguage('en')}
                label="EN"
                ariaPressed={language === 'en'}
              />
              <LanguageToggle
                active={language === 'pt'}
                onClick={() => setLanguage('pt')}
                label="PT"
                ariaPressed={language === 'pt'}
              />
            </div>
          </div>
        </div>

        <div className="space-y-12 text-zinc-300 leading-relaxed text-lg">
          {policy.sections.map((section) => (
            <section
              key={section.heading}
              className={cn(
                section.contact && 'bg-zinc-900/50 p-8 rounded-2xl border border-white/5',
              )}
            >
              <h2 className="text-2xl font-bold text-white mb-4">{section.heading}</h2>
              <p className={cn(section.contact && 'mb-4')}>{section.body}</p>
              {section.contact && (
                <ul className="space-y-3 text-zinc-400">
                  <li className="flex items-center gap-3">
                    <span className="text-white font-medium">{contactLabels.email}:</span>{' '}
                    {adminEmail}
                  </li>
                  <li className="flex items-center gap-3">
                    <span className="text-white font-medium">{contactLabels.phone}:</span> {phone}
                  </li>
                  <li className="flex items-center gap-3">
                    <span className="text-white font-medium">{contactLabels.address}:</span>{' '}
                    {address}
                  </li>
                </ul>
              )}
            </section>
          ))}
        </div>
      </div>
    </main>
  )
}
