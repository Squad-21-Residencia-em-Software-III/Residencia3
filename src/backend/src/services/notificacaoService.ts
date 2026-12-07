import { configNotificacoes } from '../config/notificacoes';
import type { Knex } from 'knex';
import { db } from '../config/database';
import {
  OPERACAO_DA_REFERENCIA,
  type ReferenciaNotificacao,
  type VinculoComRegistro,
} from '../constants/referenciasNotificacao';
import { AppError } from '../errors/AppError';
import { notificacaoModel, type EscopoNotificacoes, type Notificacao } from '../models/notificacaoModel';
import type { ListarNotificacoes } from '../validators/notificacaoSchemas';
import { carregarAutorizacao, permiteCapacidade, vinculacaoUnidadeSvo, type AutorizacaoAtual } from './autorizacaoService';

interface Contador {
  nao_lidas: number;
  /** Muda quando chega ou se lê um aviso, mesmo que o total continue igual. */
  versao: string;
}

export type ItemNotificacao = Notificacao & { acesso_revogado: boolean };

export async function escopoDasNotificacoes({ id }: { id: number }, conexao: Knex = db): Promise<EscopoNotificacoes> {
  const ator = await carregarAutorizacao(id, conexao);
  if (!permiteCapacidade(ator, 'notificacoes.consultar', { operacao: 'GLOBAL', titularId: id })) {
    return { usuarioId: id, operacoes: [], acesso: {} };
  }
  return escopoDosAvisos(ator, conexao);
}

export async function escopoDosAvisos(ator: AutorizacaoAtual, conexao: Knex): Promise<EscopoNotificacoes> {
  const acesso: Partial<Record<ReferenciaNotificacao, VinculoComRegistro[]>> = {};
  const adicionar = (tipo: ReferenciaNotificacao, vinculo: VinculoComRegistro) => {
    (acesso[tipo] ??= []).push(vinculo);
  };
  const possui = (codigo: string, operacao: 'ADM' | 'SVO', alcance: 'PROPRIO' | 'VINCULADO' | 'UNIDADES') =>
    ator.concessoes.some((c) => c.codigo === codigo && c.operacao === operacao && c.alcance === alcance);
  if (permiteCapacidade(ator, 'solicitacoes_adm.consultar', { operacao: 'ADM' })) {
    adicionar('SOLICITACAO_VIAGEM', 'gestao');
  }
  if (permiteCapacidade(ator, 'viagens.consultar', { operacao: 'ADM' })) {
    adicionar('VIAGEM_FROTA', 'gestao');
  }
  // O aviso de viagem própria pode provir da solicitação que o ator está autorizado a acompanhar.
  const acompanhaPedidosProprios = possui('solicitacoes_adm.criar', 'ADM', 'PROPRIO') &&
    possui('solicitacoes_adm.consultar_proprias', 'ADM', 'PROPRIO');
  if (acompanhaPedidosProprios && !acesso.SOLICITACAO_VIAGEM) adicionar('SOLICITACAO_VIAGEM', 'solicitante');
  if ((acompanhaPedidosProprios || possui('viagens.consultar_proprias', 'ADM', 'PROPRIO')) && !acesso.VIAGEM_FROTA) {
    adicionar('VIAGEM_FROTA', 'solicitante');
  }
  if (possui('viagens.consultar', 'ADM', 'VINCULADO') && !acesso.VIAGEM_FROTA?.includes('gestao')) {
    adicionar('VIAGEM_FROTA', 'condutor');
  }
  const unidadeAssociada = (possui('solicitacoes_svo.consultar', 'SVO', 'UNIDADES') ||
    possui('viagens.consultar', 'SVO', 'UNIDADES')) && await vinculacaoUnidadeSvo(ator, conexao);
  if (permiteCapacidade(ator, 'solicitacoes_svo.consultar', { operacao: 'SVO', unidadeAssociada })) {
    adicionar('SOLICITACAO_SVO', 'gestao');
  }
  if (permiteCapacidade(ator, 'viagens.consultar', { operacao: 'SVO', unidadeAssociada })) {
    adicionar('ORDEM_SVO', 'gestao');
  } else {
    if (possui('viagens.consultar', 'SVO', 'VINCULADO')) adicionar('ORDEM_SVO', 'condutor');
    if (possui('coletas_svo.consultar_designadas', 'SVO', 'VINCULADO')) adicionar('ORDEM_SVO', 'designado');
  }
  const operacoes = [...new Set((Object.keys(acesso) as ReferenciaNotificacao[]).map((tipo) => OPERACAO_DA_REFERENCIA[tipo]))];
  return { usuarioId: ator.id, operacoes, acesso };
}

async function contadorDe(escopo: EscopoNotificacoes, conexao: Knex): Promise<Contador> {
  const { total, soma } = await notificacaoModel.contarNaoLidas(escopo, conexao);
  return { nao_lidas: total, versao: `${total}-${soma}` };
}

/**
 * Quem perdeu o acesso ao registro sabe que houve um aviso (tipo, data e leitura), mas não o conteúdo. O título
 * também sai, porque pode citar o registro.
 */
function semConteudo(item: Notificacao): ItemNotificacao {
  return {
    ...item,
    titulo: 'Registro indisponível',
    mensagem: 'Você não tem mais acesso a este registro.',
    severidade: 'info',
    referencia_tipo: null,
    referencia_id: null,
    url_destino: '/',
    acesso_revogado: true,
  };
}

export const notificacaoService = {
  async obterAutorizada(escopo: EscopoNotificacoes, id: number, conexao: Knex): Promise<ItemNotificacao> {
    if (!configNotificacoes.ativas) throw new AppError('Notificação não encontrada', 404);
    const item = await notificacaoModel.obterAutorizada(escopo, id, conexao);
    if (!item) throw new AppError('Notificação não encontrada', 404);
    return { ...item, acesso_revogado: false };
  },

  async badge(escopo: EscopoNotificacoes, categorias: string[], conexao: Knex): Promise<{ elegiveis: number }> {
    if (!categorias.length) return { elegiveis: 0 };
    return { elegiveis: await notificacaoModel.contarElegiveisParaBadge(escopo, categorias, conexao) };
  },

  async listar(
    escopo: EscopoNotificacoes,
    { limit, cursor, apenas_nao_lidas }: ListarNotificacoes,
    conexao: Knex,
  ): Promise<{ itens: ItemNotificacao[]; proximo_cursor: string | null } & Contador> {
    const { itens, proximo } = await notificacaoModel.listar(escopo, { limite: limit, cursor, apenasNaoLidas: apenas_nao_lidas }, conexao);
    const contador = await contadorDe(escopo, conexao);
    return {
      itens: itens.map(({ tem_acesso, ...item }) => (tem_acesso ? { ...item, acesso_revogado: false } : semConteudo(item))),
      proximo_cursor: proximo ? `${proximo.em}|${proximo.id}` : null,
      ...contador,
    };
  },

  async contador(escopo: EscopoNotificacoes, conexao: Knex): Promise<Contador> {
    return contadorDe(escopo, conexao);
  },

  async marcarLida(escopo: EscopoNotificacoes, id: number, conexao: Knex): Promise<{ id: number; lida_em: Date } & Contador> {
    const marcada = await notificacaoModel.marcarLida(escopo, id, conexao);
    // A mesma resposta para inexistente e de outra pessoa
    if (!marcada) throw new AppError('Notificação não encontrada', 404);
    return { ...marcada, ...(await contadorDe(escopo, conexao)) };
  },

  async marcarTodasLidas(escopo: EscopoNotificacoes, ids: number[] | undefined, conexao: Knex): Promise<{ atualizadas: number } & Contador> {
    const atualizadas = await notificacaoModel.marcarNaoLidas(escopo, { ids }, conexao);
    return { atualizadas, ...(await contadorDe(escopo, conexao)) };
  },

  async marcarReferenciaLida(
    escopo: EscopoNotificacoes,
    tipo: ReferenciaNotificacao,
    id: number,
    conexao: Knex,
  ): Promise<{ atualizadas: number } & Contador> {
    const atualizadas = await notificacaoModel.marcarNaoLidas(escopo, { referencia: { tipo, id } }, conexao);
    return { atualizadas, ...(await contadorDe(escopo, conexao)) };
  },
};
