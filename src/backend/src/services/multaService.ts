import { createHash } from 'node:crypto';
import type { Knex } from 'knex';
import { db } from '../config/database';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import {
  multaModel,
  type ConferenciaMulta,
  type HistoricoVinculo,
  type Multa,
  type ResumoMultas,
  type TipoDecisaoVinculo,
  type VerificacaoMulta,
} from '../models/multaModel';
import {
  atualizarMultaSchema,
  consultaCandidatosSchema,
  criarMultaSchema,
  decidirVinculoSchema,
  filtrosMultasSchema,
  normalizarIdentificacaoMulta,
  registrarConferenciaSchema,
  type AtualizarMultaInput,
  type ConsultaCandidatosInput,
  type CriarMultaInput,
  type DecidirVinculoInput,
  type EvidenciaVinculoInput,
  type FiltrosMultasInput,
  type RegistrarConferenciaInput,
} from '../validators/multaSchemas';
import { CATALOGO_FONTES_CONFERENCIA, type FonteConferenciaInfo } from '../constants/conferenciaMulta';
import { dataCivilInfracao, FUSO_MULTAS, temOffset } from '../utils/dataMulta';
import { type Perfil } from '../constants/perfis';
import {
  carregarAutorizacaoTravada,
  frotasGerenciaisAutorizadas,
} from './autorizacaoService';
import type { EscopoFrotaMulta } from '../models/multaModel';
import { viagemModel } from '../models/viagemModel';
import { montarSugestao, type JanelaRealizada, type SugestaoMotoristas } from './sugestaoMotoristaMulta';

type ModoFrota = 'ADMINISTRATIVA' | 'SVO';

interface VeiculoNoEscopo {
  tipo_frota: ModoFrota;
  placa: string;
}

export interface SugestaoMotoristasMulta extends SugestaoMotoristas {
  veiculo_id: number;
  modo: ModoFrota;
  /** Instante absoluto (ISO/UTC) usado na busca, já normalizado a partir do horário civil. */
  instante_consultado: string | null;
  fuso: string;
  /** O sistema apenas sugere: nenhum vínculo é gravado sem confirmação explícita. */
  decisao_humana_obrigatoria: true;
}

function ehErroUnicidadeMulta(erro: unknown): boolean {
  if (!erro || typeof erro !== 'object') return false;
  const { code, constraint } = erro as { code?: unknown; constraint?: unknown };
  return (
    code === '23505' &&
    (constraint === 'uq_multas_orgao_id_infracao_placa' || constraint === 'uq_multas_orgao_id_infracao')
  );
}

interface CompetenciaMulta {
  frotas: ('ADMINISTRATIVA' | 'SVO')[];
  restricao: EscopoFrotaMulta;
}

function restricaoDasFrotas(frotas: ('ADMINISTRATIVA' | 'SVO')[]): EscopoFrotaMulta {
  if (frotas.includes('ADMINISTRATIVA') && frotas.includes('SVO')) return false;
  if (frotas.includes('ADMINISTRATIVA')) return 'ADMINISTRATIVA';
  if (frotas.includes('SVO')) return 'SVO';
  return true;
}

async function validarVeiculoNoEscopo(
  trx: Knex.Transaction,
  veiculoId: number,
  competencia: CompetenciaMulta
): Promise<VeiculoNoEscopo> {
  const veiculo = await trx('veiculos')
    .where({ id: veiculoId })
    .forShare()
    .first<{ id: number; tipo_frota: string; placa: string }>('id', 'tipo_frota', 'placa');

  if (!veiculo) {
    throw new AppError('Veículo não encontrado', 404);
  }
  const frota: ModoFrota = veiculo.tipo_frota === 'SVO' ? 'SVO' : 'ADMINISTRATIVA';
  if (!competencia.frotas.includes(frota)) {
    throw new AppError(
      frota === 'SVO'
        ? 'Você só pode gerenciar multas de veículos da frota administrativa'
        : 'Você só pode gerenciar multas de veículos da frota SVO',
      403,
      'ESCOPO_FROTA_NAO_AUTORIZADO'
    );
  }
  return {
    tipo_frota: frota,
    placa: veiculo.placa,
  };
}

async function validarMotoristaNoEscopo(
  trx: Knex.Transaction,
  motoristaId: number,
  competencia: CompetenciaMulta
): Promise<string> {
  const motorista = await trx('motoristas')
    .where({ id: motoristaId })
    .forShare()
    .first<{ id: number; tipo_motorista: string }>('id', 'tipo_motorista');

  if (!motorista) {
    throw new AppError('Motorista não encontrado', 404);
  }
  const frotaMotorista: ModoFrota = motorista.tipo_motorista === 'SVO' ? 'SVO' : 'ADMINISTRATIVA';
  if (!competencia.frotas.includes(frotaMotorista)) {
    throw new AppError(
      'Você só pode vincular motoristas da frota autorizada',
      403,
      'ESCOPO_MOTORISTA_NAO_AUTORIZADO'
    );
  }
  return motorista.tipo_motorista;
}

async function validarAutor(trx: Knex.Transaction, id: number, codigo: string, travar = false): Promise<CompetenciaMulta> {
  const ator = await carregarAutorizacaoTravada(id, trx).catch((erro) => {
    if (erro instanceof AppError && (erro.statusCode === 401 || erro.statusCode === 409)) throw erro;
    return null;
  });
  if (!ator) throw new AppError('Sem permissão para gerenciar multas', 403);
  const frotas = await frotasGerenciaisAutorizadas(trx, ator, codigo, travar);
  if (!frotas.length) throw new AppError('Sem permissão para gerenciar multas', 403);
  return { frotas, restricao: restricaoDasFrotas(frotas) };
}

function validarCompatibilidade(tipoFrota: string, tipoMotorista?: string): void {
  if (tipoMotorista !== undefined && tipoMotorista !== (tipoFrota === 'ADMINISTRATIVA' ? 'FROTA' : 'SVO')) {
    throw new AppError('Motorista incompatível com a frota do veículo', 400, 'VINCULO_MOTORISTA_INCOMPATIVEL');
  }
}

function temIdentificacaoForte(
  orgao?: string | null,
  idInfracao?: string | null,
  placa?: string | null
): boolean {
  return Boolean(
    normalizarIdentificacaoMulta(orgao ?? '') &&
    normalizarIdentificacaoMulta(idInfracao ?? '') &&
    normalizarIdentificacaoMulta(placa ?? '')
  );
}

async function bloquearVinculos(
  trx: Knex.Transaction, competencia: CompetenciaMulta, atual: Multa, veiculoId: number,
  motoristaId: number | null | undefined, validarResultado: boolean
): Promise<VeiculoNoEscopo> {
  const veiculos = new Map<number, VeiculoNoEscopo>();
  for (const id of [...new Set([atual.veiculo_id, veiculoId])].sort((a, b) => a - b)) {
    veiculos.set(id, await validarVeiculoNoEscopo(trx, id, competencia));
  }
  const motoristas = new Map<number, string>();
  const idsMotoristas = [atual.motorista_id, motoristaId].filter((id): id is number => id != null);
  for (const id of [...new Set(idsMotoristas)].sort((a, b) => a - b)) {
    motoristas.set(id, await validarMotoristaNoEscopo(trx, id, competencia));
  }
  const veiculoResultante = veiculos.get(veiculoId)!;
  if (validarResultado) {
    validarCompatibilidade(veiculoResultante.tipo_frota, motoristaId == null ? undefined : motoristas.get(motoristaId));
  }
  return veiculoResultante;
}

function motivoNormalizado(motivo: string | null | undefined): string | null {
  const texto = motivo?.trim();
  return texto ? texto : null;
}

function tipoDaDecisao(anterior: number | null, novo: number | null): TipoDecisaoVinculo {
  if (anterior === null && novo === null) return 'SEM_VINCULO';
  if (anterior === null) return 'VINCULO';
  if (novo === null) return 'REMOCAO';
  return 'CORRECAO';
}

async function registrarDecisao(
  multa: Multa, novo: number | null, dados: EvidenciaVinculoInput, autorId: number,
  frota: ModoFrota, trx: Knex.Transaction
): Promise<Multa> {
  const anterior = multa.motorista_id ?? null;
  const tipo = tipoDaDecisao(anterior, novo);
  const motivo = motivoNormalizado(dados.motivo);
  const instante = new Date(multa.data_infracao);
  if (dados.origem_evidencia !== 'MANUAL' && multa.precisao_data_infracao !== 'INSTANTE') {
    throw new AppError('O horário da infração não é conhecido; use uma decisão manual justificada.', 422, 'HORARIO_INSUFICIENTE');
  }
  let evidencia: JanelaRealizada | undefined;
  if (dados.origem_evidencia !== 'MANUAL') {
    const janelas = await viagemModel.buscarJanelasRealizadas(multa.veiculo_id, instante.toISOString(), frota, trx, {
      motoristaId: novo!, registroId: dados.evidencia_id!, multaId: multa.id, origem: dados.origem_evidencia,
    });
    evidencia = janelas.find((j) => j.origem === dados.origem_evidencia &&
      j.registro_id === dados.evidencia_id && j.motorista_id === novo);
    if (!evidencia) throw new AppError(
      'A evidência não corresponde ao motorista, veículo e instante gravados.', 422, 'EVIDENCIA_NAO_CONFIRMA'
    );
  }
  if ((dados.origem_evidencia === 'MANUAL' || tipo === 'CORRECAO' || tipo === 'REMOCAO' ||
       evidencia?.fim === null) && !motivo) {
    throw new AppError('Informe o motivo da decisão de vínculo.', 422, 'MOTIVO_OBRIGATORIO');
  }
  const versao = multa.versao_vinculo!;
  const atualizada = await multaModel.aplicarVinculo(multa.id, novo, versao, trx);
  if (!atualizada) throw vinculoDesatualizado();
  await multaModel.registrarHistoricoVinculo({
    multa_id: multa.id,
    motorista_anterior_id: anterior,
    motorista_novo_id: novo,
    tipo_decisao: tipo,
    origem_evidencia: dados.origem_evidencia,
    evidencia_id: dados.evidencia_id ?? null,
    motivo,
    veiculo_id: multa.veiculo_id,
    instante_infracao: instante,
    precisao_data_infracao: multa.precisao_data_infracao ?? 'LEGADO_DESCONHECIDO',
    evidencia_inicio: evidencia?.inicio_exato ?? evidencia?.inicio ?? null,
    evidencia_fim: evidencia?.fim_exato ?? evidencia?.fim ?? null,
    versao_anterior: versao,
    versao_nova: versao + 1,
    autor_id: autorId,
  }, trx);
  return atualizada;
}

export interface ResultadoConferenciaMulta {
  conferencia: ConferenciaMulta;
  verificacao: VerificacaoMulta;
}

/** Bloqueia a multa e confere autor, veículo e vínculo no escopo da classe. */
async function multaNoEscopo(trx: Knex.Transaction, id: number, autorId: number, codigo: string, travar = false) {
  const competencia = await validarAutor(trx, autorId, codigo, travar);
  const multa = await multaModel.buscarParaAtualizar(id, trx);
  if (!multa) throw new AppError('Multa não encontrada', 404);
  await bloquearVinculos(trx, competencia, multa, multa.veiculo_id, multa.motorista_id, false);
  return { multa, competencia };
}

function vinculoDesatualizado(): AppError {
  return new AppError('A multa foi alterada. Recarregue e revise a decisão.', 409, 'VINCULO_DESATUALIZADO');
}

async function transacaoSnapshot<T>(operacao: (trx: Knex.Transaction) => Promise<T>): Promise<T> {
  for (let tentativa = 0; ; tentativa += 1) {
    try {
      return await db.transaction(operacao, { isolationLevel: 'repeatable read' });
    } catch (erro) {
      const codigo = (erro as { code?: string } | null)?.code;
      if (codigo !== '40001' || tentativa >= 2) throw erro;
    }
  }
}

export const multaService = {
  async sugerirMotoristas(
    consulta: ConsultaCandidatosInput, autorId: number, _perfil?: Perfil
  ): Promise<SugestaoMotoristasMulta> {
    consulta = consultaCandidatosSchema.parse(consulta);
    return transacaoSnapshot(async (trx) => {
      const competencia = await validarAutor(trx, autorId, 'multas.consultar_candidatos');
      const modo = (await validarVeiculoNoEscopo(trx, consulta.veiculo_id, competencia)).tipo_frota;
      if (/^\d{4}-\d{2}-\d{2}$/.test(consulta.data_infracao)) {
        return {
          veiculo_id: consulta.veiculo_id,
          modo,
          instante_consultado: null,
          fuso: FUSO_MULTAS,
          candidatos: [],
          avisos: [{ codigo: 'HORARIO_INSUFICIENTE', mensagem: 'Informe o horário da infração para consultar viagens. A data, sem horário, não permite sugerir um motorista.' }],
          decisao_humana_obrigatoria: true,
        };
      }
      const instante = await viagemModel.normalizarInstante(
        consulta.data_infracao, temOffset(consulta.data_infracao) ? 'ABSOLUTO' : 'CIVIL', trx
      );
      const janelas = await viagemModel.buscarJanelasRealizadas(consulta.veiculo_id, instante, modo, trx);
      const planejadas = await viagemModel.contarSomentePlanejadas(consulta.veiculo_id, instante, modo, trx);
      return {
        veiculo_id: consulta.veiculo_id,
        modo,
        instante_consultado: instante,
        fuso: FUSO_MULTAS,
        ...montarSugestao(janelas.slice(0, 50), new Date(instante), planejadas, janelas.length > 50),
        decisao_humana_obrigatoria: true,
      };
    });
  },

  async decidirVinculo(id: number, dados: DecidirVinculoInput, autorId: number, _perfil?: Perfil): Promise<Multa> {
    dados = decidirVinculoSchema.parse(dados);
    return db.transaction(async (trx) => {
      const competencia = await validarAutor(trx, autorId, 'multas.vincular_motorista', true);
      const multa = await multaModel.buscarParaAtualizar(id, trx);
      if (!multa) throw new AppError('Multa não encontrada', 404);
      const veiculo = await bloquearVinculos(trx, competencia, multa, multa.veiculo_id, dados.motorista_id, true);
      if (multa.versao_vinculo !== dados.versao_vinculo) throw vinculoDesatualizado();
      if (dados.motorista_id !== null && multa.motorista_id === dados.motorista_id) {
        throw new AppError('Este motorista já está vinculado à multa', 409, 'VINCULO_SEM_ALTERACAO');
      }
      const atualizada = await registrarDecisao(multa, dados.motorista_id, dados, autorId, veiculo.tipo_frota, trx);
      await auditoriaModel.registrar({
        usuario_id: autorId,
        acao: `Multa ${id}: decisão de vínculo (${tipoDaDecisao(multa.motorista_id ?? null, dados.motorista_id)})`,
        modulo: MODULOS_AUDITORIA.MULTAS,
      }, trx);
      return atualizada;
    });
  },

  async listarHistoricoVinculo(id: number, autorId: number, _perfil?: Perfil): Promise<HistoricoVinculo[]> {
    return db.transaction(async (trx) => {
      const competencia = await validarAutor(trx, autorId, 'multas.consultar_vinculo');
      const multa = await multaModel.buscarParaAtualizar(id, trx);
      if (!multa) throw new AppError('Multa não encontrada', 404);
      await validarVeiculoNoEscopo(trx, multa.veiculo_id, competencia);
      return multaModel.listarHistoricoVinculo(id, trx, competencia.restricao);
    });
  },

  async criar(dados: CriarMultaInput, autorId: number, _perfil?: Perfil): Promise<Multa> {
    const { vinculo, ...dadosMulta } = criarMultaSchema.parse(dados);
    return db.transaction(async (trx) => {
      const competencia = await validarAutor(trx, autorId, 'multas.criar', true);
      const veiculo = await validarVeiculoNoEscopo(trx, dadosMulta.veiculo_id, competencia);
      const placaVeiculo = normalizarIdentificacaoMulta(veiculo.placa) || null;

      if (dadosMulta.motorista_id !== undefined && dadosMulta.motorista_id !== null) {
        validarCompatibilidade(
          veiculo.tipo_frota,
          await validarMotoristaNoEscopo(trx, dadosMulta.motorista_id, competencia)
        );
      }

      const avisoDuplicidade = !temIdentificacaoForte(dadosMulta.orgao_autuador, dadosMulta.id_infracao, placaVeiculo)
        ? await multaModel.buscarPossivelDuplicidadeFraca(
            { veiculo_id: dadosMulta.veiculo_id, dataCivil: dataCivilInfracao(dadosMulta.data_infracao), valor: dadosMulta.valor, apenasAdministrativa: competencia.restricao },
            trx
          )
        : false;

      let multa: Multa;
      try {
        multa = await multaModel.cadastrar({ ...dadosMulta, motorista_id: null, placa_veiculo: placaVeiculo }, trx);
      } catch (erro) {
        if (ehErroUnicidadeMulta(erro)) {
          throw new AppError(
            'Já existe uma multa registrada para este órgão autuador, número de auto de infração e placa do veículo.',
            409,
            'MULTA_DUPLICADA'
          );
        }
        throw erro;
      }

      if (vinculo) {
        multa = await registrarDecisao(multa, dadosMulta.motorista_id ?? null, vinculo, autorId, veiculo.tipo_frota, trx);
      }

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `Multa ${multa.id} cadastrada${avisoDuplicidade ? ' (aviso_duplicidade)' : ''}`,
          modulo: MODULOS_AUDITORIA.MULTAS,
        },
        trx
      );

      return avisoDuplicidade ? { ...multa, aviso_duplicidade: true } : multa;
    });
  },

  async atualizar(
    id: number,
    dados: AtualizarMultaInput,
    autorId: number,
    _perfil?: Perfil
  ): Promise<Multa> {
    dados = atualizarMultaSchema.parse(dados);
    return db.transaction(async (trx) => {
      const competencia = await validarAutor(trx, autorId, 'multas.editar', true);
      const multaExistente = await multaModel.buscarParaAtualizar(id, trx);
      if (!multaExistente) {
        throw new AppError('Multa não encontrada', 404);
      }

      const veiculoId = dados.veiculo_id ?? multaExistente.veiculo_id;
      const motoristaId = dados.motorista_id === undefined ? multaExistente.motorista_id ?? null : dados.motorista_id;
      const veiculoResultante = await bloquearVinculos(trx, competencia, multaExistente, veiculoId, motoristaId, true);
      if (dados.motorista_id !== undefined && motoristaId !== (multaExistente.motorista_id ?? null)) {
        throw new AppError('Altere o motorista pela decisão auditada do vínculo.', 409, 'VINCULO_EXIGE_DECISAO');
      }
      const mesmoInstante = dados.data_infracao === undefined
        ? false
        : await multaModel.mesmoInstante(id, dados.data_infracao, trx);
      // A tela envia o instante canônico (com offset) ao editar campos comuns. Esse eco não
      // altera a precisão original; uma data civil ou um horário local digitado é uma mudança
      // explícita de precisão, mesmo quando representa o mesmo relógio.
      const ecoInstantePersistido = mesmoInstante && temOffset(dados.data_infracao!);
      const precisaoSolicitada = dados.data_infracao === undefined ? multaExistente.precisao_data_infracao
        : /^\d{4}-\d{2}-\d{2}$/.test(dados.data_infracao) ? 'DATA' : 'INSTANTE';
      const mudouContexto = veiculoId !== multaExistente.veiculo_id ||
        (dados.data_infracao !== undefined && (!mesmoInstante ||
          (!ecoInstantePersistido && multaExistente.precisao_data_infracao !== precisaoSolicitada)));
      if (mudouContexto && (multaExistente.motorista_id != null || await multaModel.possuiHistoricoVinculo(id, trx))) {
        throw new AppError('A multa possui um vínculo ou decisão para este veículo e horário.', 409, 'CONTEXTO_VINCULO_PROTEGIDO');
      }
      const { motorista_id: _motorista, ...dadosMultaOriginal } = dados;
      const dadosMulta = { ...dadosMultaOriginal };
      if (ecoInstantePersistido) delete dadosMulta.data_infracao;
      if (Object.keys(dadosMulta).length === 0) return multaExistente;

      const dataCivil = dataCivilInfracao(dados.data_infracao ?? multaExistente.data_infracao);
      const vencimento = dados.data_vencimento === undefined ? multaExistente.data_vencimento : dados.data_vencimento;
      if (!dataCivil || (vencimento && vencimento < dataCivil)) {
        throw new AppError('A data de vencimento não pode ser anterior à data da infração', 400);
      }

      const trocouVeiculo = dados.veiculo_id !== undefined && dados.veiculo_id !== multaExistente.veiculo_id;
      const placaResultante = trocouVeiculo
        ? (normalizarIdentificacaoMulta(veiculoResultante.placa) || null)
        : (multaExistente.placa_veiculo ?? null);
      const dadosAtualizacao = trocouVeiculo
        ? { ...dadosMulta, placa_veiculo: placaResultante }
        : dadosMulta;

      const orgao = dados.orgao_autuador === undefined ? multaExistente.orgao_autuador : dados.orgao_autuador;
      const auto = dados.id_infracao === undefined ? multaExistente.id_infracao : dados.id_infracao;
      const relevantes = [dados.veiculo_id, dados.data_infracao, dados.valor, dados.orgao_autuador, dados.id_infracao];
      const avisoDuplicidade = relevantes.some((valor) => valor !== undefined) && !temIdentificacaoForte(orgao, auto, placaResultante)
        && await multaModel.buscarPossivelDuplicidadeFraca(
          { veiculo_id: veiculoId, dataCivil, valor: dados.valor ?? multaExistente.valor, excluirId: id, apenasAdministrativa: competencia.restricao },
          trx
        );

      let atualizada: Multa | undefined;
      try {
        atualizada = await multaModel.atualizar(id, {
          ...dadosAtualizacao,
          ...(mudouContexto ? { versao_vinculo: multaExistente.versao_vinculo! + 1 } : {}),
        }, trx);
      } catch (erro) {
        if (ehErroUnicidadeMulta(erro)) {
          throw new AppError(
            'Já existe uma multa registrada para este órgão autuador, número de auto de infração e placa do veículo.',
            409,
            'MULTA_DUPLICADA'
          );
        }
        throw erro;
      }

      if (!atualizada) {
        throw new AppError('Erro ao atualizar multa', 500);
      }

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `Multa ${id} atualizada${avisoDuplicidade ? ' (aviso_duplicidade)' : ''}`,
          modulo: MODULOS_AUDITORIA.MULTAS,
        },
        trx
      );

      return avisoDuplicidade ? { ...atualizada, aviso_duplicidade: true } : atualizada;
    });
  },

  async excluir(id: number, autorId: number, _perfil?: Perfil): Promise<void> {
    await db.transaction(async (trx) => {
      const competencia = await validarAutor(trx, autorId, 'multas.excluir', true);
      const multaExistente = await multaModel.buscarParaAtualizar(id, trx);
      if (!multaExistente) {
        throw new AppError('Multa não encontrada', 404);
      }

      await bloquearVinculos(trx, competencia, multaExistente, multaExistente.veiculo_id, multaExistente.motorista_id, false);
      if (await multaModel.possuiHistoricoVinculo(id, trx)) {
        throw new AppError('A multa possui histórico de vínculo e não pode ser excluída.', 409, 'MULTA_COM_HISTORICO');
      }
      if (await multaModel.possuiConferencia(id, trx)) {
        throw new AppError('A multa possui conferências registradas e não pode ser excluída.', 409, 'MULTA_COM_CONFERENCIA');
      }
      await multaModel.excluir(id, trx);

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `Multa ${id} excluída`,
          modulo: MODULOS_AUDITORIA.MULTAS,
        },
        trx
      );
    });
  },


  async buscarPorId(id: number, autorId: number, _perfil?: Perfil): Promise<Multa> {
    return db.transaction(async (trx) => {
      const competencia = await validarAutor(trx, autorId, 'multas.consultar');
      const multa = await multaModel.buscarParaAtualizar(id, trx);
      if (!multa) throw new AppError('Multa não encontrada', 404);
      const veiculo = await validarVeiculoNoEscopo(trx, multa.veiculo_id, competencia);
      if (!competencia.frotas.includes(veiculo.tipo_frota)) {
        throw new AppError('Multa não encontrada', 404);
      }
      if (competencia.restricao && multa.motorista_id != null) {
        const motorista = await trx('motoristas').where({ id: multa.motorista_id }).forShare().first<{ tipo_motorista: string }>('tipo_motorista');
        const tipoEsperado = competencia.restricao === 'SVO' ? 'SVO' : 'FROTA';
        if (motorista?.tipo_motorista !== tipoEsperado) {
          multa.motorista_id = null;
          multa.somente_leitura = true;
        }
      }
      return multa;
    });
  },


  async listar(autorId: number, _perfil?: Perfil, filtros: FiltrosMultasInput = {}): Promise<Multa[]> {
    filtros = filtrosMultasSchema.parse(filtros);
    return transacaoSnapshot(async (trx) => {
      const competencia = await validarAutor(trx, autorId, 'multas.consultar');
      return multaModel.listar(undefined, competencia.restricao, filtros, undefined, trx);
    });
  },

  async resumo(autorId: number, _perfil?: Perfil, filtros: FiltrosMultasInput = {}): Promise<ResumoMultas> {
    filtros = filtrosMultasSchema.parse(filtros);
    return transacaoSnapshot(async (trx) => {
      const competencia = await validarAutor(trx, autorId, 'multas.consultar_resumo');
      return multaModel.resumo(competencia.restricao, filtros, undefined, trx);
    });
  },

  /** Inventário das fontes oficiais, com escopo, acesso e encaminhamento ao órgão autuador. */
  fontesConferencia(_perfil?: Perfil): readonly FonteConferenciaInfo[] {
    return CATALOGO_FONTES_CONFERENCIA;
  },

  async listarConferencias(id: number, autorId: number, _perfil?: Perfil, cursor?: { antes_em: string; antes_id: number }): Promise<ConferenciaMulta[]> {
    return db.transaction(async (trx) => {
      const { competencia } = await multaNoEscopo(trx, id, autorId, 'multas.consultar_conferencias');
      return multaModel.listarConferencias(id, trx, cursor, competencia.restricao);
    });
  },

  /**
   * Registra a conferência manual em fonte autorizada. Não altera o pagamento interno: a situação
   * observada na fonte fica só no histórico de conferências.
   */
  async registrarConferencia(
    id: number,
    dados: RegistrarConferenciaInput,
    autorId: number,
    _perfil?: Perfil
  ): Promise<ResultadoConferenciaMulta> {
    dados = registrarConferenciaSchema.parse(dados);
    return db.transaction(async (trx) => {
      const { multa, competencia } = await multaNoEscopo(trx, id, autorId, 'multas.registrar_conferencia', true);
      const hash = createHash('sha256').update(JSON.stringify({
        multa: id, fonte: dados.fonte, resultado: dados.resultado,
        situacao_fonte: dados.situacao_fonte ?? null, consultado_em: dados.consultado_em,
        referencia: dados.referencia ?? null, observacao: dados.observacao ?? null,
        versao_identificacao: dados.versao_identificacao,
      })).digest('hex');
      await trx.raw('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [`multa-conferencia:${autorId}:${dados.chave_idempotencia}`]);
      const anterior = await multaModel.buscarConferenciaPorChave(autorId, dados.chave_idempotencia, trx);
      if (anterior) {
        if (anterior.multa_id !== id || anterior.hash_requisicao !== hash) {
          throw new AppError('A chave já foi usada para outra intenção.', 409, 'IDEMPOTENCIA_CONFLITANTE');
        }
        const conferencia = await multaModel.buscarConferencia(anterior.id, id, trx, competencia.restricao);
        if (!conferencia) throw new AppError('Multa não encontrada', 404);
        const verificacao = await multaModel.buscarVerificacao(id, trx, competencia.restricao);
        if (!verificacao) throw new AppError('Multa não encontrada', 404);
        return { conferencia, verificacao };
      }
      if (multa.versao_identificacao !== dados.versao_identificacao) {
        throw new AppError(
          'A identificação da multa foi alterada. Recarregue e confira novamente.',
          409,
          'IDENTIFICACAO_DESATUALIZADA'
        );
      }
      const fonte = CATALOGO_FONTES_CONFERENCIA.find((f) => f.codigo === dados.fonte);
      if (!fonte?.habilitada || fonte.canal !== 'MANUAL') {
        throw new AppError('Fonte não habilitada para conferência manual.', 422, 'FONTE_NAO_HABILITADA');
      }
      const orgao = multa.orgao_autuador?.trim() ?? '';
      const ufExplicita = orgao.match(/[\/-]\s*(AC|AL|AP|AM|BA|CE|DF|ES|GO|MA|MT|MS|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO)\s*$/i);
      if (((dados.fonte === 'DER_MG' || dados.fonte === 'PORTAL_MG') && ufExplicita ||
           (dados.fonte === 'DER_MG' && /^(?:PRF|POL[IÍ]CIA RODOVI[AÁ]RIA FEDERAL)(?:\b|$)/i.test(orgao))) &&
          (dados.resultado === 'CORRESPONDENTE' || dados.resultado === 'DIVERGENTE' || dados.resultado === 'SEM_CORRESPONDENCIA')) {
        throw new AppError('Fonte de Minas Gerais incompatível com o órgão indicado; consulte o canal oficial do órgão autuador.', 422, 'FONTE_FORA_COMPETENCIA');
      }
      const periodo = await multaModel.avaliarInstanteConsulta(id, dados.consultado_em, trx);
      if (periodo.no_futuro) {
        throw new AppError('A data da consulta não pode ser futura.', 422, 'CONSULTA_NO_FUTURO');
      }
      if (periodo.anterior_infracao) {
        throw new AppError('A consulta não pode ser anterior à infração.', 422, 'CONSULTA_ANTERIOR_A_INFRACAO');
      }

      const conferencia = await multaModel.registrarConferencia({
        multa_id: id,
        chave_idempotencia: dados.chave_idempotencia,
        hash_requisicao: hash,
        fonte: dados.fonte,
        resultado: dados.resultado,
        situacao_fonte: dados.situacao_fonte ?? null,
        consultado_em: dados.consultado_em,
        referencia: dados.referencia ?? null,
        observacao: dados.observacao ?? null,
        orgao_autuador_conferido: normalizarIdentificacaoMulta(multa.orgao_autuador ?? '') || null,
        versao_identificacao: dados.versao_identificacao,
        autor_id: autorId,
      }, trx);

      // Auditoria sem referência, observação ou identificadores: só fonte e resultado.
      await auditoriaModel.registrar({
        usuario_id: autorId,
        acao: `Multa ${id}: conferência registrada (${dados.fonte}, ${dados.resultado})`,
        modulo: MODULOS_AUDITORIA.MULTAS,
      }, trx);

      const verificacao = await multaModel.buscarVerificacao(id, trx, competencia.restricao);
      if (!verificacao) throw new AppError('Multa não encontrada', 404);
      return { conferencia, verificacao };

    });
  },
};
