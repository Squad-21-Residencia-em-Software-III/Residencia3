import type { Perfil } from '../../constants/perfis';
import type { AlcanceRBAC, ConcessaoRBAC, OperacaoRBAC } from '../../models/classesAcessoModel';
import { anexarContextoSessao } from '../../services/contextoSessao';

export function comSessaoTeste<T extends { id: number }>(usuario: T): T {
  return anexarContextoSessao(usuario as never, {
    usuarioId: usuario.id,
    versaoSessao: 1,
    versaoAutorizacao: 1,
    sessaoExp: Math.floor(Date.now() / 1000) + 3600,
  }) as unknown as T;
}

const g = (
  codigo: string,
  operacao: OperacaoRBAC,
  alcance: AlcanceRBAC,
  opcoes: { sensivel?: boolean; reservada?: boolean } = {},
): ConcessaoRBAC => ({
  permissao_id: 1,
  codigo,
  modulo: codigo.split('.')[0]!,
  operacao,
  alcance,
  sensivel: opcoes.sensivel ?? false,
  reservada: opcoes.reservada ?? false,
  bloqueada: false,
});

const adm = (codigos: string[], alcance: AlcanceRBAC = 'OPERACAO', opcoes?: { sensivel?: boolean; reservada?: boolean }) =>
  codigos.map((c) => g(c, 'ADM', alcance, opcoes));
const svo = (codigos: string[], alcance: AlcanceRBAC = 'OPERACAO', opcoes?: { sensivel?: boolean; reservada?: boolean }) =>
  codigos.map((c) => g(c, 'SVO', alcance, opcoes));
const glb = (codigos: string[], alcance: AlcanceRBAC = 'GLOBAL', opcoes?: { sensivel?: boolean; reservada?: boolean }) =>
  codigos.map((c) => g(c, 'GLOBAL', alcance, opcoes));

const NOTIF_PROPRIAS = [
  'notificacoes.consultar', 'notificacoes.marcar_lidas', 'notificacoes.consultar_preferencias',
  'notificacoes.editar_preferencias', 'notificacoes.consultar_push', 'notificacoes.assinar_push',
  'notificacoes.cancelar_push',
];

const SOL_ADM_GESTAO = [
  'solicitacoes_adm.consultar', 'solicitacoes_adm.disponibilidade', 'solicitacoes_adm.aprovar',
  'solicitacoes_adm.recusar', 'solicitacoes_adm.excluir',
];
const SOL_ADM_ROTEIRO_GESTAO = ['solicitacoes_adm.consultar_roteiro', 'solicitacoes_adm.consultar_versoes', 'solicitacoes_adm.editar_roteiro'];
const SOL_SVO_TODAS = [
  'solicitacoes_svo.consultar', 'solicitacoes_svo.criar', 'solicitacoes_svo.iniciar_analise',
  'solicitacoes_svo.confirmar', 'solicitacoes_svo.recusar', 'solicitacoes_svo.excluir',
  'solicitacoes_svo.verificar_autenticidade', 'solicitacoes_svo.corrigir_local',
  'solicitacoes_svo.decidir_cancelamento', 'solicitacoes_svo.revogar_credencial',
  'solicitacoes_svo.consultar_mascarado', 'solicitacoes_svo.revelar_documento',
  'solicitacoes_svo.revelar_saude', 'solicitacoes_svo.emitir_recuperacao_acesso',
];
const COLETAS_SVO_GESTAO = [
  'coletas_svo.consultar_pendentes', 'coletas_svo.consultar_alertas', 'coletas_svo.consultar_designacoes',
  'coletas_svo.reprogramar', 'coletas_svo.consultar_sede', 'coletas_svo.consultar_roteiro',
  'coletas_svo.publicar_roteiro', 'coletas_svo.consultar_versoes', 'coletas_svo.consultar_correcoes',
  'coletas_svo.decidir_correcao',
];
const EQUIPES_SVO_TODAS = [
  'equipes_svo.consultar', 'equipes_svo.consultar_disponibilidade', 'equipes_svo.criar', 'equipes_svo.editar',
  'equipes_svo.consultar_integrantes', 'equipes_svo.consultar_integrantes_disponiveis',
  'equipes_svo.criar_integrante', 'equipes_svo.editar_integrante',
  'equipes_svo.vincular_integrante', 'equipes_svo.desvincular_integrante',
];
const VEICULOS_GESTAO = ['veiculos.consultar', 'veiculos.criar', 'veiculos.editar', 'veiculos.inativar', 'veiculos.reativar'];
const MOTORISTAS_GESTAO = [
  'motoristas.consultar', 'motoristas.consultar_elegiveis', 'motoristas.consultar_cnh',
  'motoristas.criar', 'motoristas.editar', 'motoristas.consultar_conferencias', 'motoristas.registrar_conferencia',
];
const MANUTENCOES_TODAS = ['manutencoes.consultar', 'manutencoes.criar', 'manutencoes.editar', 'manutencoes.mudar_status', 'manutencoes.excluir'];
const MULTAS_TODAS = [
  'multas.consultar', 'multas.consultar_resumo', 'multas.consultar_candidatos', 'multas.consultar_vinculo',
  'multas.vincular_motorista', 'multas.consultar_fontes', 'multas.consultar_conferencias',
  'multas.registrar_conferencia', 'multas.criar', 'multas.editar', 'multas.excluir',
];
const DOCUMENTOS_TODOS = ['documentos.consultar_vencimentos', 'documentos.consultar_veiculo', 'documentos.criar_veiculo', 'documentos.renovar_veiculo'];
const RELATORIOS_TODOS = ['relatorios.consultar', 'relatorios.exportar_viagens', 'relatorios.exportar_abastecimentos', 'relatorios.exportar_manutencoes', 'relatorios.exportar_multas'];
const MAPAS_TODOS = ['mapas.buscar', 'mapas.reverso', 'mapas.calcular_rota'];
const GPS_GESTAO = ['gps.consultar_politica', 'gps.consultar_dispensa', 'gps.decidir_dispensa', 'gps.revogar_dispensa', 'gps.consultar_emergencias', 'gps.decidir_emergencia'];
const ODOMETRO_GESTAO = ['odometro.consultar', 'odometro.enviar', 'odometro.consultar_configuracao', 'odometro.consultar_arquivo', 'odometro.consultar_excecoes', 'odometro.decidir_excecao'];

const CONCESSOES_COMUNS_TODOS: ConcessaoRBAC[] = [
  ...glb(NOTIF_PROPRIAS, 'PROPRIO'),
  ...glb(['motoristas.consultar_proprio'], 'PROPRIO'),
  ...adm(['solicitacoes_adm.consultar_proprias'], 'PROPRIO'),
];

/** Espelha exatamente o catálogo completo da SCRUM-416 + SCRUM-418 para testes unitários sem banco. */
export function concessoesLegadasDoPerfil(perfil: Perfil | string): ConcessaoRBAC[] {
  switch (perfil) {
    case 'ADMINISTRADOR':
      return [
        ...CONCESSOES_COMUNS_TODOS,
        ...adm(['solicitacoes_adm.consultar_proprias_motorista', 'solicitacoes_adm.criar'], 'PROPRIO'),
        ...adm(['dashboard.indicadores', ...SOL_ADM_GESTAO, ...SOL_ADM_ROTEIRO_GESTAO, 'viagens.consultar', 'viagens.iniciar', 'viagens.finalizar', 'viagens.agendar', 'viagens.cancelar', 'viagens.reprogramar_adm', 'historico_gps.consultar', 'historico_gps.exportar', ...VEICULOS_GESTAO, ...MOTORISTAS_GESTAO, 'abastecimentos.consultar', 'abastecimentos.criar', 'abastecimentos.editar', 'abastecimentos.excluir', ...MANUTENCOES_TODAS, ...MULTAS_TODAS, ...DOCUMENTOS_TODOS, ...RELATORIOS_TODOS, ...GPS_GESTAO, ...ODOMETRO_GESTAO, 'paradas_adm.solicitar_confirmacao', 'paradas_adm.avaliar_permanencia']),
        ...adm(MAPAS_TODOS, 'PROPRIO'),
        ...svo(['dashboard.indicadores', ...SOL_SVO_TODAS, 'viagens.consultar', 'viagens.iniciar', 'viagens.finalizar', 'viagens.agendar', 'viagens.cancelar', ...COLETAS_SVO_GESTAO, 'historico_gps.consultar', 'historico_gps.exportar', ...VEICULOS_GESTAO, 'veiculos.disponiveis', 'veiculos.ocupacao', ...MOTORISTAS_GESTAO, ...EQUIPES_SVO_TODAS, 'abastecimentos.consultar', 'abastecimentos.criar', 'abastecimentos.editar', 'abastecimentos.excluir', ...MANUTENCOES_TODAS, ...MULTAS_TODAS, ...DOCUMENTOS_TODOS, ...RELATORIOS_TODOS, ...MAPAS_TODOS, ...GPS_GESTAO, ...ODOMETRO_GESTAO]),
        ...glb(['usuarios.consultar', 'usuarios.criar', 'usuarios.editar', 'usuarios.redefinir_senha', 'usuarios.alterar_atividade']),
        ...glb(['usuarios.remover'], 'GLOBAL', { reservada: true, sensivel: true }),
        ...glb(['classes.consultar_catalogo', 'classes.consultar', 'classes.criar', 'classes.duplicar', 'classes.editar', 'classes.arquivar', 'classes.atribuir']),
        ...glb(['classes.delegar'], 'GLOBAL', { reservada: true }),
        ...glb(['unidades.consultar', 'unidades.consultar_localizacao', 'unidades.editar_localizacao', 'unidades.consultar_historico', 'unidades.consultar_gestores', 'unidades.associar_gestor', 'unidades.remover_gestor']),
        ...glb(['auditoria.consultar'], 'GLOBAL', { sensivel: true }),
        ...glb(['notificacoes.consultar_metricas'], 'GLOBAL', { reservada: true }),
      ];
    case 'GESTOR_FROTA':
      return [
        ...CONCESSOES_COMUNS_TODOS,
        ...adm(['solicitacoes_adm.consultar_proprias_motorista', 'solicitacoes_adm.criar', ...MAPAS_TODOS], 'PROPRIO'),
        ...adm(['dashboard.indicadores', ...SOL_ADM_GESTAO, 'viagens.consultar', 'viagens.iniciar', 'viagens.finalizar', 'viagens.agendar', 'viagens.cancelar', ...VEICULOS_GESTAO, ...MOTORISTAS_GESTAO, 'abastecimentos.consultar', 'abastecimentos.criar', 'abastecimentos.editar', 'abastecimentos.excluir', ...MANUTENCOES_TODAS, ...MULTAS_TODAS, ...DOCUMENTOS_TODOS, ...RELATORIOS_TODOS, ...ODOMETRO_GESTAO]),
        ...adm([...SOL_ADM_ROTEIRO_GESTAO, 'viagens.reprogramar_adm', 'historico_gps.consultar', 'historico_gps.exportar', ...GPS_GESTAO, 'paradas_adm.solicitar_confirmacao', 'paradas_adm.avaliar_permanencia'], 'UNIDADES'),
        ...glb(['unidades.consultar']),
      ];
    case 'GESTOR_SVO':
      return [
        ...CONCESSOES_COMUNS_TODOS,
        ...adm(['solicitacoes_adm.criar', 'solicitacoes_adm.excluir', 'solicitacoes_adm.consultar_roteiro', 'viagens.consultar_proprias', ...MAPAS_TODOS], 'PROPRIO'),
        ...adm(['veiculos.consultar_disponibilidade_adm'], 'OPERACAO'),
        ...svo(['dashboard.indicadores', ...SOL_SVO_TODAS, 'viagens.consultar', 'viagens.iniciar', 'viagens.finalizar', 'viagens.agendar', 'viagens.cancelar', ...COLETAS_SVO_GESTAO, 'historico_gps.consultar', 'historico_gps.exportar', ...VEICULOS_GESTAO, 'veiculos.disponiveis', 'veiculos.ocupacao', ...MOTORISTAS_GESTAO, ...EQUIPES_SVO_TODAS, ...MAPAS_TODOS, ...GPS_GESTAO, ...ODOMETRO_GESTAO], 'UNIDADES'),
        ...glb(['unidades.consultar']),
      ];
    case 'SOLICITANTE':
      return [
        ...CONCESSOES_COMUNS_TODOS,
        ...adm(['solicitacoes_adm.consultar_proprias_motorista', 'solicitacoes_adm.criar', 'solicitacoes_adm.excluir', 'solicitacoes_adm.consultar_roteiro', ...MAPAS_TODOS], 'PROPRIO'),
        ...glb(['unidades.consultar']),
      ];
    case 'MOTORISTA_FROTA':
      return [
        ...CONCESSOES_COMUNS_TODOS,
        ...adm(['solicitacoes_adm.consultar_proprias_motorista'], 'PROPRIO'),
        ...adm(['solicitacoes_adm.consultar_roteiro', 'viagens.consultar', 'viagens.iniciar', 'viagens.finalizar', 'historico_gps.consultar', 'veiculos.consultar', 'abastecimentos.consultar', 'abastecimentos.criar', 'abastecimentos.editar', 'abastecimentos.excluir', 'gps.consultar_captura', 'gps.sincronizar_posicoes', 'gps.consultar_politica', 'gps.consultar_dispensa', 'gps.solicitar_dispensa', 'paradas_adm.consultar_proximidade', 'paradas_adm.solicitar_confirmacao', 'paradas_adm.decidir_confirmacao', 'paradas_adm.avaliar_permanencia', 'odometro.consultar', 'odometro.enviar', 'odometro.consultar_configuracao', 'odometro.solicitar_excecao'], 'VINCULADO'),
        ...glb(['unidades.consultar']),
      ];
    case 'MOTORISTA_SVO':
      return [
        ...CONCESSOES_COMUNS_TODOS,
        ...adm(['solicitacoes_adm.consultar_proprias_motorista'], 'PROPRIO'),
        ...svo(['viagens.consultar', 'viagens.iniciar', 'viagens.finalizar', 'coletas_svo.registrar_chegada', 'coletas_svo.consultar_roteiro', 'coletas_svo.consultar_correcoes', 'coletas_svo.solicitar_correcao', 'coletas_svo.finalizar_deslocamento', 'historico_gps.consultar', 'veiculos.consultar', 'abastecimentos.consultar', 'abastecimentos.criar', 'abastecimentos.editar', 'abastecimentos.excluir', 'gps.consultar_captura', 'gps.sincronizar_posicoes', 'gps.consultar_politica', 'gps.consultar_dispensa', 'gps.solicitar_dispensa', 'odometro.consultar', 'odometro.enviar', 'odometro.consultar_configuracao', 'odometro.solicitar_excecao'], 'VINCULADO'),
        ...glb(['unidades.consultar']),
      ];
    case 'INTEGRANTE_SVO':
      return [
        ...CONCESSOES_COMUNS_TODOS,
        ...adm(['solicitacoes_adm.consultar_proprias_motorista'], 'PROPRIO'),
        ...svo(['coletas_svo.consultar_designadas', 'coletas_svo.consultar_roteiro'], 'VINCULADO'),
      ];
    default:
      return [];
  }
}

/**
 * Helper para testes unitários sem PostgreSQL: resolve ator e concessões a partir do último
 * usuário retornado pelo mock de authService.usuarioDoToken (sem consumir mockResolvedValueOnce).
 */
export function criarClassesAcessoMock(auth: { usuarioDoToken: unknown }) {
  async function usuarioAtual() {
    const fn = auth.usuarioDoToken as {
      (token: string): Promise<{ id: number; nome?: string; perfil: string; ativo?: boolean }>;
      mock?: { results?: Array<{ type: string; value: unknown }> };
    };
    const results = fn.mock?.results;
    if (results?.length) {
      for (let i = results.length - 1; i >= 0; i--) {
        if (results[i]!.type === 'return') {
          try {
            const v = await results[i]!.value as { id?: number; nome?: string; perfil?: string; ativo?: boolean } | undefined;
            if (v && typeof v === 'object' && 'perfil' in v) return v;
          } catch {
            // ignora rejeições anteriores (ex.: teste de 401 anterior)
          }
        }
      }
    }
    return fn('token-teste');
  }
  return {
    travarAutorParaAutorizacao: async () => undefined,
    buscarAtor: async (id?: number) => {
      const u = await usuarioAtual();
      return {
        id: id ?? u?.id ?? 1,
        nome: u?.nome ?? u?.perfil ?? 'USUARIO',
        perfilLegado: u?.perfil ?? 'SOLICITANTE',
        ativo: u?.ativo ?? true,
        estadoClasse: 'ATIVO' as const,
        codigoLegado: u?.perfil ?? null,
        perfilAcessoId: id ?? u?.id ?? 1,
        nomeClasse: u?.perfil ?? 'SOLICITANTE',
        versaoPermissoes: 1,
        versaoAutorizacao: 1,
      };
    },
    buscarConcessoes: async () => {
      const u = await usuarioAtual();
      return concessoesLegadasDoPerfil(u?.perfil ?? '');
    },
  };
}

/**
 * Helper para testes unitários de serviços sem banco: resolve ator e concessões pelo mapa id -> perfil
 * (ou função resolvedora). Mantém integralmente as concessões e negativas do catálogo RBAC.
 */
export function criarClassesAcessoMockPorMapa(
  resolverPerfil: Record<number, Perfil | string> | ((id: number) => Perfil | string | undefined),
) {
  const obterPerfil = (id: number): string | undefined =>
    typeof resolverPerfil === 'function' ? resolverPerfil(id) : resolverPerfil[id];

  return {
    travarAutorParaAutorizacao: async () => undefined,
    buscarAtor: async (id: number) => {
      const perfil = obterPerfil(id);
      if (!perfil) return undefined;
      return {
        id,
        nome: perfil,
        perfilLegado: perfil,
        ativo: true,
        estadoClasse: 'ATIVO' as const,
        codigoLegado: perfil,
        perfilAcessoId: id,
        nomeClasse: perfil,
        versaoPermissoes: 1,
        versaoAutorizacao: 1,
      };
    },
    buscarConcessoes: async (perfilAcessoId: number) => {
      const perfil = obterPerfil(perfilAcessoId);
      return perfil ? concessoesLegadasDoPerfil(perfil) : [];
    },
  };
}

