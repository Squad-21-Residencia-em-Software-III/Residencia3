import { useState } from 'react'
import { Card, Badge } from '../components/ui'
import type { BadgeTone } from '../components/ui'

type AreaId = 'FRONTEND' | 'BANCO' | 'BACKEND' | 'DEVOPS'

interface ItemEntrega {
  titulo: string
  detalhe: string
}

interface MembroEquipe {
  id: string
  nome: string
  usuarioGit: string
  githubUrl: string
  area: AreaId
  areaRotulo: string
  descricao: string
  entregas: ItemEntrega[]
}

const MEMBROS: MembroEquipe[] = [
  {
    id: 'matheus',
    nome: 'Matheus Andrade',
    usuarioGit: 'Theseus04',
    githubUrl: 'https://github.com/Theseus04',
    area: 'DEVOPS',
    areaRotulo: 'Liderança, QA & DevOps',
    descricao: 'Liderança geral, planejamento, documentação, QA, DevOps, revisão e desenvolvimento Full Stack.',
    entregas: [
      {
        titulo: 'Coordenação do Squad 21 & Documentação',
        detalhe: 'Planejamento das entregas, organização do backlog, consolidação das regras de negócio e manutenção da documentação técnica e operacional do projeto.',
      },
      {
        titulo: 'Esteira de CI/CD & Publicação',
        detalhe: 'Automação contínua com GitHub Actions para compilação, análise de segurança, validação em banco descartável e gestão de deploys e releases.',
      },
      {
        titulo: 'Revisão Técnica, QA & Testes Automatizados',
        detalhe: 'Revisão de Pull Requests, homologação funcional das entregas e ampliação das suítes de testes automatizados de unidade e integração no backend e no frontend.',
      },
      {
        titulo: 'Desenvolvimento Full Stack & Controle de Acesso',
        detalhe: 'Implementação do controle de acesso dinâmico por classes e capacidades, modo somente leitura, fluxos de odômetro, Web Push e histórico geográfico GPS.',
      },
    ],
  },
  {
    id: 'yarllei',
    nome: 'Yarllei Lima',
    usuarioGit: 'Yarllei01',
    githubUrl: 'https://github.com/Yarllei01',
    area: 'FRONTEND',
    areaRotulo: 'Frontend & Design',
    descricao: 'Liderança de frontend, identidade visual, Design System, interfaces operacionais e desenvolvimento Full Stack.',
    entregas: [
      {
        titulo: 'Identidade Visual & Design System',
        detalhe: 'Criação da identidade visual, tokens semânticos, temas claro e escuro, acessibilidade e biblioteca de componentes reutilizáveis com tabelas, modais, drawers e filtros.',
      },
      {
        titulo: 'Interfaces Operacionais & Indicadores',
        detalhe: 'Construção e padronização da Central de Operações, Agenda da Frota, Solicitações, Viagens, Veículos, Abastecimento, Manutenções, Infrações, Equipe e Painel de Indicadores.',
      },
      {
        titulo: 'Responsividade Mobile, PWA & Fila Offline',
        detalhe: 'Adaptação completa das telas para celulares e tablets, experiência dedicada ao motorista em campo e fila offline com sincronização segura de operações.',
      },
      {
        titulo: 'Integração Full Stack & Qualidade de Interface',
        detalhe: 'Contribuições em consultas da API, tratamento de sessão e permissões na interface, testes automatizados de frontend e organização da documentação técnica.',
      },
    ],
  },
  {
    id: 'gabriel-arruda',
    nome: 'Gabriel Arruda',
    usuarioGit: 'GArrudaC',
    githubUrl: 'https://github.com/GArrudaC',
    area: 'BANCO',
    areaRotulo: 'Banco & Infra',
    descricao: 'Liderança de banco de dados, modelagem, migrations, integridade, infraestrutura e desenvolvimento Full Stack.',
    entregas: [
      {
        titulo: 'Modelagem PostgreSQL & Migrations',
        detalhe: 'Planejamento relacional das tabelas, evolução controlada por migrations, triggers de consistência, privilégios mínimos por role e manutenção do dicionário de dados.',
      },
      {
        titulo: 'Integridade Referencial & Segurança de Dados',
        detalhe: 'Implementação de travas transacionais, exclusão lógica auditada, remoção segura de usuários e proteção de credenciais e dados sensíveis no banco.',
      },
      {
        titulo: 'Infraestrutura em Nuvem & Scripts Operacionais',
        detalhe: 'Configuração e administração do banco em nuvem (Neon) integrado à API (Render), além de scripts operacionais de provisionamento, carga sintética e retenção.',
      },
      {
        titulo: 'Desenvolvimento Full Stack & Fluxos Críticos',
        detalhe: 'Atuação de ponta a ponta em rotas, serviços e telas de triagem e portal SVO, gestão de usuários, histórico geográfico e testes de integração em PostgreSQL.',
      },
    ],
  },
  {
    id: 'vinicius',
    nome: 'Vinícius Reis',
    usuarioGit: 'Loboock',
    githubUrl: 'https://github.com/Loboock',
    area: 'FRONTEND',
    areaRotulo: 'Full Stack',
    descricao: 'Desenvolvimento Full Stack, integração de módulos operacionais, manutenção, abastecimentos e apoio ao QA.',
    entregas: [
      {
        titulo: 'Integração de Telas & Serviços Operacionais',
        detalhe: 'Conexão entre interface e API nos fluxos de solicitações, viagens, múltiplas paradas, histórico geográfico em mapa e exportação individual de ficha de viagem em PDF.',
      },
      {
        titulo: 'Manutenções, Abastecimentos & Frota',
        detalhe: 'Desenvolvimento de ordens de manutenção preventiva e corretiva, serialização concorrente de abastecimentos, inativação auditada de veículos e controle documental.',
      },
      {
        titulo: 'Cadastros Operacionais & Usabilidade',
        detalhe: 'Construção e refinamento de modais e formulários de veículos, condutores, CNH e geocodificação assistida, garantindo validação consistente entre cliente e servidor.',
      },
      {
        titulo: 'Validação Funcional & Apoio ao QA',
        detalhe: 'Correção de regressões entre perfis, testes automatizados de concorrência e interface, checklists de sincronização de releases e consolidação de homologação.',
      },
    ],
  },
  {
    id: 'gabriel-alves',
    nome: 'Gabriel Alves',
    usuarioGit: 'bieldb',
    githubUrl: 'https://github.com/bieldb',
    area: 'BACKEND',
    areaRotulo: 'Backend',
    descricao: 'Liderança de backend, arquitetura de serviços, autenticação, APIs e regras de negócio.',
    entregas: [
      {
        titulo: 'Arquitetura da API REST & Segurança HTTP',
        detalhe: 'Estruturação em camadas dos serviços do servidor, cabeçalhos de segurança, política de CORS e proxies, limites de requisição e controle de tempo no PostgreSQL.',
      },
      {
        titulo: 'Autenticação, Sessões & Controle de Acesso',
        detalhe: 'Implementação de autenticação com renovação via cookie HttpOnly, proteção CSRF, invalidação de sessão e validação da matriz de permissões por rota e perfil.',
      },
      {
        titulo: 'Isolamento por Unidade & Indicadores',
        detalhe: 'Regras de negócio para segregação operacional entre unidades (Hemose, Lacen e SVO), serviços analíticos de indicadores da frota e envio de alertas via Web Push.',
      },
      {
        titulo: 'Gestão de Condutores, CNH & Listagens',
        detalhe: 'Serviços e interfaces para cadastro, situação e conferência manual de CNH com histórico, além de padronização de ordenação e painéis de detalhes nas tabelas.',
      },
    ],
  },
  {
    id: 'kaylan',
    nome: 'Arthur Kaylan',
    usuarioGit: 'kaylan-sx',
    githubUrl: 'https://github.com/kaylan-sx',
    area: 'FRONTEND',
    areaRotulo: 'Full Stack',
    descricao: 'Desenvolvimento Full Stack, interfaces de autenticação, infrações e operações SVO.',
    entregas: [
      {
        titulo: 'Tela de Login & Fluxos de Acesso',
        detalhe: 'Construção da interface de entrada e autenticação do sistema, além dos controles de notificações e preferências do usuário no cabeçalho da aplicação.',
      },
      {
        titulo: 'Módulo de Infrações & Painel de Gestores',
        detalhe: 'Telas de consulta e lançamento de multas vinculadas a veículos e condutores, visão de gestores por unidade e interface administrativa de endereços e coordenadas.',
      },
      {
        titulo: 'Alocação & Execução de Operações SVO',
        detalhe: 'Interfaces para consulta de ocupação e alocação de veículos e equipes nas ordens de coleta SVO, acompanhamento de status em campo e reflexo na agenda.',
      },
      {
        titulo: 'Canal Externo & Triagem SVO',
        detalhe: 'Desenvolvimento Full Stack do endpoint público de solicitação externa com emissão transacional de protocolo, tela de acompanhamento por credencial e triagem.',
      },
    ],
  },
  {
    id: 'joao',
    nome: 'João Guilherme',
    usuarioGit: 'JGui133',
    githubUrl: 'https://github.com/JGui133',
    area: 'BACKEND',
    areaRotulo: 'Backend',
    descricao: 'Desenvolvimento backend, solicitações, viagens, abastecimentos, auditoria e regras operacionais.',
    entregas: [
      {
        titulo: 'Solicitações, Viagens & Conflitos de Agenda',
        detalhe: 'Serviços para cadastro, aprovação e recusa justificada de solicitações, validação de disponibilidade sem sobreposição de horários e registro de quilometragem.',
      },
      {
        titulo: 'Controle de Abastecimentos & Proteção de Frota',
        detalhe: 'Regras de negócio para lançamento e histórico de abastecimentos com cálculo de preço por litro, além de travas contra alterações em veículos com compromissos ativos.',
      },
      {
        titulo: 'Segregação ADM/SVO & Disponibilidade Operacional',
        detalhe: 'Isolamento de dados e gestão de veículos por tipo de frota, validação de lotação de cabine, recusa justificada na triagem e consulta de equipes e viaturas SVO.',
      },
      {
        titulo: 'Auditoria, Localização de Unidades & Logs',
        detalhe: 'Endpoints paginados para consulta de registros de auditoria, atualização auditada de localização das unidades e padronização de logs estruturados e erros da API.',
      },
    ],
  },
  {
    id: 'leonardo',
    nome: 'Leonardo Oliveira',
    usuarioGit: 'Cerolazkto',
    githubUrl: 'https://github.com/Cerolazkto',
    area: 'BACKEND',
    areaRotulo: 'Backend',
    descricao: 'Desenvolvimento backend, documentação veicular, infrações e operações SVO.',
    entregas: [
      {
        titulo: 'Documentação Veicular & Alertas de Vencimento',
        detalhe: 'Serviços para monitoramento de validade de documentos obrigatórios dos veículos e habilitação (CNH) dos motoristas, classificando prazos e alertas de vencimento.',
      },
      {
        titulo: 'Cadastro de Infrações & Vinculação de Condutores',
        detalhe: 'Implementação das rotas, validações e registro transacional auditado de multas de trânsito associadas aos veículos e aos motoristas responsáveis.',
      },
      {
        titulo: 'Operações SVO, Canal Externo & Notificações',
        detalhe: 'Consulta de ocupação de viaturas e atualização de status de coletas SVO, fluxos de correção e cancelamento no acompanhamento externo e eventos de notificação.',
      },
    ],
  },
  {
    id: 'lorena',
    nome: 'Lorena Mariah',
    usuarioGit: 'Lorena2423',
    githubUrl: 'https://github.com/Lorena2423',
    area: 'FRONTEND',
    areaRotulo: 'Full Stack',
    descricao: 'Relatórios, exportações e desenvolvimento Full Stack.',
    entregas: [
      {
        titulo: 'Exportação de Relatórios Operacionais',
        detalhe: 'Geração e exportação auditada de relatórios de viagens, abastecimentos, manutenções e multas em PDF, Excel (XLSX) e CSV, respeitando o escopo de cada perfil e frota.',
      },
      {
        titulo: 'Sugestão & Histórico de Vínculo em Multas',
        detalhe: 'Desenvolvimento Full Stack da sugestão de condutores com base nas viagens realizadas pelo veículo e registro auditado de decisões de vínculo em infrações.',
      },
      {
        titulo: 'Geração de Ordens & Elegibilidade no SVO',
        detalhe: 'Confirmação transacional de solicitações SVO com geração automática de ordem de coleta e validação de disponibilidade e capacidade máxima de até 4 óbitos por viatura.',
      },
    ],
  },
]

export default function SobreNosPage() {
  const [expandidos, setExpandidos] = useState<Record<string, boolean>>({})

  const toggleExpandido = (id: string) => {
    setExpandidos((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const renderCard = (membro: MembroEquipe) => {
    const toneBadge: BadgeTone =
      membro.area === 'FRONTEND'
        ? 'info'
        : membro.area === 'BACKEND'
        ? 'purple'
        : membro.area === 'BANCO'
        ? 'warning'
        : 'neutral'

    const aberto = !!expandidos[membro.id]

    return (
      <Card
        key={membro.id}
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '16px 18px',
          border: '1px solid var(--color-border)',
          background: 'var(--color-surface)',
          gap: '12px',
          transition: 'all 0.2s ease',
        }}
      >
        <div>
          {/* Linha 1: Nome + Badge */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '8px' }}>
            <h3
              style={{
                fontSize: '0.9375rem',
                fontWeight: 700,
                color: 'var(--color-text)',
                fontFamily: 'var(--font-display)',
                margin: 0,
              }}
            >
              {membro.nome}
            </h3>
            <Badge tone={toneBadge}>{membro.areaRotulo}</Badge>
          </div>

          {/* Linha 2: Síntese de atuação */}
          <p
            style={{
              fontSize: '0.78125rem',
              lineHeight: 1.5,
              color: 'var(--color-text-secondary)',
              margin: '0 0 10px 0',
            }}
          >
            {membro.descricao}
          </p>

          {/* Linha 3: Dropdown Acordeon de Contribuições com Transição Suave */}
          <div style={{ borderTop: '1px solid var(--color-divider)', paddingTop: '10px' }}>
            <button
              type="button"
              onClick={() => toggleExpandido(membro.id)}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '7px 10px',
                borderRadius: 'var(--radius-sm)',
                border: '1px solid var(--color-border)',
                background: aberto ? 'var(--color-surface-alt)' : 'transparent',
                color: aberto ? 'var(--color-primary)' : 'var(--color-text-strong)',
                fontSize: '0.71875rem',
                fontWeight: 600,
                cursor: 'pointer',
                transition: 'all 0.2s ease',
              }}
            >
              <span>Principais contribuições ({membro.entregas.length})</span>
              <span
                style={{
                  fontSize: '0.625rem',
                  display: 'inline-block',
                  transform: aberto ? 'rotate(180deg)' : 'rotate(0deg)',
                  transition: 'transform 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
                }}
              >
                ▼
              </span>
            </button>

            <div
              style={{
                display: 'grid',
                gridTemplateRows: aberto ? '1fr' : '0fr',
                transition: 'grid-template-rows 0.25s cubic-bezier(0.4, 0, 0.2, 1)',
              }}
            >
              <div style={{ overflow: 'hidden' }}>
                <div
                  style={{
                    marginTop: '10px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                    padding: '10px 12px',
                    background: 'var(--color-surface-alt)',
                    borderRadius: 'var(--radius-sm)',
                    border: '1px solid var(--color-border-subtle, var(--color-border))',
                  }}
                >
                  {membro.entregas.map((item) => (
                    <div
                      key={item.titulo}
                      style={{
                        fontSize: '0.71875rem',
                        lineHeight: 1.45,
                        color: 'var(--color-text-secondary)',
                      }}
                    >
                      <strong style={{ color: 'var(--color-text)', display: 'block', marginBottom: '2px' }}>
                        • {item.titulo}
                      </strong>
                      <span style={{ display: 'block', paddingLeft: '8px' }}>{item.detalhe}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Linha 4: Link para o GitHub do autor */}
        <div
          style={{
            paddingTop: '6px',
            borderTop: '1px solid var(--color-divider)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-start',
          }}
        >
          <a
            href={membro.githubUrl}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              fontSize: '0.71875rem',
              color: 'var(--color-text-muted)',
              textDecoration: 'none',
              transition: 'color 0.15s ease',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.color = 'var(--color-primary)'
              e.currentTarget.style.textDecoration = 'underline'
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.color = 'var(--color-text-muted)'
              e.currentTarget.style.textDecoration = 'none'
            }}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path d="M8 0C3.58 0 0 3.58 0 8a8 8 0 005.47 7.59c.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.65 7.65 0 012-.27c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0016 8c0-4.42-3.58-8-8-8z" />
            </svg>
            <span>github.com/{membro.usuarioGit}</span>
            <span style={{ fontSize: '0.625rem' }}>↗</span>
          </a>
        </div>
      </Card>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)', paddingBottom: '32px' }}>
      {/* ── Header Institucional (estilo Home) ── */}
      <div style={{ marginBottom: 'var(--space-1)' }}>
        <h1
          style={{
            fontSize: '1.25rem',
            fontWeight: 700,
            color: 'var(--color-text)',
            fontFamily: 'var(--font-display)',
            margin: '0 0 var(--space-1)',
            letterSpacing: '-0.02em',
          }}
        >
          Conheça o Squad 21
        </h1>

        <span
          style={{
            fontSize: '0.6875rem',
            fontWeight: 700,
            color: 'var(--color-primary)',
            textTransform: 'uppercase',
            letterSpacing: '0.06em',
            display: 'block',
            marginBottom: '6px',
          }}
        >
          Residência em Software III
        </span>

        <p
          style={{
            fontSize: '0.8125rem',
            lineHeight: 1.6,
            color: 'var(--color-text-secondary)',
            margin: 0,
            maxWidth: '820px',
            textWrap: 'pretty',
          }}
        >
          Equipe responsável pelo planejamento, design de interface, modelagem de banco de dados, arquitetura, desenvolvimento e controle de qualidade da solução desenvolvida para a Fundação de Saúde Parreiras Horta (FSPH). Última atualização dessa aba: 19/12/2026.
        </p>
      </div>

      {/* ── Seção de Integrantes ── */}
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        <div
          style={{
            fontSize: '0.6875rem',
            fontWeight: 700,
            color: 'var(--color-text-muted)',
            marginBottom: 'var(--space-3)',
            textTransform: 'uppercase',
            letterSpacing: '0.05em',
          }}
        >
          Integrantes
        </div>

        {/* Grade de Integrantes em fluxo único */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
            gap: '20px',
            alignItems: 'start',
          }}
        >
          {MEMBROS.map((membro) => renderCard(membro))}
        </div>
      </div>
    </div>
  )
}
