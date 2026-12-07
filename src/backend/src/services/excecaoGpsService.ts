import type { Knex } from 'knex';
import { z } from 'zod';
import { db } from '../config/database';
import { carregarAutorizacaoTravada, concessaoDaOperacao, operacaoDaFrota } from './autorizacaoService';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { travarAgendaSvo } from './agendaSvoService';
import type { Marco } from './checkpointGps';
import { ordemReferenciaFinalizacaoSvo } from './evidenciaOdometroTransicao';
import {
  escopoCheckpoint, gestorCompetenteGps, revalidarAutorGps, versaoAtualMarco, type AutorMarcoGps,
} from './marcoGpsOperacional';

const id = z.number().int().min(1).max(2_147_483_647);
const versao = id.nullable();
const motivo = z.string().trim().min(1).max(500);
const alvoSchema = z.union([
  z.strictObject({ operacao: z.literal('ADMINISTRATIVA'), viagemId: id, etapa: z.enum(['SAIDA', 'FINAL']), versao }),
  z.strictObject({ operacao: z.literal('ADMINISTRATIVA'), viagemId: id, etapa: z.literal('PARADA'), paradaId: id, versao: id }),
  z.strictObject({ operacao: z.literal('SVO'), deslocamentoId: id, etapa: z.enum(['SAIDA', 'FINAL']), versao }),
  z.strictObject({ operacao: z.literal('SVO'), ordemSaidaId: id, etapa: z.literal('SAIDA'), versao: z.null() }),
  z.strictObject({ operacao: z.literal('SVO'), deslocamentoId: id, etapa: z.enum(['CHEGADA', 'ENTREGA']), ordemId: id, versao }),
]);
export const pedidoDispensaGpsSchema = z.strictObject({
  marco: alvoSchema, motivo, excecaoFotoId: id.optional(),
});
export const decisaoGpsSchema = z.strictObject({
  decisao: z.enum(['APROVADA', 'RECUSADA']), justificativa: motivo,
});
export const aprovarDispensaGpsSchema = decisaoGpsSchema.extend({ expiraEm: z.iso.datetime({ offset: true }).optional() });
type Alvo = z.infer<typeof alvoSchema>;
type Pedido = Omit<ReturnType<typeof escopoCheckpoint>, 'operacao'> & {
  id: number; versao: number | null; motorista_id: number; veiculo_id: number; inicio_previsto: Date | null; solicitada_por: number; motivo: string;
  excecao_foto_id: number | null; autorizacao_id: number | null; revogada_em: Date | null; status: 'PENDENTE' | 'APROVADA' | 'RECUSADA';
};

function marcoDePermissao(alvo: Alvo): Marco {
  return 'ordemSaidaId' in alvo ? { operacao: 'SVO', deslocamentoId: 0, etapa: 'SAIDA' } : alvo;
}

function escopoPedido(alvo: Alvo) {
  const { operacao: _operacao, ...escopo } = escopoCheckpoint(marcoDePermissao(alvo));
  return 'ordemSaidaId' in alvo ? { ...escopo, deslocamento_svo_id: null, ordem_svo_id: alvo.ordemSaidaId } : escopo;
}

function alvoDoPedido(pedido: Pedido): Alvo {
  if (pedido.viagem_frota_id === null && pedido.deslocamento_svo_id === null) {
    return alvoSchema.parse({ operacao: 'SVO', ordemSaidaId: pedido.ordem_svo_id, etapa: 'SAIDA', versao: null });
  }
  return alvoSchema.parse(pedido.viagem_frota_id === null ? {
    operacao: 'SVO', deslocamentoId: pedido.deslocamento_svo_id, etapa: pedido.etapa, versao: pedido.versao,
    ...(pedido.ordem_svo_id !== null && { ordemId: pedido.ordem_svo_id }),
  } : {
    operacao: 'ADMINISTRATIVA', viagemId: pedido.viagem_frota_id, etapa: pedido.etapa, versao: pedido.versao,
    ...(pedido.parada_id !== null && { paradaId: pedido.parada_id }),
  });
}

async function auditar(trx: Knex.Transaction, autor: AutorMarcoGps, acao: string) {
  await auditoriaModel.registrar({ usuario_id: autor.id, modulo: MODULOS_AUDITORIA.VIAGENS, acao }, trx);
}

export async function validarParadaDoMarco(trx: Knex.Transaction, marco: Extract<Marco, { etapa: 'PARADA' }>) {
  const existe = await trx('solicitacoes_viagem_roteiro_versoes as r')
    .join('viagens_frota as v', 'r.solicitacao_id', 'v.solicitacao_id')
    .where({ 'v.id': marco.viagemId, 'r.versao': marco.versao })
    .whereRaw('r.snapshot_paradas @> jsonb_build_array(jsonb_build_object(\'id\', ?::int))', [marco.paradaId])
    .first('r.versao');
  if (!existe) throw new AppError('Parada ausente do roteiro do marco.', 409, 'GPS_MARCO_CONFLITO');
}

async function carregarAlvo(trx: Knex.Transaction, alvo: Alvo, exigirAberto: boolean) {
  const adm = alvo.operacao === 'ADMINISTRATIVA';
  if (!adm) {
    await travarAgendaSvo(trx);
  } else {
    // Ordem canônica alinhada às SCRUM-280/281/285: solicitacoes_viagem (SHARE) -> viagens_frota (UPDATE).
    const ref = await trx('viagens_frota')
      .where({ id: alvo.viagemId })
      .first<{ solicitacao_id: number | null }>('solicitacao_id');
    if (ref?.solicitacao_id != null) {
      await trx('solicitacoes_viagem').where({ id: ref.solicitacao_id }).forShare().first('id');
    }
  }
  const semRoteiro = 'ordemSaidaId' in alvo;
  const registro = await trx(adm ? 'viagens_frota' : semRoteiro ? 'ordens_svo' : 'deslocamentos_svo')
    .where({ id: adm ? alvo.viagemId : semRoteiro ? alvo.ordemSaidaId : alvo.deslocamentoId }).forUpdate().first();
  if (!registro) throw new AppError('Operação do marco não encontrada.', 404);
  if (alvo.etapa === 'PARADA') await validarParadaDoMarco(trx, alvo);
  if (exigirAberto && semRoteiro && (await trx('deslocamentos_svo_ordens').where({ ordem_svo_id: alvo.ordemSaidaId }).first('id') ||
      await trx('deslocamentos_svo').where({ veiculo_id: registro.veiculo_id, status: 'EM_CURSO' }).first('id'))) {
    throw new AppError('A ordem já possui um deslocamento publicado ou ativo.', 409);
  }
  const ordem = 'ordemId' in alvo
    ? await trx('deslocamentos_svo_ordens as d').join('ordens_svo as o', 'd.ordem_svo_id', 'o.id')
      .where({ 'd.deslocamento_svo_id': alvo.deslocamentoId, 'o.id': alvo.ordemId }).forUpdate('o').first('o.status', 'o.motorista_id')
    : undefined;
  if ('ordemId' in alvo && (!ordem || ordem.motorista_id !== registro.motorista_id)) {
    throw new AppError('Ordem incompatível com o deslocamento.', 409);
  }
  if (exigirAberto) {
    let aberto = alvo.etapa === 'SAIDA' ? registro.status === (adm ? 'AGENDADA' : semRoteiro ? 'ALOCADA' : 'PLANEJADO')
      : registro.status === (adm ? 'EM_ANDAMENTO' : 'EM_CURSO');
    if (alvo.etapa === 'CHEGADA') aberto &&= ordem?.status === 'EM_DESLOCAMENTO';
    if (alvo.etapa === 'ENTREGA') aberto &&= ordem?.status === 'NO_LOCAL';
    if (!adm && alvo.etapa === 'FINAL') {
      const ref = await ordemReferenciaFinalizacaoSvo(trx, alvo.deslocamentoId);
      aberto &&= !ref.pendente && ref.referenciaId !== undefined;
    }
    if (!aberto || (!semRoteiro && (await versaoAtualMarco(trx, alvo) !== alvo.versao ||
        await trx('checkpoints_gps').where(escopoCheckpoint(alvo)).first('id')))) {
      throw new AppError('Marco encerrado, indisponível ou com versão desatualizada.', 409, 'GPS_MARCO_CONFLITO');
    }
  }
  const motorista = await trx('motoristas').where({ id: registro.motorista_id }).forShare().first('usuario_id');
  if (!motorista?.usuario_id) throw new AppError('Motorista sem conta vinculada.', 409);
  return { motoristaId: Number(registro.motorista_id), contaId: Number(motorista.usuario_id), veiculoId: Number(registro.veiculo_id), inicioPrevisto: semRoteiro ? registro.inicio_previsto as Date | null : null };
}

async function validarDispensaFoto(trx: Knex.Transaction, alvo: Alvo, fotoId: number,
  registro: Awaited<ReturnType<typeof carregarAlvo>>, aprovada: boolean) {
  if (alvo.etapa !== 'SAIDA' && alvo.etapa !== 'FINAL') throw new AppError('Este marco não possui fase de odômetro.', 422);
  const foto = await trx('excecoes_odometro').where({ id: fotoId, motorista_id: registro.motoristaId,
    solicitada_por: registro.contaId, veiculo_id: registro.veiculoId, tipo_operacao: alvo.operacao,
    fase: alvo.etapa === 'SAIDA' ? 'SAIDA' : 'CHEGADA' }).whereNull('encerrada_em').first();
  if (!foto || (aprovada ? foto.status !== 'APROVADA' : !['PENDENTE', 'APROVADA'].includes(foto.status))) {
    throw new AppError('Dispensa de foto incompatível com o pedido.', 422);
  }
  const vinculada = alvo.operacao === 'ADMINISTRATIVA' ? foto.viagem_frota_id === alvo.viagemId :
    'ordemSaidaId' in alvo ? foto.ordem_svo_id === alvo.ordemSaidaId : alvo.etapa === 'FINAL'
      ? (await ordemReferenciaFinalizacaoSvo(trx, alvo.deslocamentoId)).referenciaId === foto.ordem_svo_id
      : Boolean(await trx('deslocamentos_svo_ordens').where({
        deslocamento_svo_id: alvo.deslocamentoId, ordem_svo_id: foto.ordem_svo_id,
      }).first('ordem_svo_id'));
  if (!vinculada || (aprovada && !await gestorCompetenteGps(trx, foto.decidida_por, marcoDePermissao(alvo)))) {
    throw new AppError('Dispensa de foto incompatível com o marco.', 422);
  }
}

export const excecaoGpsService = {
  async solicitar(dados: z.infer<typeof pedidoDispensaGpsSchema>, autor: AutorMarcoGps) {
    return db.transaction(async trx => {
      const { marco, excecaoFotoId } = dados;
      const registro = await carregarAlvo(trx, marco, true);
      await revalidarAutorGps(trx, autor);
      const ator = await carregarAutorizacaoTravada(autor.id, trx);
      const operacao = operacaoDaFrota(marco.operacao);
      const motoristaValido = registro.contaId === autor.id && Boolean(
        await trx('motoristas')
          .where({ id: registro.motoristaId, usuario_id: autor.id, tipo_motorista: marco.operacao === 'SVO' ? 'SVO' : 'FROTA' })
          .forShare().first('id'),
      );
      if (!operacao || !concessaoDaOperacao(ator, 'gps.solicitar_dispensa', operacao) || !motoristaValido) {
        throw new AppError('Apenas o motorista designado pode solicitar uma dispensa.', 403);
      }
      if (excecaoFotoId) await validarDispensaFoto(trx, marco, excecaoFotoId, registro, false);
      const escopo = escopoPedido(marco);
      const anterior = await trx<Pedido>('pedidos_dispensa_gps').where({
        ...escopo, motorista_id: registro.motoristaId, veiculo_id: registro.veiculoId, inicio_previsto: registro.inicioPrevisto, versao: marco.versao, solicitada_por: autor.id,
      }).whereNull('revogada_em').where(ativos => ativos.where({ status: 'PENDENTE' }).orWhere(aprovado => aprovado
        .where({ status: 'APROVADA' }).where('expira_em', '>', trx.raw('clock_timestamp()'))
        .whereRaw('autor_gps_competente(decidida_por, ?, viagem_frota_id)', [marco.operacao])
        .andWhere(autorizacao => autorizacao.whereNull('autorizacao_id').orWhereExists(
          trx('excecoes_gps_autorizacoes as e').select('e.id')
            .whereRaw('e.id = pedidos_dispensa_gps.autorizacao_id').whereNull('e.consumida_em').whereNull('e.revogada_em')
            .where('e.expira_em', '>', trx.raw('clock_timestamp()')),
        )))).orderBy('id', 'desc').first();
      if (anterior) {
        if (anterior.motivo !== dados.motivo || anterior.excecao_foto_id !== (excecaoFotoId ?? null)) {
          throw new AppError('Já existe um pedido ativo para este marco.', 409);
        }
        return anterior;
      }
      const [pedido] = await trx<Pedido>('pedidos_dispensa_gps').insert({
        ...escopo, motorista_id: registro.motoristaId, veiculo_id: registro.veiculoId, inicio_previsto: registro.inicioPrevisto, solicitada_por: autor.id, versao: marco.versao,
        excecao_foto_id: excecaoFotoId ?? null, motivo: dados.motivo,
      }).returning('*');
      await auditar(trx, autor, 'SOLICITOU_DISPENSA_GPS pedido=' + pedido!.id);
      return pedido;
    });
  },

  async consultar(marco: Alvo, autor: AutorMarcoGps) {
    return db.transaction(async trx => {
      const registro = await carregarAlvo(trx, marco, false);
      await revalidarAutorGps(trx, autor);
      const gestor = await gestorCompetenteGps(trx, autor.id, marcoDePermissao(marco));
      if (!gestor && registro.contaId !== autor.id) throw new AppError('Acesso ao marco negado.', 403);
      const escopo = escopoPedido(marco);
      const consulta = trx<Pedido>('pedidos_dispensa_gps').where({ ...escopo, versao: marco.versao });
      if (!gestor) consulta.where({ solicitada_por: autor.id });
      return consulta.orderBy('id', 'desc').limit(50);
    });
  },

  async decidir(id: number, dados: z.infer<typeof aprovarDispensaGpsSchema>, autor: AutorMarcoGps) {
    return db.transaction(async trx => {
      const inicial = await trx<Pedido>('pedidos_dispensa_gps').where({ id }).first();
      if (!inicial) throw new AppError('Pedido de dispensa não encontrado.', 404);
      const marco = alvoDoPedido(inicial);
      const registro = await carregarAlvo(trx, marco, dados.decisao === 'APROVADA');
      await revalidarAutorGps(trx, autor);
      if (!await gestorCompetenteGps(trx, autor.id, marcoDePermissao(marco)) || inicial.solicitada_por === autor.id) {
        throw new AppError('A decisão exige gestor competente.', 403);
      }
      const pedido = await trx<Pedido>('pedidos_dispensa_gps').where({ id }).forUpdate().first();
      if (pedido?.status !== 'PENDENTE') throw new AppError('Pedido já decidido.', 409);
      let autorizacaoId: number | null = null;
      let vencimento: Date | null = null;
      if (dados.decisao === 'APROVADA') {
        if (registro.motoristaId !== pedido.motorista_id || registro.contaId !== pedido.solicitada_por ||
            registro.veiculoId !== pedido.veiculo_id || registro.inicioPrevisto?.getTime() !== pedido.inicio_previsto?.getTime()) {
          throw new AppError('A designação do motorista mudou.', 409);
        }
        if (pedido.excecao_foto_id) await validarDispensaFoto(trx, marco, pedido.excecao_foto_id, registro, true);
        const expiraEm = dados.expiraEm && new Date(dados.expiraEm);
        const { rows: [{ agora }] } = await trx.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');
        if (!expiraEm || expiraEm <= agora) throw new AppError('Informe uma validade futura para a dispensa.', 422);
        vencimento = expiraEm;
        if (!('ordemSaidaId' in marco)) {
          const [autorizacao] = await trx('excecoes_gps_autorizacoes').insert({
            ...escopoCheckpoint(marco), versao_roteiro: marco.operacao === 'ADMINISTRATIVA' ? marco.versao : null,
            motorista_id: registro.contaId, evidencia: pedido.excecao_foto_id ? 'AMBAS' : 'GPS',
            motivo: dados.justificativa, autorizado_por: autor.id, expira_em: expiraEm,
          }).returning<{ id: number }[]>('id');
          autorizacaoId = autorizacao!.id;
        }
      }
      const [decidido] = await trx('pedidos_dispensa_gps').where({ id }).update({
        status: dados.decisao, decidida_por: autor.id, decidida_em: trx.fn.now(),
        justificativa: dados.justificativa, autorizacao_id: autorizacaoId, expira_em: vencimento,
      }).returning('*');
      await auditar(trx, autor, 'DECIDIU_DISPENSA_GPS pedido=' + id + ' decisao=' + dados.decisao);
      return decidido;
    });
  },
  async revogar(id: number, justificativa: string, autor: AutorMarcoGps) {
    return db.transaction(async trx => {
      const inicial = await trx<Pedido>('pedidos_dispensa_gps').where({ id }).first();
      if (!inicial) throw new AppError('Pedido de dispensa não encontrado.', 404);
      const marco = alvoDoPedido(inicial);
      await carregarAlvo(trx, marco, false);
      await revalidarAutorGps(trx, autor);
      if (!await gestorCompetenteGps(trx, autor.id, marcoDePermissao(marco))) {
        throw new AppError('A revogação exige gestor competente.', 403);
      }
      const pedido = await trx<Pedido>('pedidos_dispensa_gps').where({ id }).forUpdate().first();
      if (!pedido || pedido.status !== 'APROVADA' || pedido.revogada_em) {
        throw new AppError('Pedido indisponível para revogação.', 409);
      }
      if (pedido.autorizacao_id) {
        const quantidade = await trx('excecoes_gps_autorizacoes').where({ id: pedido.autorizacao_id })
          .whereNull('consumida_em').whereNull('revogada_em').update({
            revogada_em: trx.fn.now(), revogada_por: autor.id, motivo_revogacao: justificativa,
          });
        if (!quantidade) throw new AppError('A dispensa já foi usada ou revogada.', 409);
      }
      const [resultado] = await trx('pedidos_dispensa_gps').where({ id }).update({
        revogada_em: trx.fn.now(), revogada_por: autor.id, motivo_revogacao: justificativa,
      }).returning('*');
      await auditar(trx, autor, 'REVOGOU_DISPENSA_GPS pedido=' + id);
      return resultado;
    });
  },
};
