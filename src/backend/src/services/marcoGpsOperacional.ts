import { createHash } from 'node:crypto';
import type { Knex } from 'knex';
import { env } from '../config/env';
import { type Perfil } from '../constants/perfis';
import { carregarAutorizacaoTravada } from './autorizacaoService';
import { AppError } from '../errors/AppError';
import { checkpointGpsModel } from '../models/checkpointGpsModel';
import { authService } from './authService';
import {
  JANELA_CHECKPOINT_MS, LIMITE_PRECISAO_CHECKPOINT_METROS, prepararCheckpointGps, type EntradaMarcoGps, type Marco,
} from './checkpointGps';

export type AutorMarcoGps = { id: number; perfil?: Perfil; tokenOperacional?: string };
type Registro = { motorista_id: number; veiculo_id: number; gps_marco_disponivel_em?: Date | null };
type Recibo = { escopo: string; hash_conteudo: Buffer; sessao: string; motorista_id: number;
  checkpoint_id: number | null; confirmado_em: Date };
type AutorizacaoGps = {
  id: number; motorista_id: number; versao_roteiro: number | null; autorizado_por: number; evidencia: 'GPS' | 'FOTO' | 'AMBAS';
  motivo: string; autorizado_em: Date; expira_em: Date; consumida_em: Date | null; revogada_em: Date | null;
};

export function escopoCheckpoint(marco: Marco) {
  return {
    operacao: marco.operacao, etapa: marco.etapa,
    viagem_frota_id: marco.operacao === 'ADMINISTRATIVA' ? marco.viagemId : null,
    parada_id: 'paradaId' in marco ? marco.paradaId : null,
    deslocamento_svo_id: marco.operacao === 'SVO' ? marco.deslocamentoId : null,
    ordem_svo_id: 'ordemId' in marco ? marco.ordemId : null,
  };
}

export async function gestorCompetenteGps(trx: Knex.Transaction, autorId: number, marco: Marco) {
  const escopo = escopoCheckpoint(marco);
  const { rows: [resultado] } = await trx.raw<{ rows: { competente: boolean }[] }>(
    'SELECT autor_gps_competente(?, ?, ?) AS competente',
    [autorId, marco.operacao, escopo.viagem_frota_id],
  );
  return resultado?.competente === true;
}

export interface SessaoOperacionalValidada {
  id: string;
  versao: number;
  expiraEm: number;
}

export async function revalidarSessaoOperacionalGps(
  trx: Knex.Transaction,
  autor: AutorMarcoGps,
): Promise<SessaoOperacionalValidada | undefined> {
  await carregarAutorizacaoTravada(autor.id, trx);
  const conta = await trx('usuarios').where({ id: autor.id }).forShare().first('ativo', 'versao_sessao', 'removido_em');
  if (!conta?.ativo || conta.removido_em) throw new AppError('Perfil operacional inválido.', 403);
  if (!autor.tokenOperacional) return undefined;
  const sessao = await authService.sessaoDeCaptura(autor.tokenOperacional, trx, false);
  if (sessao.usuario.id !== autor.id || sessao.versao !== conta.versao_sessao) {
    throw new AppError('Sessão operacional inválida.', 401);
  }
  return { id: sessao.id, versao: sessao.versao, expiraEm: sessao.expiraEm };
}

export async function revalidarAutorGps(trx: Knex.Transaction, autor: AutorMarcoGps) {
  return (await revalidarSessaoOperacionalGps(trx, autor))?.id;
}

function apresentarRecibo(recibo: Pick<Recibo, 'checkpoint_id' | 'confirmado_em'>, entrada: EntradaMarcoGps) {
  return {
    checkpointId: recibo.checkpoint_id,
    confirmadoEm: recibo.confirmado_em,
    ...(recibo.checkpoint_id !== null && entrada.evidencia?.origem === 'GPS' && {
      baixaPrecisao: entrada.evidencia.gps.precisaoMetros > LIMITE_PRECISAO_CHECKPOINT_METROS,
    }),
  };
}

export async function prepararReenvioMarco(
  trx: Knex.Transaction, autor: AutorMarcoGps, registro: Registro, escopo: string,
  entrada: EntradaMarcoGps | undefined, km?: number, foto?: number, sessaoValidada?: SessaoOperacionalValidada,
) {
  if (!entrada) return;
  let sessao = await revalidarAutorGps(trx, autor);
  if (!sessao && sessaoValidada) {
    // Mesmo sem token do motorista (ex.: disparo por gestor), exige versão de sessão ativa e não expirada no servidor.
    const conta = await trx('usuarios').where({ id: autor.id }).forShare().first('ativo', 'versao_sessao', 'removido_em');
    const { rows: [{ agora }] } = await trx.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');
    const agoraMs = new Date(agora).getTime();
    if (
      !conta?.ativo ||
      conta.removido_em ||
      Number(conta.versao_sessao) !== sessaoValidada.versao ||
      !Number.isFinite(sessaoValidada.expiraEm) ||
      sessaoValidada.expiraEm <= agoraMs
    ) {
      throw new AppError('Sessão operacional inválida ou expirada.', 401);
    }
    sessao = sessaoValidada.id;
  }
  const vinculoMotorista = await trx('motoristas')
    .where({ id: registro.motorista_id, usuario_id: autor.id }).forShare().first('id');
  if (!vinculoMotorista && escopo.startsWith('ADMINISTRATIVA:')) {
    const viagemId = Number(escopo.split(':')[2]);
    if (!await gestorCompetenteGps(trx, autor.id, { operacao: 'ADMINISTRATIVA', viagemId, etapa: 'SAIDA' })) {
      throw new AppError('Gestor sem acesso ao marco.', 403);
    }
  }
  if (!sessao) throw new AppError('Sessão necessária para registrar o marco.', 401);
  await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 288))', [autor.id + ':' + entrada.chave]);
  const conteudo = [escopo, entrada.versao, entrada.deslocamentoId ?? null, entrada.evidencia ?? null, km ?? null, foto ?? null];
  if (entrada.ocorridoEm !== undefined) conteudo.push(entrada.ocorridoEm);
  const hash = createHash('sha256').update(JSON.stringify(conteudo)).digest();
  const chave = { autor_id: autor.id, chave: entrada.chave };
  const anterior = await trx<Recibo & { vencido: boolean }>('recibos_marcos_gps').where(chave)
    .first('*', trx.raw("clock_timestamp() > confirmado_em + interval '24 hours' AS vencido"));
  if (anterior && !vinculoMotorista && !await gestorCompetenteGps(
    trx, autor.id,
    escopo.startsWith('SVO:')
      ? { operacao: 'SVO', deslocamentoId: entrada.deslocamentoId ?? 0, etapa: 'SAIDA' }
      : { operacao: 'ADMINISTRATIVA', viagemId: Number(escopo.split(':')[2]), etapa: 'SAIDA' },
  )) {
    throw new AppError('A atribuição do motorista mudou.', 403, 'GPS_ATOR_INDEVIDO');
  }
  if (anterior && (anterior.escopo !== escopo || anterior.sessao !== sessao ||
      anterior.motorista_id !== registro.motorista_id || !anterior.hash_conteudo.equals(hash) ||
      anterior.vencido)) {
    throw new AppError('Chave de operação incompatível ou fora da janela de reenvio.', 409, 'GPS_REENVIO_CONFLITO');
  }
  return {
    existente: anterior ? apresentarRecibo(anterior, entrada) : undefined,
    async confirmar(checkpointId: number | null) {
      const [recibo] = await trx<Recibo>('recibos_marcos_gps').insert({
        ...chave, sessao, motorista_id: registro.motorista_id, escopo,
        hash_conteudo: hash, checkpoint_id: checkpointId,
      }).returning(['checkpoint_id', 'confirmado_em']);
      return apresentarRecibo(recibo!, entrada);
    },
  };
}

export async function versaoAtualMarco(trx: Knex.Transaction, marco: Marco): Promise<number | null> {
  if (marco.operacao === 'ADMINISTRATIVA') {
    const rota = await trx('solicitacoes_viagem as s').join('viagens_frota as v', 'v.solicitacao_id', 's.id')
      .where('v.id', marco.viagemId).forShare('s').first('s.versao_roteiro');
    return rota?.versao_roteiro ?? null;
  }
  const rota = await trx('deslocamentos_svo_roteiros').where({ deslocamento_id: marco.deslocamentoId })
    .forShare().first('versao');
  return rota?.versao ?? null;
}

async function materializarDispensaDeSaida(
  trx: Knex.Transaction, marco: Marco, pedidoId: number, ordemId: number | undefined, autor: AutorMarcoGps,
) {
  if (marco.operacao !== 'SVO' || marco.etapa !== 'SAIDA' || ordemId === undefined) {
    throw new AppError('Pedido incompatível com a saída física.', 422, 'GPS_DISPENSA_INVALIDA');
  }
  const pedido = await trx('pedidos_dispensa_gps as p')
    .join('ordens_svo as o', 'o.id', 'p.ordem_svo_id')
    .where({ 'p.id': pedidoId, 'p.ordem_svo_id': ordemId, 'p.solicitada_por': autor.id, 'p.status': 'APROVADA' })
    .whereNull('p.deslocamento_svo_id').whereNull('p.viagem_frota_id').whereNull('p.autorizacao_id').whereNull('p.revogada_em')
    .whereRaw('p.motorista_id = o.motorista_id AND p.veiculo_id = o.veiculo_id AND p.inicio_previsto IS NOT DISTINCT FROM o.inicio_previsto')
    .where('p.expira_em', '>', trx.raw('clock_timestamp()')).forUpdate('p')
    .first('p.decidida_por', 'p.decidida_em', 'p.expira_em', 'p.justificativa', 'p.excecao_foto_id');
  if (!pedido || !await gestorCompetenteGps(trx, pedido.decidida_por, marco)) {
    throw new AppError('Pedido de saída inválido ou vencido.', 422, 'GPS_DISPENSA_INVALIDA');
  }
  const [autorizacao] = await trx('excecoes_gps_autorizacoes').insert({
    ...escopoCheckpoint(marco), motorista_id: autor.id, autorizado_por: pedido.decidida_por,
    expira_em: pedido.expira_em, motivo: pedido.justificativa, evidencia: pedido.excecao_foto_id ? 'AMBAS' : 'GPS',
  }).returning<{ id: number }[]>('id');
  await trx('pedidos_dispensa_gps').where({ id: pedidoId }).update({ autorizacao_id: autorizacao!.id });
  return { id: autorizacao!.id, decididaEm: pedido.decidida_em as Date };
}

export async function gravarMarcoGps(
  trx: Knex.Transaction, marco: Marco, autor: AutorMarcoGps, registro: Registro,
  entrada: EntradaMarcoGps | undefined, obrigatorio: boolean, desde?: Date | null, fotoConfirmadaId?: number, ordemSaidaId?: number,
) {
  if (!obrigatorio && !entrada) return null;

  await revalidarAutorGps(trx, autor);
  const motorista = await trx('motoristas').where({ id: registro.motorista_id }).forShare().first('usuario_id');
  const atorMotorista = motorista?.usuario_id === autor.id;
  if (!atorMotorista && !await gestorCompetenteGps(trx, autor.id, marco)) {
    throw new AppError('Ator sem vínculo com o marco operacional.', 403, 'GPS_ATOR_INDEVIDO');
  }
  const escopo = escopoCheckpoint(marco);
  const versao = await versaoAtualMarco(trx, marco);
  if ((entrada && (entrada.versao !== versao ||
      (marco.operacao === 'ADMINISTRATIVA' && entrada.deslocamentoId !== undefined) ||
      (marco.operacao === 'SVO' && entrada.deslocamentoId !== undefined && entrada.deslocamentoId !== marco.deslocamentoId))) ||
      ('versao' in marco && marco.versao !== versao)) {
    throw new AppError('Versão ou deslocamento incompatível com o marco.', 409, 'GPS_MARCO_CONFLITO');
  }
  let evidencia = entrada?.evidencia;
  let aprovadaEm: Date | undefined;
  if (evidencia?.origem === 'DISPENSA' && evidencia.pedidoId !== undefined) {
    if (versao !== null || !atorMotorista) throw new AppError('Pedido incompatível com o marco.', 422, 'GPS_DISPENSA_INVALIDA');
    const materializada = await materializarDispensaDeSaida(trx, marco, evidencia.pedidoId, ordemSaidaId, autor);
    const autorizacaoId = materializada.id;
    aprovadaEm = materializada.decididaEm;
    evidencia = { origem: 'DISPENSA', autorizacaoId };
  }
  const { rows: [{ agora }] } = await trx.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');
  let capturasDesde = desde ?? undefined;
  if ((evidencia?.origem === 'GPS' || entrada?.ocorridoEm) && marco.etapa !== 'SAIDA') {
    const { instante } = await trx('checkpoints_gps')
      .where(marco.operacao === 'ADMINISTRATIVA' ? { viagem_frota_id: marco.viagemId } : { deslocamento_svo_id: marco.deslocamentoId })
      .first(trx.raw('MAX(COALESCE(ocorrido_em, capturado_em, recebido_em)) AS instante'));
    capturasDesde = instante ?? capturasDesde;
  }

  const atribuidoDesde = registro.gps_marco_disponivel_em;
  if (atribuidoDesde && (!capturasDesde || atribuidoDesde > capturasDesde)) capturasDesde = atribuidoDesde;

  const ocorridoEm = entrada?.ocorridoEm === undefined ? null : new Date(entrada.ocorridoEm);
  if (ocorridoEm && (
    !evidencia || !Number.isFinite(ocorridoEm.getTime()) || ocorridoEm > agora ||
    ocorridoEm.getTime() < Math.max(agora.getTime() - JANELA_CHECKPOINT_MS, capturasDesde?.getTime() ?? -Infinity) ||
    (evidencia.origem === 'GPS' && Date.parse(evidencia.gps.capturadoEm) > ocorridoEm.getTime())
  )) {
    throw new AppError('Horário de ocorrência incompatível com o marco.', 422, 'GPS_HORARIO_INVALIDO');
  }

  if (evidencia?.origem === 'GPS') {
    await trx.raw('SELECT pg_advisory_xact_lock(?, 288)', [autor.id]);
    const reutilizada = await trx('checkpoints_gps').where({ autor_id: autor.id, capturado_em: evidencia.gps.capturadoEm })
      .first('id');
    if (reutilizada) throw new AppError('Captura já vinculada a um marco operacional.', 409, 'GPS_CAPTURA_REUTILIZADA');
  }

  let autorizacao;
  if (evidencia?.origem === 'DISPENSA') {
    // A trigger usa a conta autenticada para consumir. O domínio usa o ID cadastral.
    const linha = await trx<AutorizacaoGps & ReturnType<typeof escopoCheckpoint>>('excecoes_gps_autorizacoes').where({
      ...escopo, id: evidencia.autorizacaoId, motorista_id: motorista?.usuario_id ?? 0,
      versao_roteiro: marco.operacao === 'ADMINISTRATIVA' ? versao : null,
    }).first();
    if (linha && !linha.consumida_em && !linha.revogada_em && linha.autorizado_em <= agora && linha.expira_em > agora &&
        await gestorCompetenteGps(trx, linha.autorizado_por, marco)) {
      const pedido = await trx('pedidos_dispensa_gps').where({ autorizacao_id: linha.id })
        .first('versao', 'excecao_foto_id', 'veiculo_id', 'revogada_em');
      if (pedido && (pedido.versao !== versao || pedido.veiculo_id !== registro.veiculo_id || pedido.revogada_em)) {
        throw new AppError('A dispensa perdeu o vínculo com o marco ou foi revogada.', 422, 'GPS_DISPENSA_INVALIDA');
      }
      if (linha.evidencia === 'AMBAS') {
        const foto = pedido?.excecao_foto_id && fotoConfirmadaId && await trx('excecoes_odometro')
          .where({ id: pedido.excecao_foto_id, evidencia_id: fotoConfirmadaId, status: 'APROVADA' }).first('decidida_por');
        if (!foto || !await gestorCompetenteGps(trx, foto.decidida_por, marco)) {
          throw new AppError('A dispensa combinada requer a autorização de foto vinculada.', 422, 'GPS_DISPENSA_INVALIDA');
        }
      }
      if (ocorridoEm && ocorridoEm < (aprovadaEm ?? linha.autorizado_em)) {
        throw new AppError('A ocorrência antecede a autorização da dispensa.', 422, 'GPS_HORARIO_INVALIDO');
      }
      autorizacao = { ...linha, marco, motoristaId: registro.motorista_id };
    }
  }
  const emergenciaHabilitada = evidencia?.origem === 'EMERGENCIA' && env.recursosOperacionais.flags.emergenciaGps &&
    Boolean(await trx('politica_emergencia_gps').where({ autorizada: true }).first('id'));
  const checkpoint = prepararCheckpointGps(evidencia, {
    marco, ator: atorMotorista ? { tipo: 'MOTORISTA', id: autor.id, motoristaId: registro.motorista_id } :
      { tipo: 'ADMINISTRATIVO', id: autor.id },
    motoristaAtribuidoId: registro.motorista_id, recebidoEm: agora, capturasDesde,
    gpsObrigatorio: obrigatorio || !atorMotorista, emergenciaHabilitada, autorizacao,
  });
  if (!checkpoint) return null;
  return checkpointGpsModel.inserir({
    ...escopo, versao_roteiro: marco.operacao === 'ADMINISTRATIVA' ? versao : null,
    versao_roteiro_svo: marco.operacao === 'SVO' ? versao : null,
    origem: checkpoint.origem, autor_id: checkpoint.autorId,
    latitude: checkpoint.origem === 'GPS' ? checkpoint.gps.latitude : null,
    longitude: checkpoint.origem === 'GPS' ? checkpoint.gps.longitude : null,
    precisao_metros: checkpoint.origem === 'GPS' ? checkpoint.gps.precisaoMetros : null,
    ocorrido_em: ocorridoEm,
    capturado_em: checkpoint.origem === 'GPS' ? checkpoint.gps.capturadoEm : null,
    motivo: 'motivo' in checkpoint ? checkpoint.motivo : null,
    autorizacao_excecao_id: checkpoint.origem === 'DISPENSA' ? checkpoint.autorizacaoId : null,
    revisao_pendente: checkpoint.origem === 'EMERGENCIA',
  }, trx);
}
