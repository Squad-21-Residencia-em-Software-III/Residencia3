import { createHash } from 'node:crypto';
import type { Knex } from 'knex';
import { db } from '../config/database';
import type { Perfil } from '../constants/perfis';
import { ORDENS_SVO_COM_RESERVA } from '../constants/statusOrdemSvo';

export interface UsuarioComSenha {
  id: number;
  nome: string;
  email: string;
  senha: string;
  tipo_usuario: string;
  perfil: Perfil;
  perfil_acesso_id?: number;
  classe_nome?: string | null;
  ativo: boolean;
  // Incrementada ao alterar/redefinir a senha ou remover a conta; tokens com versão anterior são recusados
  versao_sessao: number;
  versao_autorizacao: number;
  removido_em?: Date | string | null;
  removido_por?: number | null;
  motivo_remocao?: string | null;
}

export type Usuario = Omit<UsuarioComSenha, 'senha' | 'versao_sessao' | 'versao_autorizacao'>;

export interface BloqueioRemocaoUsuario {
  codigo: string;
  mensagem: string;
}

export interface DependenciaHistoricaUsuario {
  categoria: string;
  quantidade: number;
  descricao: string;
}

export interface InspecaoDependenciasUsuario {
  bloqueios: BloqueioRemocaoUsuario[];
  dependencias_historicas: DependenciaHistoricaUsuario[];
  possui_assinaturas_push: number;
}

export interface NovoUsuario {
  nome: string;
  email: string;
  senha: string;
  tipo_usuario: string;
  perfil: Perfil;
  perfil_acesso_id?: number;
  ativo?: boolean;
}

export type AlteracoesUsuario = Partial<Omit<UsuarioComSenha, 'id' | 'versao_sessao' | 'versao_autorizacao' | 'classe_nome'>>;

export interface FiltrosUsuarios {
  pagina: number;
  limite: number;
  busca?: string;
  perfil?: Perfil;
  ativo?: boolean;
  somente_removidos?: boolean;
}

const TABELA = 'usuarios';
const COLUNAS_PUBLICAS: (keyof Usuario)[] = ['id', 'nome', 'email', 'tipo_usuario', 'perfil', 'perfil_acesso_id', 'ativo'];
const COLUNAS_PUBLICAS_JOIN = [
  'u.id',
  'u.nome',
  'u.email',
  'u.tipo_usuario',
  'u.perfil',
  'u.perfil_acesso_id',
  'pa.nome as classe_nome',
  'u.ativo',
];
const COLUNAS_REMOVIDOS_JOIN = [
  ...COLUNAS_PUBLICAS_JOIN,
  'u.removido_em',
  'u.removido_por',
  'u.motivo_remocao',
];

export const usuarioModel = {
  async listar(filtros: FiltrosUsuarios, conn: Knex = db): Promise<{ dados: Usuario[]; total: number }> {
    const somenteRemovidos = filtros.somente_removidos === true;
    const consulta = conn('usuarios as u')
      .leftJoin('perfis_acesso as pa', 'pa.id', 'u.perfil_acesso_id')
      .modify((q) => {
        if (somenteRemovidos) {
          q.whereNotNull('u.removido_em');
        } else {
          q.whereNull('u.removido_em');
        }
        if (filtros.busca) {
          const termo = `%${filtros.busca}%`;
          q.where((w) => w.whereILike('u.nome', termo).orWhereILike('u.email', termo));
        }
        if (filtros.perfil) q.where('u.perfil', filtros.perfil);
        if (!somenteRemovidos && filtros.ativo !== undefined) q.where('u.ativo', filtros.ativo);
      });

    const ordenacao = somenteRemovidos
      ? consulta.clone().select(COLUNAS_REMOVIDOS_JOIN).orderBy('u.removido_em', 'desc').orderBy('u.id', 'desc')
      : consulta.clone().select(COLUNAS_PUBLICAS_JOIN).orderBy('u.nome');

    const dados = (await ordenacao.limit(filtros.limite).offset((filtros.pagina - 1) * filtros.limite)) as Usuario[];
    const contagem = await consulta.clone().count<{ total: string }[]>({ total: '*' });

    return { dados, total: Number(contagem[0]?.total ?? 0) };
  },

  async buscarPorId(
    id: number,
    conn: Knex = db,
    { bloquear = conn.isTransaction, incluirRemovidos = true } = {},
  ): Promise<Usuario | undefined> {
    const consulta = conn('usuarios as u')
      .leftJoin('perfis_acesso as pa', 'pa.id', 'u.perfil_acesso_id')
      .select([...COLUNAS_PUBLICAS_JOIN, 'u.removido_em'])
      .where('u.id', id);
    if (!incluirRemovidos) consulta.whereNull('u.removido_em');
    return (bloquear ? consulta.forShare('u') : consulta).first() as Promise<Usuario | undefined>;
  },

  async buscarPorIdParaAtualizar(id: number, trx: Knex.Transaction): Promise<UsuarioComSenha | undefined> {
    return trx<UsuarioComSenha>(TABELA).where({ id }).forUpdate().first();
  },

  async travarAdministracao(trx: Knex.Transaction): Promise<void> {
    await trx.raw('SELECT pg_advisory_xact_lock(?, ?)', [166, 408]);
  },

  async contarAdminsAtivos(conn: Knex = db): Promise<number> {
    const row = await conn('usuarios as u')
      .join('perfis_acesso as c', 'c.id', 'u.perfil_acesso_id')
      .where({ 'c.codigo_legado': 'ADMINISTRADOR', 'u.ativo': true })
      .whereNull('u.removido_em')
      .count<{ total: string }>({ total: '*' })
      .first();
    return Number(row?.total ?? 0);
  },

  async buscarPorIdComSenha(id: number, trx?: Knex.Transaction, bloquear = true): Promise<UsuarioComSenha | undefined> {
    const consulta = (trx ?? db)<UsuarioComSenha>(TABELA)
      .select(...COLUNAS_PUBLICAS, 'senha', 'versao_sessao', 'versao_autorizacao', 'removido_em')
      .where({ id });
    return (trx && bloquear ? consulta.forShare() : consulta).first();
  },

  async buscarPorEmailComSenha(email: string): Promise<UsuarioComSenha | undefined> {
    return db<UsuarioComSenha>(TABELA)
      .select(...COLUNAS_PUBLICAS, 'senha', 'versao_sessao', 'versao_autorizacao')
      .where({ email })
      .whereNull('removido_em')
      .first();
  },

  async existeEmail(email: string, ignorarId?: number): Promise<boolean> {
    const encontrado = await db(TABELA)
      .select('id')
      .where({ email })
      .whereNull('removido_em')
      .modify((q) => {
        if (ignorarId !== undefined) q.whereNot('id', ignorarId);
      })
      .first();
    return Boolean(encontrado);
  },

  async criar(dados: NovoUsuario, conn: Knex = db): Promise<Usuario> {
    const [criado] = await conn<UsuarioComSenha>(TABELA).insert(dados).returning(COLUNAS_PUBLICAS);
    return criado as Usuario;
  },

  // Incremento atômico no banco (sem ler e depois gravar): alterações simultâneas geram
  // versões distintas e a última prevalece
  async incrementarVersaoSessao(id: number, conn: Knex = db): Promise<number> {
    const [linha] = await conn(TABELA)
      .where({ id })
      .update({ versao_sessao: conn.raw('versao_sessao + 1') })
      .returning('versao_sessao');
    if (!linha) throw new Error('Usuário não encontrado ao incrementar a versão da sessão');
    return Number((linha as { versao_sessao: number }).versao_sessao);
  },

  async atualizar(id: number, alteracoes: AlteracoesUsuario, conn: Knex = db): Promise<Usuario | undefined> {
    const [atualizado] = await conn<UsuarioComSenha>(TABELA)
      .where({ id })
      .whereNull('removido_em')
      .update(alteracoes)
      .returning(COLUNAS_PUBLICAS);
    return atualizado as Usuario | undefined;
  },

  async inspecionarDependenciasRemocao(
    id: number,
    conn: Knex = db,
  ): Promise<InspecaoDependenciasUsuario> {
    const bloqueios: BloqueioRemocaoUsuario[] = [];
    const dependenciasHistoricas: DependenciaHistoricaUsuario[] = [];

    // Consulta única consolidada: evita roundtrips desnecessários e não dispara queries concorrentes
    // sobre a mesma conexão de transação (Knex.Transaction).
    const { rows } = await conn.raw<{ rows: Array<Record<string, string | number>> }>(
      `SELECT
        -- 1. Compromissos operacionais ativos / não resolvidos
        (SELECT COUNT(*) FROM gestores_unidades WHERE usuario_id = :id) AS unidades_geridas,
        (SELECT COUNT(*) FROM equipes_svo_integrantes WHERE usuario_id = :id AND desvinculado_em IS NULL) AS equipes_ativas,
        (SELECT COUNT(*)
           FROM ordens_svo_integrantes oi
           JOIN ordens_svo o ON o.id = oi.ordem_id
          WHERE oi.usuario_id = :id AND oi.revogado_em IS NULL
            AND (o.status NOT IN ('CONCLUIDA', 'CANCELADA') OR EXISTS (
              SELECT 1 FROM deslocamentos_svo_ordens vinculo
              JOIN deslocamentos_svo ds ON ds.id = vinculo.deslocamento_svo_id
              WHERE vinculo.ordem_svo_id = o.id AND ds.status NOT IN ('CONCLUIDO', 'CANCELADO')
            ))) AS ordens_integrante_ativas,
        (SELECT COUNT(*)
           FROM viagens_frota v
           JOIN motoristas m ON m.id = v.motorista_id
          WHERE m.usuario_id = :id AND v.status IN ('AGENDADA', 'EM_ANDAMENTO')) AS viagens_motorista_ativas,
        (SELECT COUNT(*)
           FROM deslocamentos_svo ds
           JOIN motoristas m ON m.id = ds.motorista_id
          WHERE m.usuario_id = :id AND ds.status NOT IN ('CONCLUIDO', 'CANCELADO')) AS deslocamentos_motorista_ativos,
        (SELECT COUNT(*)
           FROM ordens_svo o
           JOIN motoristas m ON m.id = o.motorista_id
          WHERE m.usuario_id = :id AND o.status = ANY(:reservas)) AS ordens_motorista_ativas,
        (SELECT COUNT(*)
           FROM solicitacoes_viagem
          WHERE solicitante_id = :id AND to_jsonb(solicitacoes_viagem)->>'excluida_em' IS NULL AND status IN ('PENDENTE_APROVACAO', 'APROVADA', 'AGENDADA')) AS solicitacoes_adm_abertas,
        (SELECT COUNT(*)
           FROM solicitacoes_svo
          WHERE registrante_id = :id AND to_jsonb(solicitacoes_svo)->>'excluida_em' IS NULL AND status IN ('EM_TRIAGEM', 'CONFIRMADA', 'EM_ANDAMENTO')) AS solicitacoes_svo_abertas,
        (SELECT COUNT(*)
           FROM excecoes_odometro
          WHERE solicitada_por = :id AND status = 'PENDENTE' AND encerrada_em IS NULL) AS excecoes_odometro_pendentes,
        (SELECT COUNT(*)
           FROM pedidos_dispensa_gps
          WHERE solicitada_por = :id AND status = 'PENDENTE') AS pedidos_dispensa_gps_pendentes,

        -- 2. Histórico, vínculos e auditoria preservados (direcionam para arquivamento definitivo)
        (SELECT COUNT(*) FROM auditorias WHERE usuario_id = :id) AS auditorias,
        (SELECT COUNT(*) FROM abastecimentos WHERE registrado_por_id = :id) AS abastecimentos_autoria,
        (SELECT COUNT(*) FROM motoristas WHERE usuario_id = :id) AS motoristas,
        (SELECT COUNT(*) FROM solicitacoes_viagem WHERE solicitante_id = :id) AS solicitacoes_adm,
        (
          (SELECT COUNT(*) FROM solicitacoes_svo WHERE registrante_id = :id OR confirmado_por = :id) +
          (SELECT COUNT(*) FROM solicitacoes_svo_dados_externos
            WHERE analise_iniciada_por = :id OR cancelamento_decidido_por = :id OR expurgado_por = :id)
        ) AS solicitacoes_svo,
        (
          (SELECT COUNT(*) FROM equipes_svo_integrantes WHERE usuario_id = :id) +
          (SELECT COUNT(*) FROM ordens_svo_integrantes
            WHERE usuario_id = :id OR designado_por = :id OR revogado_por = :id)
        ) AS vinculos_equipes_ordens,
        (
          (SELECT COUNT(*) FROM deslocamentos_svo WHERE iniciado_por = :id OR finalizado_por = :id) +
          (SELECT COUNT(*) FROM deslocamentos_svo_ordens WHERE vinculado_por = :id) +
          (SELECT COUNT(*) FROM evidencias_odometro
            WHERE motorista_usuario_id = :id OR excecao_aprovada_por = :id OR expurgado_por = :id OR registrado_por = :id) +
          (SELECT COUNT(*) FROM excecoes_odometro WHERE solicitada_por = :id OR decidida_por = :id)
        ) AS deslocamentos_evidencias,
        (
          (SELECT COUNT(*) FROM notificacoes WHERE usuario_id = :id) +
          (SELECT COUNT(*) FROM notificacao_outbox WHERE usuario_id = :id) +
          (SELECT COUNT(*) FROM preferencias_notificacao WHERE usuario_id = :id)
        ) AS notificacoes_hist,
        (
          (SELECT COUNT(*) FROM multas_vinculos_historico WHERE autor_id = :id) +
          (SELECT COUNT(*) FROM multas_conferencias WHERE autor_id = :id) +
          (SELECT COUNT(*) FROM conferencias_cnh WHERE autor_id = :id)
        ) AS multas_cnh,
        (
          (SELECT COUNT(*) FROM solicitacoes_viagem_roteiro_versoes WHERE autor_id = :id) +
          (SELECT COUNT(*) FROM solicitacoes_viagem_paradas WHERE decidido_por = :id) +
          (SELECT COUNT(*) FROM pedidos_confirmacao_parada_adm WHERE solicitado_por = :id OR apresentado_por = :id) +
          (SELECT COUNT(*) FROM deslocamentos_svo_roteiros WHERE atualizado_por = :id) +
          (SELECT COUNT(*) FROM deslocamentos_svo_roteiro_etapas WHERE realizada_por = :id) +
          (SELECT COUNT(*) FROM deslocamentos_svo_roteiro_versoes WHERE autor_id = :id) +
          (SELECT COUNT(*) FROM deslocamentos_svo_solicitacoes_correcao WHERE solicitante_id = :id OR decidido_por = :id) +
          (SELECT COUNT(*) FROM checkpoints_gps WHERE revisado_por = :id OR autor_id = :id) +
          (SELECT COUNT(*) FROM excecoes_gps_autorizacoes WHERE motorista_id = :id OR autorizado_por = :id OR revogada_por = :id) +
          (SELECT COUNT(*) FROM lotes_percurso_gps WHERE motorista_id = :id) +
          (SELECT COUNT(*) FROM recibos_marcos_gps WHERE autor_id = :id) +
          (SELECT COUNT(*) FROM pedidos_dispensa_gps WHERE solicitada_por = :id OR decidida_por = :id OR revogada_por = :id)
        ) AS roteiros_gps,
        (SELECT COUNT(*) FROM usuarios WHERE removido_por = :id) AS usuarios_arquivados_por_ele,
        (SELECT COUNT(*) FROM push_subscriptions WHERE usuario_id = :id) AS push_subscriptions`,
      { id, reservas: [...ORDENS_SVO_COM_RESERVA] },
    );

    const contagem = rows[0] ?? {};
    const num = (campo: string) => Number(contagem[campo] ?? 0);

    const unidadesGeridas = num('unidades_geridas');
    const equipesAtivas = num('equipes_ativas');
    const ordensIntegranteAtivas = num('ordens_integrante_ativas');
    const viagensMotoristaAtivas = num('viagens_motorista_ativas');
    const deslocamentosMotoristaAtivos = num('deslocamentos_motorista_ativos');
    const ordensMotoristaAtivas = num('ordens_motorista_ativas');
    const solicitacoesAdmAbertas = num('solicitacoes_adm_abertas');
    const solicitacoesSvoAbertas = num('solicitacoes_svo_abertas');
    const excecoesOdometroPendentes = num('excecoes_odometro_pendentes');
    const pedidosDispensaGpsPendentes = num('pedidos_dispensa_gps_pendentes');

    if (unidadesGeridas > 0) {
      bloqueios.push({
        codigo: 'GESTOR_UNIDADE_VINCULADO',
        mensagem: `Usuário associado como gestor em ${unidadesGeridas} unidade(s). Remova a associação na seção de gestores por unidade antes de prosseguir.`,
      });
    }
    if (equipesAtivas > 0) {
      bloqueios.push({
        codigo: 'INTEGRANTE_EQUIPE_SVO_ATIVO',
        mensagem: `Usuário possui vínculo ativo em ${equipesAtivas} equipe(s) SVO. Desvincule-o da equipe antes de remover.`,
      });
    }
    if (ordensIntegranteAtivas > 0) {
      bloqueios.push({
        codigo: 'DESIGNACAO_ORDEM_SVO_ATIVA',
        mensagem: `Usuário está designado em ${ordensIntegranteAtivas} ordem(ns) de coleta SVO ativa(s).`,
      });
    }
    if (viagensMotoristaAtivas > 0) {
      bloqueios.push({
        codigo: 'VIAGEM_FROTA_ATIVA',
        mensagem: `Motorista vinculado a ${viagensMotoristaAtivas} viagem(ns) administrativa(s) agendada(s) ou em andamento.`,
      });
    }
    if (deslocamentosMotoristaAtivos > 0 || ordensMotoristaAtivas > 0) {
      bloqueios.push({
        codigo: 'OPERACAO_SVO_MOTORISTA_ATIVA',
        mensagem: `Motorista possui ${deslocamentosMotoristaAtivos + ordensMotoristaAtivas} atendimento(s) ou deslocamento(s) SVO em aberto.`,
      });
    }
    if (solicitacoesAdmAbertas > 0) {
      bloqueios.push({
        codigo: 'SOLICITACAO_VIAGEM_ABERTA',
        mensagem: `Usuário possui ${solicitacoesAdmAbertas} solicitação(ões) de viagem administrativa pendente(s), aprovada(s) ou agendada(s).`,
      });
    }
    if (solicitacoesSvoAbertas > 0) {
      bloqueios.push({
        codigo: 'SOLICITACAO_SVO_ABERTA',
        mensagem: `Usuário possui ${solicitacoesSvoAbertas} solicitação(ões) SVO ainda em triagem, confirmada(s) ou em andamento.`,
      });
    }
    if (excecoesOdometroPendentes > 0) {
      bloqueios.push({
        codigo: 'EXCECAO_ODOMETRO_PENDENTE',
        mensagem: `Usuário possui ${excecoesOdometroPendentes} pedido(s) pendente(s) de autorização sem foto de odômetro.`,
      });
    }
    if (pedidosDispensaGpsPendentes > 0) {
      bloqueios.push({
        codigo: 'PEDIDO_DISPENSA_GPS_PENDENTE',
        mensagem: `Usuário possui ${pedidosDispensaGpsPendentes} pedido(s) pendente(s) de dispensa de GPS.`,
      });
    }

    const adicionarDependencia = (categoria: string, quantidade: number, descricao: string) => {
      if (quantidade > 0) dependenciasHistoricas.push({ categoria, quantidade, descricao });
    };

    const auditorias = num('auditorias');
    const abastecimentosAutoria = num('abastecimentos_autoria');
    const motoristas = num('motoristas');
    const solicitacoesAdm = num('solicitacoes_adm');
    const solicitacoesSvo = num('solicitacoes_svo');
    const vinculosEquipesOrdens = num('vinculos_equipes_ordens');
    const deslocamentosEvidencias = num('deslocamentos_evidencias');
    const notificacoesHist = num('notificacoes_hist');
    const multasCnh = num('multas_cnh');
    const roteirosGps = num('roteiros_gps');
    const usuariosArquivadosPorEle = num('usuarios_arquivados_por_ele');
    const pushSubscriptions = num('push_subscriptions');

    adicionarDependencia('AUDITORIA', auditorias, `${auditorias} registro(s) de auditoria`);
    adicionarDependencia('ABASTECIMENTOS_AUTORIA', abastecimentosAutoria, `${abastecimentosAutoria} abastecimento(s) com autoria preservada`);
    adicionarDependencia('MOTORISTA', motoristas, `${motoristas} cadastro(s) de motorista`);
    adicionarDependencia('SOLICITACOES_VIAGEM', solicitacoesAdm, `${solicitacoesAdm} solicitação(ões) administrativa(s)`);
    adicionarDependencia('SOLICITACOES_SVO', solicitacoesSvo, `${solicitacoesSvo} atuação(ões) em solicitações SVO`);
    adicionarDependencia('EQUIPES_E_DESIGNACOES_SVO', vinculosEquipesOrdens, `${vinculosEquipesOrdens} vínculo(s) ou designação(ões) SVO`);
    adicionarDependencia('DESLOCAMENTOS_E_EVIDENCIAS', deslocamentosEvidencias, `${deslocamentosEvidencias} deslocamento(s) ou evidência(s) de odômetro`);
    adicionarDependencia('NOTIFICACOES', notificacoesHist, `${notificacoesHist} registro(s) de notificações/preferências`);
    adicionarDependencia('MULTAS_E_CNH', multasCnh, `${multasCnh} histórico(s) de multas ou conferência de CNH`);
    adicionarDependencia('ROTEIROS_E_GPS', roteirosGps, `${roteirosGps} registro(s) de roteiros ou GPS operacional`);
    adicionarDependencia('GOVERNANCA_USUARIOS', usuariosArquivadosPorEle, `${usuariosArquivadosPorEle} remoção(ões) auditada(s) por este administrador`);

    if (!bloqueios.length && !dependenciasHistoricas.length) {
      const { rows: [referencia] } = await conn.raw<{ rows: { existe: boolean }[] }>(
        'SELECT usuario_tem_referencia_historica(?) AS existe', [id],
      );
      adicionarDependencia('VINCULO_REFERENCIAL', Number(referencia?.existe ?? false), 'Registro histórico vinculado à conta');
    }

    return {
      bloqueios,
      dependencias_historicas: dependenciasHistoricas,
      possui_assinaturas_push: pushSubscriptions,
    };
  },

  async removerPushSubscriptions(usuarioId: number, trx: Knex.Transaction): Promise<number> {
    return trx('push_subscriptions').where({ usuario_id: usuarioId }).del();
  },

  async excluirFisicamente(id: number, trx: Knex.Transaction): Promise<'REMOVIDO' | 'CONFLITO_FK'> {
    await trx.raw('SAVEPOINT sp_remocao_fisica_usuario');
    try {
      const removidos = await trx(TABELA).where({ id }).whereNull('removido_em').del();
      if (removidos !== 1) throw new Error('A exclusão física não removeu a conta bloqueada');
      await trx.raw('RELEASE SAVEPOINT sp_remocao_fisica_usuario');
      return 'REMOVIDO';
    } catch (erro) {
      await trx.raw('ROLLBACK TO SAVEPOINT sp_remocao_fisica_usuario');
      await trx.raw('RELEASE SAVEPOINT sp_remocao_fisica_usuario');
      const code = typeof erro === 'object' && erro !== null && 'code' in erro
        ? String((erro as { code?: unknown }).code)
        : '';
      if (code === '23503' || code === '23001') {
        return 'CONFLITO_FK';
      }
      throw erro;
    }
  },

  async arquivarDefinitivamente(
    params: { id: number; autorId: number; motivo: string; emailOriginal: string },
    trx: Knex.Transaction,
  ): Promise<{ id: number; removido_em: string }> {
    const emailHash = createHash('sha256')
      .update(params.emailOriginal.trim().toLowerCase(), 'utf8')
      .digest('hex');
    const [linha] = await trx(TABELA)
      .where({ id: params.id })
      .whereNull('removido_em')
      .update({
        ativo: false,
        versao_sessao: trx.raw('versao_sessao + 1'),
        email: `removido+${params.id}@arquivado.fsph.invalid`,
        email_removido_sha256: emailHash,
        removido_em: trx.raw('clock_timestamp()'),
        removido_por: params.autorId,
        motivo_remocao: params.motivo,
      })
      .returning(['id', 'removido_em']);

    return {
      id: Number((linha as { id: number }).id),
      removido_em: new Date((linha as { removido_em: Date | string }).removido_em).toISOString(),
    };
  },
};
