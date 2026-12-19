import type { PolicyContentByLanguage } from './types'

export const refundPolicyContent: PolicyContentByLanguage = {
  en: {
    title: 'Refund Policy',
    lastUpdatedLabel: 'Last Updated',
    toggleLabels: { en: 'English', pt: 'Portuguese' },
    sections: [
      {
        heading: '1. Return Eligibility (14 days)',
        body: 'We proudly accept returns of eligible items within 14 days of the original delivery date. To be eligible for a successful return, the item must be completely unused, in the exact same pristine condition that you received it, and housed in its original packaging with all accompanying manuals, cables, and accessories included.',
      },
      {
        heading: '2. Non-Returnable Items',
        body: 'Due to industry standards and hygiene/licensing reasons, certain items are strictly non-returnable. This includes opened software, digital downloads, specialized custom-configured equipment, special orders, and items distinctly marked as final sale. Gift cards and consumable items (such as batteries or specific storage media) are also categorically exempt from returns.',
      },
      {
        heading: '3. Authorization',
        body: 'All standard returns require an officially authorized Return Merchandise Authorization (RMA) number. Please contact our support team to smoothly initiate a return process. Packages sent to our facilities without a valid, clearly visible RMA number will be automatically rejected and returned directly to the sender at their expense.',
      },
      {
        heading: '4. Refund Processing (5-15 days)',
        body: "Once our technicians physically receive and extensively inspect your returned item, we will formally notify you via email regarding the approval or rejection of your refund. Approved refunds will be automatically processed back to your original method of payment within 5 to 15 business days, varying significantly depending on your financial institution's processing cycles.",
      },
      {
        heading: '5. Shipping Charges',
        body: 'Original outbound shipping charges are fundamentally non-refundable. You will be entirely responsible for paying your own tracked shipping costs for returning your item, unless the return is a direct result of our logistical error (for instance, if you received an incorrect model or a visibly defective out-of-box item).',
      },
      {
        heading: '6. Damaged Products',
        body: 'If you receive a product that was structurally damaged during carrier transit, you must report it to us within 48 hours of confirmed delivery. You must retain all original shipping packaging, bubble wrap, and contents, as they will be strictly required for subsequent carrier inspection protocols and insurance claims.',
      },
      {
        heading: '7. International Orders',
        body: 'For international orders outside our standard zones, customers are wholly responsible for any return shipping logistics and costs, as well as absorbing any applicable import duties, local taxes, and courier clearance fees. Authorized returns from outside our primary operating regions may be subject to additional standard restocking fees to cover processing overhead.',
      },
      {
        heading: '8. Contact',
        contact: true,
        body: 'To effectively request a return authorization or inquire further about our comprehensive Refund Policy, please reach out to us at:',
      },
    ],
  },
  pt: {
    title: 'Política de Reembolso',
    lastUpdatedLabel: 'Última atualização',
    toggleLabels: { en: 'Inglês', pt: 'Português' },
    sections: [
      {
        heading: '1. Elegibilidade para Devolução (14 dias)',
        body: 'Aceitamos com orgulho a devolução de itens elegíveis em até 14 dias a partir da data original de entrega. Para ter direito a uma devolução bem-sucedida, o item deve estar completamente sem uso, exatamente nas mesmas condições impecáveis em que você o recebeu, e na embalagem original, com todos os manuais, cabos e acessórios que o acompanham.',
      },
      {
        heading: '2. Itens Não Devolvíveis',
        body: 'Por padrões do setor e razões de higiene/licenciamento, certos itens são estritamente não devolvíveis. Isso inclui software aberto, downloads digitais, equipamentos especializados de configuração personalizada, encomendas especiais e itens claramente marcados como venda final. Cartões-presente e itens consumíveis (como baterias ou mídias de armazenamento específicas) também estão categoricamente isentos de devolução.',
      },
      {
        heading: '3. Autorização',
        body: 'Todas as devoluções padrão exigem um número de Autorização de Devolução de Mercadoria (RMA) oficialmente autorizado. Entre em contato com nossa equipe de suporte para iniciar o processo de devolução sem dificuldades. Pacotes enviados às nossas instalações sem um número de RMA válido e claramente visível serão automaticamente rejeitados e devolvidos diretamente ao remetente, por conta dele.',
      },
      {
        heading: '4. Processamento do Reembolso (5-15 dias)',
        body: 'Assim que nossos técnicos receberem fisicamente e inspecionarem extensivamente o item devolvido, notificaremos você formalmente por e-mail sobre a aprovação ou rejeição do seu reembolso. Reembolsos aprovados serão processados automaticamente de volta ao seu método de pagamento original em 5 a 15 dias úteis, variando significativamente conforme os ciclos de processamento da sua instituição financeira.',
      },
      {
        heading: '5. Custos de Envio',
        body: 'Os custos originais de envio de saída são fundamentalmente não reembolsáveis. Você será inteiramente responsável por pagar seus próprios custos de envio rastreado para devolver o item, a menos que a devolução seja resultado direto de um erro logístico nosso (por exemplo, se você recebeu um modelo incorreto ou um item visivelmente defeituoso já na caixa).',
      },
      {
        heading: '6. Produtos Danificados',
        body: 'Se você receber um produto estruturalmente danificado durante o transporte pela transportadora, deverá nos relatar em até 48 horas após a entrega confirmada. Você deve guardar todas as embalagens originais de envio, plástico-bolha e conteúdos, pois serão estritamente necessários para os protocolos subsequentes de inspeção da transportadora e reivindicações de seguro.',
      },
      {
        heading: '7. Pedidos Internacionais',
        body: 'Para pedidos internacionais fora de nossas zonas padrão, os clientes são totalmente responsáveis por qualquer logística e custo de envio de devolução, bem como por absorver quaisquer direitos de importação, tributos locais e taxas de despacho aduaneiro aplicáveis. Devoluções autorizadas vindas de fora de nossas regiões primárias de operação podem estar sujeitas a taxas padrão adicionais de restocking para cobrir custos de processamento.',
      },
      {
        heading: '8. Contato',
        contact: true,
        body: 'Para solicitar efetivamente uma autorização de devolução ou obter mais informações sobre nossa abrangente Política de Reembolso, fale conosco:',
      },
    ],
  },
}
