import type {
  AlcanceRBAC,
  CapacidadeDelegavel,
  ConcessaoInput,
  EstadoClasseAcesso,
  OperacaoRBAC,
  PermissaoCatalogo,
} from '../../types/classesAcesso';
import type { BadgeTone } from '../../components/ui';

export const LABELS_MODULOS: Record<string, string> = {
  dashboard: 'Painel e Indicadores',
  solicitacoes_adm: 'Solicitações Administrativas',
  solicitacoes_svo: 'Solicitações e Triagem SVO',
  viagens: 'Viagens e Execução',
  ordens_svo: 'Ordens de Coleta SVO',
  roteiros: 'Roteiros e Paradas',
  agenda: 'Agenda de Disponibilidade',
  veiculos: 'Veículos',
  documentos: 'Documentos de Veículos',
  abastecimentos: 'Abastecimentos',
  manutencoes: 'Manutenções',
  multas: 'Infrações e Multas',
  motoristas: 'Motoristas e CNH',
  equipes_svo: 'Equipes SVO',
  usuarios: 'Usuários',
  unidades: 'Unidades e Gestores',
  auditoria: 'Auditoria',
  odometro: 'Evidências de Odômetro',
  historico_gps: 'Histórico Geográfico e GPS',
  mapas: 'Mapas e Geocodificação',
  notificacoes: 'Notificações e Push',
  relatorios: 'Relatórios e Exportações',
  classes: 'Classes de Usuário (Administração Delegada)',
};

export const LABELS_OPERACAO: Record<OperacaoRBAC, string> = {
  ADM: 'Administrativa',
  SVO: 'SVO',
  GLOBAL: 'Global',
};

export const LABELS_ALCANCE: Record<AlcanceRBAC, string> = {
  OPERACAO: 'Toda a operação',
  UNIDADES: 'Unidades associadas',
  PROPRIO: 'Somente próprios',
  VINCULADO: 'Somente vinculados',
  GLOBAL: 'Global',
};

export const LABELS_ESTADO_CLASSE: Record<EstadoClasseAcesso, string> = {
  ATIVO: 'Ativa',
  DESATIVADO: 'Desativada',
  ARQUIVADO: 'Arquivada',
};

export const LABELS_MOTIVO_INDISPONIVEL: Record<string, string> = {
  RESERVADA: 'Capacidade reservada (não editável via API)',
  BLOQUEADA_PARA_SCRUM_418: 'Capacidade reservada para integração futura',
  DELEGACAO_EXIGE_ENDPOINT_EXPLICITO: 'Configurada apenas em Delegação administrativa',
  FORA_DA_AUTORIDADE_DO_ATOR: 'Acima da sua autoridade efetiva',
};

export const CAPACIDADES_DELEGAVEIS_INFO: Array<{
  codigo: CapacidadeDelegavel;
  nome: string;
  descricao: string;
}> = [
  {
    codigo: 'classes.consultar_catalogo',
    nome: 'Consultar catálogo de capacidades',
    descricao: 'Permite visualizar capacidades e escopos dentro da própria autoridade.',
  },
  {
    codigo: 'classes.consultar',
    nome: 'Listar e visualizar classes',
    descricao: 'Permite consultar classes personalizadas que estejam dentro da própria autoridade.',
  },
  {
    codigo: 'classes.criar',
    nome: 'Criar classes personalizadas',
    descricao: 'Permite criar novas classes contendo apenas capacidades já possuídas pelo ator.',
  },
  {
    codigo: 'classes.duplicar',
    nome: 'Duplicar classes',
    descricao: 'Permite duplicar classes ativas dentro da própria autoridade, sem replicar privilégios reservados.',
  },
  {
    codigo: 'classes.editar',
    nome: 'Editar classes',
    descricao: 'Permite editar outras classes dentro da própria autoridade (nunca a própria classe nem o Administrador original).',
  },
  {
    codigo: 'classes.arquivar',
    nome: 'Desativar, reativar e arquivar classes',
    descricao: 'Permite alterar estado de classes sem usuários vinculados dentro da própria autoridade.',
  },
  {
    codigo: 'classes.atribuir',
    nome: 'Atribuir classes a usuários',
    descricao: 'Permite atribuir/reatribuir classes dentro da própria autoridade (nunca a própria conta nem o Administrador original).',
  },
];

export function badgeEstadoClasse(estado: EstadoClasseAcesso): BadgeTone {
  switch (estado) {
    case 'ATIVO':
      return 'success';
    case 'DESATIVADO':
      return 'warning';
    case 'ARQUIVADO':
      return 'neutral';
  }
}

export function nomeModulo(modulo: string): string {
  return LABELS_MODULOS[modulo] ?? modulo.replace(/_/g, ' ');
}

export function chaveConcessao(c: Pick<ConcessaoInput, 'codigo' | 'operacao' | 'alcance'>): string {
  return `${c.codigo}|${c.operacao}|${c.alcance}`;
}

export function chaveConcessaoOperacao(c: Pick<ConcessaoInput, 'codigo' | 'operacao'>): string {
  return `${c.codigo}|${c.operacao}`;
}

export function calcularDiffConcessoes(
  antes: ConcessaoInput[],
  depois: ConcessaoInput[],
): { adicionadas: ConcessaoInput[]; removidas: ConcessaoInput[] } {
  const antesSet = new Set(antes.map(chaveConcessao));
  const depoisSet = new Set(depois.map(chaveConcessao));
  return {
    adicionadas: depois.filter((c) => !antesSet.has(chaveConcessao(c))),
    removidas: antes.filter((c) => !depoisSet.has(chaveConcessao(c))),
  };
}

export function agruparCatalogoPorModulo(
  permissoes: PermissaoCatalogo[],
): Array<{ modulo: string; titulo: string; itens: PermissaoCatalogo[] }> {
  const mapa = new Map<string, PermissaoCatalogo[]>();
  for (const p of permissoes) {
    // O módulo `classes` é configurado exclusivamente no modal de delegação (D30/D54)
    if (p.modulo === 'classes') continue;
    const lista = mapa.get(p.modulo) ?? [];
    lista.push(p);
    mapa.set(p.modulo, lista);
  }
  return [...mapa.entries()]
    .map(([modulo, itens]) => ({
      modulo,
      titulo: nomeModulo(modulo),
      itens: [...itens].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
    }))
    .sort((a, b) => a.titulo.localeCompare(b.titulo, 'pt-BR'));
}
