import { recursoAtivo } from '../config/recursosBackend';
import { useAuth } from '../contexts/AuthContext';
import type {
  AlcanceRBAC,
  AutorizacaoCapacidade,
  AutorizacaoEfetiva,
  OperacaoRBAC,
} from '../types/classesAcesso';
import { PERFIS } from '../types/usuario';
import type { Perfil } from '../types/usuario';
import type { TipoFrota } from '../types/veiculo';

const { ADMINISTRADOR, GESTOR_FROTA, GESTOR_SVO, SOLICITANTE, MOTORISTA_FROTA, MOTORISTA_SVO } =
  PERFIS;

const GESTORES = [ADMINISTRADOR, GESTOR_FROTA, GESTOR_SVO] as const;
const MOTORISTAS = [MOTORISTA_FROTA, MOTORISTA_SVO] as const;

/**
 * Matriz de equivalência legada para os 7 perfis fixos (usada apenas por funções puras legadas
 * e mocks unitários sem `autorizacao`). Em runtime autenticado, `usePermissao()` decide 100%
 * pelas capacidades efetivas retornadas por `GET /api/auth/autorizacao` (SCRUM-418/419).
 */
export const PERMISSOES = {
  // Início: indicadores consolidados (Dashboard gerencial)
  'inicio.painelGerencial': GESTORES,

  // Solicitações de viagem administrativas
  'solicitacoes.acessar': [...GESTORES, SOLICITANTE],
  /** SCRUM-321: o Gestor de Frota também solicita (o back já aceitava) e pode aprovar a própria. */
  'solicitacoes.criar': [ADMINISTRADOR, SOLICITANTE, GESTOR_FROTA, GESTOR_SVO],
  /** Lista as solicitações de todos (não só as próprias). O Gestor SVO vê só as dele. */
  'solicitacoes.listarTodas': [ADMINISTRADOR, GESTOR_FROTA],
  /** Aprovar e recusar: o Gestor SVO não analisa a frota administrativa. */
  'solicitacoes.analisar': [ADMINISTRADOR, GESTOR_FROTA],
  /** Agendar a viagem de uma solicitação aprovada (frota administrativa). */
  'solicitacoes.agendar': [ADMINISTRADOR, GESTOR_FROTA],
  /** Exclusão lógica de solicitações administrativas elegíveis (o servidor restringe solicitante/gestor SVO às próprias). */
  'solicitacoes.excluir': [ADMINISTRADOR, GESTOR_FROTA, SOLICITANTE, GESTOR_SVO],

  // Solicitações SVO (BL27)
  'triagemSvo.acessar': [ADMINISTRADOR, GESTOR_SVO],
  /** Confirmar ou recusar (com justificativa) um chamado SVO em triagem. */
  'triagemSvo.analisar': [ADMINISTRADOR, GESTOR_SVO],
  /** Exclusão lógica de solicitações SVO internas elegíveis sem ordem vinculada (SCRUM-317). */
  'triagemSvo.excluir': [ADMINISTRADOR, GESTOR_SVO],

  // Viagens e quilometragem
  'viagens.acessar': [...GESTORES, ...MOTORISTAS],
  'coletasProprias.acessar': [PERFIS.INTEGRANTE_SVO],
  /** Agendar viagem administrativa a partir de solicitação aprovada (sem o Gestor SVO). */
  'viagens.agendar': [ADMINISTRADOR, GESTOR_FROTA],
  /** Alocar veículo e equipe numa ordem de coleta SVO (RF22/RF23). */
  'viagens.alocarSvo': [ADMINISTRADOR, GESTOR_SVO],
  'viagens.cancelar': GESTORES,
  /** Aba Viagens > Administrativo (a API lista as viagens administrativas a esses perfis). */
  'viagens.operacaoAdministrativa': [ADMINISTRADOR, GESTOR_FROTA, MOTORISTA_FROTA],
  /** Aba Viagens > SVO: ordens de coleta (a API lista as ordens SVO a esses perfis). */
  'viagens.operacaoSvo': [ADMINISTRADOR, GESTOR_SVO, MOTORISTA_SVO],
  /**
   * Acompanhar as próprias viagens administrativas (Gestor SVO que solicitou). Quem já tem a aba
   * Administrativo completa, como o Administrador, não usa essa visão.
   */
  'viagens.acompanharProprias': [ADMINISTRADOR, GESTOR_SVO],
  /** Registrar saída e retorno (iniciar e finalizar) das viagens da operação administrativa. */
  'viagens.executar': [ADMINISTRADOR, GESTOR_FROTA, MOTORISTA_FROTA],
  /**
   * Registrar saída, chegada e retorno das coletas SVO. Pertence ao Motorista SVO responsável;
   * Administrador e Gestor SVO só acompanham o andamento (SCRUM-110, revisão de QA).
   */
  'viagens.executarSvo': [MOTORISTA_SVO],

  // Disponibilidade da frota por data e horário
  'agenda.acessar': GESTORES,

  // Veículos: consulta para gestores e motoristas (estes só os vinculados); cadastro para os gestores.
  // SCRUM-326: o Solicitante não consulta `GET /veiculos` (docs/matriz-de-acesso.md); o menu o
  // levava a uma tela que só respondia 403.
  'veiculos.acessar': [...GESTORES, ...MOTORISTAS],
  /** Placa, km, histórico e demais dados do veículo. */
  'veiculos.detalhes': [...GESTORES, ...MOTORISTAS],
  /** Cadastrar e editar: cada gestor só na própria frota (`podeNaFrota`). */
  'veiculos.cadastrar': GESTORES,

  // Abastecimentos (documento: Motorista, Gestor de Frota e Administrador)
  'abastecimentos.acessar': [ADMINISTRADOR, GESTOR_FROTA, ...MOTORISTAS],
  'abastecimentos.registrar': [ADMINISTRADOR, GESTOR_FROTA, ...MOTORISTAS],
  'abastecimentos.editar': [ADMINISTRADOR, GESTOR_FROTA, ...MOTORISTAS],
  'abastecimentos.excluir': [ADMINISTRADOR, GESTOR_FROTA, ...MOTORISTAS],

  // Manutenções e multas (documento: Gestor de Frota e Administrador)
  'manutencoes.acessar': [ADMINISTRADOR, GESTOR_FROTA],
  'manutencoes.gerenciar': [ADMINISTRADOR, GESTOR_FROTA],
  'multas.acessar': [ADMINISTRADOR, GESTOR_FROTA],
  'multas.gerenciar': [ADMINISTRADOR, GESTOR_FROTA],
  /** Documentos do veículo e vencimentos (SCRUM-402); o Gestor de Frota só na frota administrativa. */
  'documentos.gerenciar': [ADMINISTRADOR, GESTOR_FROTA],

  // Equipe: Usuários -> Classes de usuário -> Motoristas -> Equipe SVO (D53)
  'equipe.acessar': GESTORES,
  'motoristas.acessar': GESTORES,
  /** Cadastrar e corrigir CNH (SCRUM-308): use com `podeGerenciarMotorista`, cada gestor na própria operação. */
  'motoristas.gerenciar': GESTORES,
  'equipeSvo.acessar': [ADMINISTRADOR, GESTOR_SVO],
  'equipeSvo.gerenciar': [ADMINISTRADOR, GESTOR_SVO],
  'usuarios.consultar': [ADMINISTRADOR],
  'usuarios.criar': [ADMINISTRADOR],
  'usuarios.editar': [ADMINISTRADOR],
  'usuarios.alterarAtividade': [ADMINISTRADOR],
  'usuarios.redefinirSenha': [ADMINISTRADOR],
  'usuarios.remover': [ADMINISTRADOR],
  'usuarios.gerenciar': [ADMINISTRADOR],
  'classes.acessar': [ADMINISTRADOR],
  'classes.criar': [ADMINISTRADOR],
  'classes.editar': [ADMINISTRADOR],
  'classes.duplicar': [ADMINISTRADOR],
  'classes.arquivar': [ADMINISTRADOR],
  'classes.atribuir': [ADMINISTRADOR],
  'classes.delegar': [ADMINISTRADOR],
  /** Associar/remover gestores nas unidades (BL15). */
  'unidades.gerenciarGestores': [ADMINISTRADOR],
  /** Corrigir endereço e coordenadas institucionais das unidades (SCRUM-279; o backend também exige Administrador). */
  'unidades.editarLocalizacao': [ADMINISTRADOR],

  // Auditoria
  'auditoria.acessar': [ADMINISTRADOR],
  /**
   * Fotos do odômetro (SCRUM-203): use com `podeNaFrota`. Administrador nas duas operações, Gestor
   * de Frota só nas administrativas e Gestor SVO só nas SVO, sem abrir a Auditoria aos gestores.
   */
  'evidenciasOdometro.ver': [ADMINISTRADOR, GESTOR_FROTA, GESTOR_SVO],

  // Histórico geográfico GPS (SCRUM-294)
  'historicoGps.consultar': GESTORES,
  'historicoGps.exportar': GESTORES,

  // Relatórios gerenciais (BL35 / RF18 / RN20)
  'relatorios.exportar': [ADMINISTRADOR, GESTOR_FROTA],
} as const satisfies Record<string, readonly Perfil[]>;

export type Permissao = keyof typeof PERMISSOES;

export function perfilPode(perfil: Perfil | null | undefined, permissao: Permissao): boolean {
  return perfil != null && (PERMISSOES[permissao] as readonly Perfil[]).includes(perfil);
}

/** Frota em que cada perfil pode alterar itens. O Administrador altera as duas. */
const FROTA_DO_PERFIL: Partial<Record<Perfil, TipoFrota>> = {
  [GESTOR_FROTA]: 'ADMINISTRATIVA',
  [MOTORISTA_FROTA]: 'ADMINISTRATIVA',
  [GESTOR_SVO]: 'SVO',
  [MOTORISTA_SVO]: 'SVO',
};

/**
 * Cada perfil altera só itens da própria frota: Gestor e Motorista de Frota na administrativa,
 * Gestor e Motorista SVO na SVO; o Administrador, em qualquer uma. Frota desconhecida não libera.
 * Use junto com a permissão da ação (ex.: `veiculos.cadastrar`), como faz `podeNaFrota`.
 */
export function podeEditarFrota(
  perfil: Perfil | null | undefined,
  tipoFrota: string | null | undefined,
): boolean {
  if (perfil == null || tipoFrota == null) return false;
  if (perfil === ADMINISTRADOR) return tipoFrota === 'ADMINISTRATIVA' || tipoFrota === 'SVO';
  return FROTA_DO_PERFIL[perfil] === tipoFrota;
}

/**
 * Km, custos e históricos de um veículo. Quem gerencia frota só vê os da própria (o Administrador,
 * das duas); da outra frota, só a consulta básica (modelo, placa, status, capacidade).
 */
export function podeVerDetalhesDaFrota(
  perfil: Perfil | null | undefined,
  tipoFrota: string | null | undefined,
): boolean {
  if (!perfilPode(perfil, 'veiculos.detalhes')) return false;
  if (!perfilPode(perfil, 'veiculos.cadastrar')) return true;
  return podeEditarFrota(perfil, tipoFrota);
}

/**
 * Motoristas que o perfil cadastra e edita (regra 6 da matriz): Administrador nos dois tipos, Gestor de
 * Frota no FROTA e Gestor SVO no SVO. O servidor repete a regra e exige a associação SVO.
 */
export function podeGerenciarMotorista(
  perfil: Perfil | null | undefined,
  tipoMotorista: string | null | undefined,
): boolean {
  if (!perfilPode(perfil, 'motoristas.gerenciar')) return false;
  const frota = tipoMotorista === 'FROTA' ? 'ADMINISTRATIVA' : tipoMotorista === 'SVO' ? 'SVO' : null;
  return podeEditarFrota(perfil, frota);
}

/** Tipos de operação que o perfil pode agendar (administrativa) ou alocar (SVO) em Viagens. */
export function operacoesAgendaveis(perfil: Perfil | null | undefined): TipoFrota[] {
  const tipos: TipoFrota[] = [];
  if (perfilPode(perfil, 'viagens.agendar')) tipos.push('ADMINISTRATIVA');
  if (perfilPode(perfil, 'viagens.alocarSvo')) tipos.push('SVO');
  return tipos;
}

/**
 * Abas de Viagens. Administrativo: quem gerencia ou executa a frota administrativa e, com a
 * consulta própria do backend (SCRUM-179), o Gestor SVO acompanhando só as viagens que pediu.
 */
export function abasDeViagens(
  perfil: Perfil | null | undefined,
  minhasViagensDisponivel: boolean,
): TipoFrota[] {
  const abas: TipoFrota[] = [];
  if (
    perfilPode(perfil, 'viagens.operacaoAdministrativa') ||
    (minhasViagensDisponivel && perfilPode(perfil, 'viagens.acompanharProprias'))
  ) {
    abas.push('ADMINISTRATIVA');
  }
  if (perfilPode(perfil, 'viagens.operacaoSvo')) abas.push('SVO');
  // A operação do próprio perfil vem primeiro
  return FROTA_DO_PERFIL[perfil as Perfil] === 'SVO' ? abas.reverse() : abas;
}

/** Abas disponíveis para cada perfil, sem conceder autorização no backend. */
export function abasDeVeiculos(perfil: Perfil | null | undefined): TipoFrota[] {
  if (perfil === ADMINISTRADOR) return ['ADMINISTRATIVA', 'SVO'];
  if (perfil === GESTOR_SVO) return ['SVO', 'ADMINISTRATIVA'];
  if (perfil === GESTOR_FROTA || perfil === MOTORISTA_FROTA) return ['ADMINISTRATIVA'];
  if (perfil === MOTORISTA_SVO) return ['SVO'];
  return [];
}

// ---------------------------------------------------------------------------
// Avaliador dinâmico baseado em GET /api/auth/autorizacao (SCRUM-418 / 419)
// ---------------------------------------------------------------------------

function operacaoDaFrota(tipoFrota: string | null | undefined): OperacaoRBAC | null {
  if (tipoFrota === 'ADMINISTRATIVA' || tipoFrota === 'FROTA') return 'ADM';
  if (tipoFrota === 'SVO') return 'SVO';
  return null;
}

/**
 * Concessões ativas para fins de interface: inclui `capacidades` (imediatamente liberadas)
 * e `condicionadas` cujo motivo é `CONTEXTO_DO_RECURSO` (ex.: `VINCULADO`/`PROPRIO`).
 * Nunca inclui `UNIDADE_NAO_ASSOCIADA` nem bloqueios administrativos.
 */
function capacidadesAtivas(auth: AutorizacaoEfetiva): AutorizacaoCapacidade[] {
  return [
    ...auth.capacidades,
    ...auth.condicionadas.filter((c) => c.motivo === 'CONTEXTO_DO_RECURSO'),
  ];
}

export function autorizacaoTemCapacidade(
  auth: AutorizacaoEfetiva | null | undefined,
  codigo: string,
  opcoes?: { operacao?: OperacaoRBAC; alcances?: AlcanceRBAC[] },
): boolean {
  if (!auth) return false;
  return capacidadesAtivas(auth).some((c) => {
    if (c.codigo !== codigo) return false;
    if (opcoes?.operacao && c.operacao !== opcoes.operacao && c.operacao !== 'GLOBAL') return false;
    if (opcoes?.alcances && !opcoes.alcances.includes(c.alcance)) return false;
    return true;
  });
}

function algumaCapacidade(
  auth: AutorizacaoEfetiva,
  codigos: string[],
  opcoes?: { operacao?: OperacaoRBAC; alcances?: AlcanceRBAC[] },
): boolean {
  return codigos.some((codigo) => autorizacaoTemCapacidade(auth, codigo, opcoes));
}

/**
 * Assinatura determinística da competência efetiva (D51): inclui classe, versões, associação SVO,
 * operações, capacidades liberadas e condicionadas. Ignora alterações cosméticas (como `classe.nome`)
 * para não invalidar sessão nem desmontar telas sem mudança real de competência.
 */
export function assinaturaAutorizacaoEfetiva(auth: AutorizacaoEfetiva | null | undefined): string {
  if (!auth) return 'sem-autorizacao';
  const ops = [...auth.operacoes].sort().join(',');
  const caps = auth.capacidades
    .map((c) => `${c.codigo}|${c.operacao}|${c.alcance}`)
    .sort()
    .join(';');
  const conds = (auth.condicionadas ?? [])
    .map((c) => `${c.codigo}|${c.operacao}|${c.alcance}|${c.motivo ?? ''}`)
    .sort()
    .join(';');
  return [
    auth.classe.id,
    auth.versao_autorizacao,
    auth.classe.versao_permissoes,
    auth.associado_svo ? '1' : '0',
    ops,
    caps,
    conds,
  ].join('#');
}

export function autorizacaoPode(
  auth: AutorizacaoEfetiva | null | undefined,
  permissao: Permissao,
): boolean {
  if (!auth) return false;
  switch (permissao) {
    case 'inicio.painelGerencial':
      return autorizacaoTemCapacidade(auth, 'dashboard.indicadores');
    case 'solicitacoes.acessar':
      return algumaCapacidade(auth, [
        'solicitacoes_adm.criar',
        'solicitacoes_adm.consultar',
        'solicitacoes_svo.consultar',
        'solicitacoes_svo.criar',
      ]);
    case 'solicitacoes.criar':
      return autorizacaoTemCapacidade(auth, 'solicitacoes_adm.criar');
    case 'solicitacoes.listarTodas':
      return autorizacaoTemCapacidade(auth, 'solicitacoes_adm.consultar');
    case 'solicitacoes.analisar':
      return algumaCapacidade(auth, ['solicitacoes_adm.aprovar', 'solicitacoes_adm.recusar']);
    case 'solicitacoes.agendar':
    case 'viagens.agendar':
      return autorizacaoTemCapacidade(auth, 'viagens.agendar', { operacao: 'ADM' });
    case 'solicitacoes.excluir':
      return autorizacaoTemCapacidade(auth, 'solicitacoes_adm.excluir');

    case 'triagemSvo.acessar':
      return algumaCapacidade(auth, ['solicitacoes_svo.consultar', 'solicitacoes_svo.criar']);
    case 'triagemSvo.analisar':
      return algumaCapacidade(auth, [
        'solicitacoes_svo.iniciar_analise',
        'solicitacoes_svo.confirmar',
        'solicitacoes_svo.recusar',
      ]);
    case 'triagemSvo.excluir':
      return autorizacaoTemCapacidade(auth, 'solicitacoes_svo.excluir');

    case 'viagens.acessar':
      return algumaCapacidade(auth, ['viagens.consultar', 'viagens.consultar_proprias']);
    case 'coletasProprias.acessar':
      return autorizacaoTemCapacidade(auth, 'coletas_svo.consultar_designadas');
    case 'viagens.alocarSvo':
      return autorizacaoTemCapacidade(auth, 'viagens.agendar', { operacao: 'SVO' });
    case 'viagens.cancelar':
      return autorizacaoTemCapacidade(auth, 'viagens.cancelar');
    case 'viagens.operacaoAdministrativa':
      return autorizacaoTemCapacidade(auth, 'viagens.consultar', { operacao: 'ADM' });
    case 'viagens.operacaoSvo':
      return autorizacaoTemCapacidade(auth, 'viagens.consultar', { operacao: 'SVO' });
    case 'viagens.acompanharProprias':
      return autorizacaoTemCapacidade(auth, 'viagens.consultar_proprias');
    case 'viagens.executar':
      return algumaCapacidade(auth, ['viagens.iniciar', 'viagens.finalizar'], { operacao: 'ADM' });
    case 'viagens.executarSvo':
      return algumaCapacidade(auth, ['viagens.iniciar', 'viagens.finalizar'], {
        operacao: 'SVO',
        alcances: ['VINCULADO'],
      });

    case 'agenda.acessar':
      return autorizacaoTemCapacidade(auth, 'viagens.consultar', { alcances: ['OPERACAO', 'UNIDADES'] });

    case 'veiculos.acessar':
    case 'veiculos.detalhes':
      return autorizacaoTemCapacidade(auth, 'veiculos.consultar');
    case 'veiculos.cadastrar':
      return algumaCapacidade(auth, ['veiculos.criar', 'veiculos.editar']);

    case 'abastecimentos.acessar':
      return autorizacaoTemCapacidade(auth, 'abastecimentos.consultar');
    case 'abastecimentos.registrar':
      return autorizacaoTemCapacidade(auth, 'abastecimentos.criar');
    case 'abastecimentos.editar':
      return autorizacaoTemCapacidade(auth, 'abastecimentos.editar');
    case 'abastecimentos.excluir':
      return autorizacaoTemCapacidade(auth, 'abastecimentos.excluir');

    case 'manutencoes.acessar':
      return autorizacaoTemCapacidade(auth, 'manutencoes.consultar');
    case 'manutencoes.gerenciar':
      return algumaCapacidade(auth, ['manutencoes.criar', 'manutencoes.editar', 'manutencoes.mudar_status']);

    case 'multas.acessar':
      return autorizacaoTemCapacidade(auth, 'multas.consultar');
    case 'multas.gerenciar':
      return algumaCapacidade(auth, ['multas.criar', 'multas.editar', 'multas.registrar_conferencia']);

    case 'documentos.gerenciar':
      return algumaCapacidade(auth, [
        'documentos.consultar_veiculo',
        'documentos.criar_veiculo',
        'documentos.renovar_veiculo',
      ]);

    case 'equipe.acessar':
      return algumaCapacidade(auth, [
        'usuarios.consultar',
        'classes.consultar',
        'motoristas.consultar',
        'equipes_svo.consultar',
      ]);
    case 'motoristas.acessar':
      return autorizacaoTemCapacidade(auth, 'motoristas.consultar');
    case 'motoristas.gerenciar':
      return algumaCapacidade(auth, [
        'motoristas.criar',
        'motoristas.editar',
        'motoristas.registrar_conferencia',
      ]);
    case 'equipeSvo.acessar':
      return autorizacaoTemCapacidade(auth, 'equipes_svo.consultar');
    case 'equipeSvo.gerenciar':
      return algumaCapacidade(auth, [
        'equipes_svo.criar',
        'equipes_svo.editar',
        'equipes_svo.criar_integrante',
        'equipes_svo.editar_integrante',
        'equipes_svo.vincular_integrante',
        'equipes_svo.desvincular_integrante',
      ]);
    case 'usuarios.consultar':
      return autorizacaoTemCapacidade(auth, 'usuarios.consultar');
    case 'usuarios.criar':
      return autorizacaoTemCapacidade(auth, 'usuarios.criar');
    case 'usuarios.editar':
      return autorizacaoTemCapacidade(auth, 'usuarios.editar');
    case 'usuarios.alterarAtividade':
      return autorizacaoTemCapacidade(auth, 'usuarios.alterar_atividade');
    case 'usuarios.redefinirSenha':
      return autorizacaoTemCapacidade(auth, 'usuarios.redefinir_senha');
    case 'usuarios.remover':
      return autorizacaoTemCapacidade(auth, 'usuarios.remover');
    case 'usuarios.gerenciar':
      return algumaCapacidade(auth, [
        'usuarios.consultar',
        'usuarios.criar',
        'usuarios.editar',
        'usuarios.alterar_atividade',
        'usuarios.redefinir_senha',
        'usuarios.remover',
      ]);

    case 'classes.acessar':
      return autorizacaoTemCapacidade(auth, 'classes.consultar');
    case 'classes.criar':
      return autorizacaoTemCapacidade(auth, 'classes.criar');
    case 'classes.editar':
      return autorizacaoTemCapacidade(auth, 'classes.editar');
    case 'classes.duplicar':
      return autorizacaoTemCapacidade(auth, 'classes.duplicar');
    case 'classes.arquivar':
      return autorizacaoTemCapacidade(auth, 'classes.arquivar');
    case 'classes.atribuir':
      return autorizacaoTemCapacidade(auth, 'classes.atribuir');
    case 'classes.delegar':
      return autorizacaoTemCapacidade(auth, 'classes.delegar');

    case 'unidades.gerenciarGestores':
      return algumaCapacidade(auth, ['unidades.associar_gestor', 'unidades.remover_gestor']);
    case 'unidades.editarLocalizacao':
      return autorizacaoTemCapacidade(auth, 'unidades.editar_localizacao');

    case 'auditoria.acessar':
      return autorizacaoTemCapacidade(auth, 'auditoria.consultar');
    case 'evidenciasOdometro.ver':
      return algumaCapacidade(auth, ['odometro.consultar', 'odometro.consultar_arquivo']);
    case 'historicoGps.consultar':
      return autorizacaoTemCapacidade(auth, 'historico_gps.consultar');
    case 'historicoGps.exportar':
      return autorizacaoTemCapacidade(auth, 'historico_gps.exportar');
    case 'relatorios.exportar':
      return algumaCapacidade(auth, [
        'relatorios.consultar',
        'relatorios.exportar_viagens',
        'relatorios.exportar_abastecimentos',
        'relatorios.exportar_manutencoes',
        'relatorios.exportar_multas',
      ]);
    default:
      return false;
  }
}

const CAPACIDADES_POR_PERMISSAO_FROTA: Partial<Record<Permissao, string[]>> = {
  'veiculos.acessar': ['veiculos.consultar'],
  'veiculos.detalhes': ['veiculos.consultar'],
  'veiculos.cadastrar': ['veiculos.criar', 'veiculos.editar'],
  'viagens.cancelar': ['viagens.cancelar'],
  'viagens.executar': ['viagens.iniciar', 'viagens.finalizar'],
  'abastecimentos.acessar': ['abastecimentos.consultar'],
  'abastecimentos.registrar': ['abastecimentos.criar'],
  'abastecimentos.editar': ['abastecimentos.editar'],
  'abastecimentos.excluir': ['abastecimentos.excluir'],
  'manutencoes.acessar': ['manutencoes.consultar'],
  'manutencoes.gerenciar': ['manutencoes.criar', 'manutencoes.editar', 'manutencoes.mudar_status'],
  'multas.acessar': ['multas.consultar'],
  'multas.gerenciar': ['multas.criar', 'multas.editar', 'multas.registrar_conferencia'],
  'documentos.gerenciar': ['documentos.consultar_veiculo', 'documentos.criar_veiculo', 'documentos.renovar_veiculo'],
  'motoristas.gerenciar': ['motoristas.criar', 'motoristas.editar', 'motoristas.registrar_conferencia'],
  'evidenciasOdometro.ver': ['odometro.consultar', 'odometro.consultar_arquivo'],
  'historicoGps.consultar': ['historico_gps.consultar'],
  'historicoGps.exportar': ['historico_gps.exportar'],
  'relatorios.exportar': [
    'relatorios.consultar',
    'relatorios.exportar_viagens',
    'relatorios.exportar_abastecimentos',
    'relatorios.exportar_manutencoes',
    'relatorios.exportar_multas',
  ],
};

export function autorizacaoPodeNaFrota(
  auth: AutorizacaoEfetiva | null | undefined,
  permissao: Permissao,
  tipoFrota: string | null | undefined,
): boolean {
  if (!auth) return false;
  const op = operacaoDaFrota(tipoFrota);
  if (!op) return false;
  if (permissao === 'viagens.executarSvo') {
    return op === 'SVO' && autorizacaoPode(auth, 'viagens.executarSvo');
  }
  const codigos = CAPACIDADES_POR_PERMISSAO_FROTA[permissao];
  if (codigos) return algumaCapacidade(auth, codigos, { operacao: op });
  return autorizacaoPode(auth, permissao) && (auth.operacoes.includes(op) || auth.operacoes.includes('GLOBAL'));
}

export function autorizacaoPodeVerDetalhesDaFrota(
  auth: AutorizacaoEfetiva | null | undefined,
  tipoFrota: string | null | undefined,
): boolean {
  if (!auth) return false;
  const op = operacaoDaFrota(tipoFrota);
  if (!op) return false;
  return autorizacaoTemCapacidade(auth, 'veiculos.consultar', { operacao: op });
}

export function autorizacaoPodeGerenciarMotorista(
  auth: AutorizacaoEfetiva | null | undefined,
  tipoMotorista: string | null | undefined,
): boolean {
  if (!auth) return false;
  const op = operacaoDaFrota(tipoMotorista);
  if (!op) return false;
  return algumaCapacidade(auth, ['motoristas.criar', 'motoristas.editar', 'motoristas.registrar_conferencia'], {
    operacao: op,
  });
}

export function autorizacaoOperacoesAgendaveis(auth: AutorizacaoEfetiva | null | undefined): TipoFrota[] {
  if (!auth) return [];
  const tipos: TipoFrota[] = [];
  if (autorizacaoTemCapacidade(auth, 'viagens.agendar', { operacao: 'ADM' })) tipos.push('ADMINISTRATIVA');
  if (autorizacaoTemCapacidade(auth, 'viagens.agendar', { operacao: 'SVO' })) tipos.push('SVO');
  return tipos;
}

export function autorizacaoAbasDeViagens(
  auth: AutorizacaoEfetiva | null | undefined,
  minhasViagensDisponivel: boolean,
): TipoFrota[] {
  if (!auth) return [];
  const temAdm =
    autorizacaoTemCapacidade(auth, 'viagens.consultar', { operacao: 'ADM' }) ||
    (minhasViagensDisponivel && autorizacaoTemCapacidade(auth, 'viagens.consultar_proprias'));
  const temSvo = autorizacaoTemCapacidade(auth, 'viagens.consultar', { operacao: 'SVO' });
  const abas: TipoFrota[] = [];
  if (temAdm) abas.push('ADMINISTRATIVA');
  if (temSvo) abas.push('SVO');
  if (auth.classe.codigo_legado === GESTOR_SVO || auth.classe.codigo_legado === MOTORISTA_SVO) {
    return abas.reverse();
  }
  return abas;
}

export function autorizacaoAbasDeVeiculos(auth: AutorizacaoEfetiva | null | undefined): TipoFrota[] {
  if (!auth) return [];
  const temAdm =
    autorizacaoTemCapacidade(auth, 'veiculos.consultar', { operacao: 'ADM' }) ||
    autorizacaoTemCapacidade(auth, 'veiculos.consultar_disponibilidade_adm', { operacao: 'ADM' });
  const temSvo = autorizacaoTemCapacidade(auth, 'veiculos.consultar', { operacao: 'SVO' });
  const abas: TipoFrota[] = [];
  if (temAdm) abas.push('ADMINISTRATIVA');
  if (temSvo) abas.push('SVO');
  if (auth.classe.codigo_legado === GESTOR_SVO || auth.classe.codigo_legado === MOTORISTA_SVO) {
    return abas.reverse();
  }
  return abas;
}

export function autorizacaoFrotasAgenda(auth: AutorizacaoEfetiva | null | undefined): TipoFrota[] {
  if (!auth) return [];
  const frotas: TipoFrota[] = [];
  if (autorizacaoTemCapacidade(auth, 'viagens.consultar', { operacao: 'ADM', alcances: ['OPERACAO', 'UNIDADES'] })) {
    frotas.push('ADMINISTRATIVA');
  }
  if (autorizacaoTemCapacidade(auth, 'viagens.consultar', { operacao: 'SVO', alcances: ['OPERACAO', 'UNIDADES'] })) {
    frotas.push('SVO');
  }
  return frotas;
}

/** `const { pode, podeNaFrota } = usePermissao()` → `pode('viagens.agendar')`. */
export function usePermissao() {
  const { usuario, autorizacao } = useAuth();
  const perfil = usuario?.perfil;
  // Em runtime real o AuthProvider sempre entrega `autorizacao` (AutorizacaoEfetiva | null).
  // `autorizacao === undefined` ocorre exclusivamente em mocks unitários parciais legados.
  const usarRbacDinamico = autorizacao !== undefined;

  return {
    autorizacao: autorizacao ?? null,
    temCapacidade: (codigo: string, opcoes?: { operacao?: OperacaoRBAC; alcances?: AlcanceRBAC[] }) =>
      usarRbacDinamico ? autorizacaoTemCapacidade(autorizacao, codigo, opcoes) : false,
    pode: (permissao: Permissao) =>
      usarRbacDinamico ? autorizacaoPode(autorizacao, permissao) : perfilPode(perfil, permissao),
    /** Permissão da ação + regra de frota (cada classe só nas operações concedidas). */
    podeNaFrota: (permissao: Permissao, tipoFrota: string | null | undefined) =>
      usarRbacDinamico
        ? autorizacaoPodeNaFrota(autorizacao, permissao, tipoFrota)
        : perfilPode(perfil, permissao) && podeEditarFrota(perfil, tipoFrota),
    /** Km, custos e históricos do veículo (conforme escopo efetivo da classe). */
    podeVerDetalhesDaFrota: (tipoFrota: string | null | undefined) =>
      usarRbacDinamico
        ? autorizacaoPodeVerDetalhesDaFrota(autorizacao, tipoFrota)
        : podeVerDetalhesDaFrota(perfil, tipoFrota),
    /** Operações que a classe pode abrir no agendamento de viagens. */
    operacoesAgendaveis: () =>
      usarRbacDinamico ? autorizacaoOperacoesAgendaveis(autorizacao) : operacoesAgendaveis(perfil),
    /** Abas Administrativo/SVO de Viagens que a classe pode ver. */
    abasDeViagens: () =>
      usarRbacDinamico
        ? autorizacaoAbasDeViagens(autorizacao, recursoAtivo('minhasViagensAdministrativas'))
        : abasDeViagens(perfil, recursoAtivo('minhasViagensAdministrativas')),
    /** Abas Administrativo/SVO de Veículos que a classe pode ver. */
    abasDeVeiculos: () =>
      usarRbacDinamico ? autorizacaoAbasDeVeiculos(autorizacao) : abasDeVeiculos(perfil),
    /** Frotas visíveis na Agenda. */
    frotasAgenda: () =>
      usarRbacDinamico
        ? autorizacaoFrotasAgenda(autorizacao)
        : perfil === ADMINISTRADOR
          ? (['ADMINISTRATIVA', 'SVO'] as TipoFrota[])
          : perfil === GESTOR_FROTA
            ? (['ADMINISTRATIVA'] as TipoFrota[])
            : perfil === GESTOR_SVO
              ? (['SVO'] as TipoFrota[])
              : ([] as TipoFrota[]),
    /** Cadastro e edição de CNH do motorista desse tipo (SCRUM-308). */
    podeGerenciarMotorista: (tipoMotorista: string | null | undefined) =>
      usarRbacDinamico
        ? autorizacaoPodeGerenciarMotorista(autorizacao, tipoMotorista)
        : podeGerenciarMotorista(perfil, tipoMotorista),
  };
}
