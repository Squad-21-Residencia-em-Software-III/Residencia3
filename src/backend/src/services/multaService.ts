import type { Knex } from 'knex';
import { db } from '../config/database';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
<<<<<<< HEAD
import { multaModel, type HistoricoVinculo, type Multa, type TipoDecisaoVinculo } from '../models/multaModel';
import {
  atualizarMultaSchema,
  consultaCandidatosSchema,
  criarMultaSchema,
  decidirVinculoSchema,
  normalizarIdentificacaoMulta,
  type AtualizarMultaInput,
  type ConsultaCandidatosInput,
  type CriarMultaInput,
  type DecidirVinculoInput,
  type EvidenciaVinculoInput,
} from '../validators/multaSchemas';
import { dataCivilInfracao, FUSO_MULTAS, temOffset } from '../utils/dataMulta';
=======
import { multaModel, type Multa } from '../models/multaModel';
import { criarMultaSchema, atualizarMultaSchema, normalizarIdentificacaoMulta, type CriarMultaInput, type AtualizarMultaInput } from '../validators/multaSchemas';
import { dataCivilInfracao } from '../utils/dataMulta';
>>>>>>> origin/develop
import { PERFIS, type Perfil } from '../constants/perfis';
import { viagemModel } from '../models/viagemModel';
import { montarSugestao, type JanelaRealizada, type SugestaoMotoristas } from './sugestaoMotoristaMulta';

<<<<<<< HEAD
type ModoFrota = 'ADMINISTRATIVA' | 'SVO';
export interface SugestaoMotoristasMulta extends SugestaoMotoristas {
  veiculo_id: number;
  modo: ModoFrota;
  /** Instante absoluto (ISO/UTC) usado na busca, já normalizado a partir do horário civil. */
  instante_consultado: string;
  fuso: string;
  /** O sistema apenas sugere: nenhum vínculo é gravado sem confirmação explícita. */
  decisao_humana_obrigatoria: true;
}

function ehErroUnicidadeMulta(erro: unknown): boolean {
  if (!erro || typeof erro !== 'object') return false;
  const { code, constraint } = erro as { code?: unknown; constraint?: unknown };
  return code === '23505' && constraint === 'uq_multas_orgao_id_infracao';
=======
function ehErroUnicidadeMulta(erro: unknown): boolean {
  if (!erro || typeof erro !== 'object') return false;
  const { code, constraint } = erro as { code?: unknown; constraint?: unknown };
  return (
    code === '23505' &&
    (constraint === 'uq_multas_orgao_id_infracao_placa' || constraint === 'uq_multas_orgao_id_infracao')
  );
>>>>>>> origin/develop
}

async function validarVeiculoNoEscopo(
  trx: Knex.Transaction,
  veiculoId: number,
  perfil: Perfil
<<<<<<< HEAD
): Promise<ModoFrota> {
  const veiculo = await trx('veiculos')
    .where({ id: veiculoId })
    .forShare()
    .first<{ id: number; tipo_frota: string }>('id', 'tipo_frota');
=======
): Promise<{ tipo_frota: string; placa: string }> {
  const veiculo = await trx('veiculos')
    .where({ id: veiculoId })
    .forShare()
    .first<{ id: number; tipo_frota: string; placa: string }>('id', 'tipo_frota', 'placa');
>>>>>>> origin/develop

  if (!veiculo) {
    throw new AppError('Veículo não encontrado', 404);
  }
  if (perfil === PERFIS.GESTOR_FROTA && veiculo.tipo_frota !== 'ADMINISTRATIVA') {
    throw new AppError(
      'Gestor de Frota só pode gerenciar multas de veículos da frota administrativa',
      403,
      'ESCOPO_FROTA_NAO_AUTORIZADO'
    );
  }
<<<<<<< HEAD
  return veiculo.tipo_frota === 'SVO' ? 'SVO' : 'ADMINISTRATIVA';
=======
  return { tipo_frota: veiculo.tipo_frota, placa: veiculo.placa };
>>>>>>> origin/develop
}

async function validarMotoristaNoEscopo(
  trx: Knex.Transaction,
  motoristaId: number,
  perfil: Perfil
): Promise<string> {
  const motorista = await trx('motoristas')
    .where({ id: motoristaId })
    .forShare()
    .first<{ id: number; tipo_motorista: string }>('id', 'tipo_motorista');

  if (!motorista) {
    throw new AppError('Motorista não encontrado', 404);
  }
  if (perfil === PERFIS.GESTOR_FROTA && motorista.tipo_motorista !== 'FROTA') {
    throw new AppError(
      'Gestor de Frota só pode vincular motoristas da frota administrativa',
      403,
      'ESCOPO_MOTORISTA_NAO_AUTORIZADO'
    );
  }
  return motorista.tipo_motorista;
}

async function validarAutor(trx: Knex.Transaction, id: number, perfilDaRequisicao?: Perfil): Promise<Perfil> {
  const autor = await trx('usuarios').where({ id }).forShare().first<{ ativo: boolean; perfil: Perfil }>('ativo', 'perfil');
  if (
    !autor?.ativo ||
    (perfilDaRequisicao !== undefined && autor.perfil !== perfilDaRequisicao) ||
    (autor.perfil !== PERFIS.ADMINISTRADOR && autor.perfil !== PERFIS.GESTOR_FROTA)
  ) {
    throw new AppError('Sem permissão para gerenciar multas', 403);
  }
  return autor.perfil;
}

function validarCompatibilidade(tipoFrota: string, tipoMotorista?: string): void {
  if (tipoMotorista !== undefined && tipoMotorista !== (tipoFrota === 'ADMINISTRATIVA' ? 'FROTA' : 'SVO')) {
    throw new AppError('Motorista incompatível com a frota do veículo', 400, 'VINCULO_MOTORISTA_INCOMPATIVEL');
  }
}

<<<<<<< HEAD
function temIdentificacaoForte(orgao?: string | null, idInfracao?: string | null): boolean {
  return Boolean(normalizarIdentificacaoMulta(orgao ?? '') && normalizarIdentificacaoMulta(idInfracao ?? ''));
}

async function bloquearVinculos(
  trx: Knex.Transaction, competencia: Perfil, atual: Multa, veiculoId: number,
  motoristaId: number | null | undefined, validarResultado: boolean
): Promise<ModoFrota> {
  const frotas = new Map<number, ModoFrota>();
  for (const id of [...new Set([atual.veiculo_id, veiculoId])].sort((a, b) => a - b)) {
    frotas.set(id, await validarVeiculoNoEscopo(trx, id, competencia));
  }
  const motoristas = new Map<number, string>();
  const idsMotoristas = [atual.motorista_id, motoristaId].filter((id): id is number => id != null);
  for (const id of [...new Set(idsMotoristas)].sort((a, b) => a - b)) {
    motoristas.set(id, await validarMotoristaNoEscopo(trx, id, competencia));
  }
  if (validarResultado) validarCompatibilidade(frotas.get(veiculoId)!, motoristaId == null ? undefined : motoristas.get(motoristaId));
  return frotas.get(veiculoId)!;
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
    evidencia_inicio: evidencia?.inicio_exato ?? evidencia?.inicio ?? null,
    evidencia_fim: evidencia?.fim_exato ?? evidencia?.fim ?? null,
    versao_anterior: versao,
    versao_nova: versao + 1,
    autor_id: autorId,
  }, trx);
  return atualizada;
}

function vinculoDesatualizado(): AppError {
  return new AppError('A multa foi alterada. Recarregue e revise a decisão.', 409, 'VINCULO_DESATUALIZADO');
}

export const multaService = {
  async sugerirMotoristas(
    consulta: ConsultaCandidatosInput, autorId: number, perfil: Perfil
  ): Promise<SugestaoMotoristasMulta> {
    consulta = consultaCandidatosSchema.parse(consulta);
    return db.transaction(async (trx) => {
      const competencia = await validarAutor(trx, autorId, perfil);
      const modo = await validarVeiculoNoEscopo(trx, consulta.veiculo_id, competencia);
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

  async decidirVinculo(id: number, dados: DecidirVinculoInput, autorId: number, perfil: Perfil): Promise<Multa> {
    dados = decidirVinculoSchema.parse(dados);
    return db.transaction(async (trx) => {
      const competencia = await validarAutor(trx, autorId, perfil);
      const multa = await multaModel.buscarParaAtualizar(id, trx);
      if (!multa) throw new AppError('Multa não encontrada', 404);
      const frota = await bloquearVinculos(trx, competencia, multa, multa.veiculo_id, dados.motorista_id, true);
      if (multa.versao_vinculo !== dados.versao_vinculo) throw vinculoDesatualizado();
      if (dados.motorista_id !== null && multa.motorista_id === dados.motorista_id) {
        throw new AppError('Este motorista já está vinculado à multa', 409, 'VINCULO_SEM_ALTERACAO');
      }
      const atualizada = await registrarDecisao(multa, dados.motorista_id, dados, autorId, frota, trx);
      await auditoriaModel.registrar({
        usuario_id: autorId,
        acao: `Multa ${id}: decisão de vínculo (${tipoDaDecisao(multa.motorista_id ?? null, dados.motorista_id)})`,
        modulo: MODULOS_AUDITORIA.MULTAS,
      }, trx);
      return atualizada;
    });
  },

  async listarHistoricoVinculo(id: number, autorId: number, perfil: Perfil): Promise<HistoricoVinculo[]> {
    return db.transaction(async (trx) => {
      const competencia = await validarAutor(trx, autorId, perfil);
      const multa = await multaModel.buscarParaAtualizar(id, trx);
      if (!multa) throw new AppError('Multa não encontrada', 404);
      await bloquearVinculos(trx, competencia, multa, multa.veiculo_id, multa.motorista_id, false);
      return multaModel.listarHistoricoVinculo(id, trx, competencia === PERFIS.GESTOR_FROTA);
    });
  },

  async criar(dados: CriarMultaInput, autorId: number, perfil?: Perfil): Promise<Multa> {
    const { vinculo, ...dadosMulta } = criarMultaSchema.parse(dados);
    return db.transaction(async (trx) => {
      const competencia = await validarAutor(trx, autorId, perfil);
      const frota = await validarVeiculoNoEscopo(trx, dadosMulta.veiculo_id, competencia);

      if (dadosMulta.motorista_id !== undefined && dadosMulta.motorista_id !== null) {
        validarCompatibilidade(frota, await validarMotoristaNoEscopo(trx, dadosMulta.motorista_id, competencia));
      }

      const avisoDuplicidade = !temIdentificacaoForte(dadosMulta.orgao_autuador, dadosMulta.id_infracao)
        ? await multaModel.buscarPossivelDuplicidadeFraca(
            { veiculo_id: dadosMulta.veiculo_id, dataCivil: dataCivilInfracao(dadosMulta.data_infracao), valor: dadosMulta.valor, apenasAdministrativa: competencia === PERFIS.GESTOR_FROTA },
=======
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

export const multaService = {
  async criar(dados: CriarMultaInput, autorId: number, perfil?: Perfil): Promise<Multa> {
    dados = criarMultaSchema.parse(dados);
    return db.transaction(async (trx) => {
      const competencia = await validarAutor(trx, autorId, perfil);
      const veiculo = await validarVeiculoNoEscopo(trx, dados.veiculo_id, competencia);
      const placaVeiculo = normalizarIdentificacaoMulta(veiculo.placa) || null;

      if (dados.motorista_id !== undefined && dados.motorista_id !== null) {
        validarCompatibilidade(veiculo.tipo_frota, await validarMotoristaNoEscopo(trx, dados.motorista_id, competencia));
      }

      const avisoDuplicidade = !temIdentificacaoForte(dados.orgao_autuador, dados.id_infracao, placaVeiculo)
        ? await multaModel.buscarPossivelDuplicidadeFraca(
            { veiculo_id: dados.veiculo_id, dataCivil: dataCivilInfracao(dados.data_infracao), valor: dados.valor, apenasAdministrativa: competencia === PERFIS.GESTOR_FROTA },
>>>>>>> origin/develop
            trx
          )
        : false;

      let multa: Multa;
      try {
<<<<<<< HEAD
        multa = await multaModel.cadastrar({ ...dadosMulta, motorista_id: null }, trx);
      } catch (erro) {
        if (ehErroUnicidadeMulta(erro)) {
          throw new AppError(
            'Já existe uma multa registrada para este órgão autuador e número de auto de infração.',
=======
        multa = await multaModel.cadastrar({ ...dados, placa_veiculo: placaVeiculo }, trx);
      } catch (erro) {
        if (ehErroUnicidadeMulta(erro)) {
          throw new AppError(
            'Já existe uma multa registrada para este órgão autuador, número de auto de infração e placa do veículo.',
>>>>>>> origin/develop
            409,
            'MULTA_DUPLICADA'
          );
        }
        throw erro;
      }
<<<<<<< HEAD

      if (vinculo) {
        multa = await registrarDecisao(multa, dadosMulta.motorista_id ?? null, vinculo, autorId, frota, trx);
      }
=======
>>>>>>> origin/develop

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
    perfil?: Perfil
  ): Promise<Multa> {
    dados = atualizarMultaSchema.parse(dados);
    return db.transaction(async (trx) => {
      const competencia = await validarAutor(trx, autorId, perfil);
      const multaExistente = await multaModel.buscarParaAtualizar(id, trx);
      if (!multaExistente) {
        throw new AppError('Multa não encontrada', 404);
      }

      const veiculoId = dados.veiculo_id ?? multaExistente.veiculo_id;
<<<<<<< HEAD
      const motoristaId = dados.motorista_id === undefined ? multaExistente.motorista_id ?? null : dados.motorista_id;
      await bloquearVinculos(trx, competencia, multaExistente, veiculoId, motoristaId, true);
      if (dados.motorista_id !== undefined && motoristaId !== (multaExistente.motorista_id ?? null)) {
        throw new AppError('Altere o motorista pela decisão auditada do vínculo.', 409, 'VINCULO_EXIGE_DECISAO');
      }
      const mudouContexto = veiculoId !== multaExistente.veiculo_id ||
        (dados.data_infracao !== undefined && !await multaModel.mesmoInstante(id, dados.data_infracao, trx));
      if (mudouContexto && (multaExistente.motorista_id != null || await multaModel.possuiHistoricoVinculo(id, trx))) {
        throw new AppError('A multa possui um vínculo ou decisão para este veículo e horário.', 409, 'CONTEXTO_VINCULO_PROTEGIDO');
      }
      const { motorista_id: _motorista, ...dadosMulta } = dados;
      if (Object.keys(dadosMulta).length === 0) return multaExistente;

=======
      const motoristaId = dados.motorista_id === undefined ? multaExistente.motorista_id : dados.motorista_id;
      const veiculos = new Map<number, { tipo_frota: string; placa: string }>();
      for (const vid of [...new Set([multaExistente.veiculo_id, veiculoId])].sort((a, b) => a - b)) {
        veiculos.set(vid, await validarVeiculoNoEscopo(trx, vid, competencia));
      }
      const veiculoResultante = veiculos.get(veiculoId)!;
      const motoristas = new Map<number, string>();
      const idsMotoristas = [multaExistente.motorista_id, motoristaId].filter((mid): mid is number => mid != null);
      for (const mid of [...new Set(idsMotoristas)].sort((a, b) => a - b)) {
        motoristas.set(mid, await validarMotoristaNoEscopo(trx, mid, competencia));
      }
      validarCompatibilidade(veiculoResultante.tipo_frota, motoristaId == null ? undefined : motoristas.get(motoristaId));
>>>>>>> origin/develop

      const dataCivil = dataCivilInfracao(dados.data_infracao ?? multaExistente.data_infracao);
      const vencimento = dados.data_vencimento === undefined ? multaExistente.data_vencimento : dados.data_vencimento;
      if (!dataCivil || (vencimento && vencimento < dataCivil)) {
        throw new AppError('A data de vencimento não pode ser anterior à data da infração', 400);
      }

<<<<<<< HEAD
      const orgao = dados.orgao_autuador === undefined ? multaExistente.orgao_autuador : dados.orgao_autuador;
      const auto = dados.id_infracao === undefined ? multaExistente.id_infracao : dados.id_infracao;
      const relevantes = [dados.veiculo_id, dados.data_infracao, dados.valor, dados.orgao_autuador, dados.id_infracao];
      const avisoDuplicidade = relevantes.some((valor) => valor !== undefined) && !temIdentificacaoForte(orgao, auto)
=======
      const trocouVeiculo = dados.veiculo_id !== undefined && dados.veiculo_id !== multaExistente.veiculo_id;
      const placaResultante = trocouVeiculo
        ? (normalizarIdentificacaoMulta(veiculoResultante.placa) || null)
        : (multaExistente.placa_veiculo ?? null);
      const dadosAtualizacao = trocouVeiculo
        ? { ...dados, placa_veiculo: placaResultante }
        : dados;

      const orgao = dados.orgao_autuador === undefined ? multaExistente.orgao_autuador : dados.orgao_autuador;
      const auto = dados.id_infracao === undefined ? multaExistente.id_infracao : dados.id_infracao;
      const relevantes = [dados.veiculo_id, dados.data_infracao, dados.valor, dados.orgao_autuador, dados.id_infracao];
      const avisoDuplicidade = relevantes.some((valor) => valor !== undefined) && !temIdentificacaoForte(orgao, auto, placaResultante)
>>>>>>> origin/develop
        && await multaModel.buscarPossivelDuplicidadeFraca(
          { veiculo_id: veiculoId, dataCivil, valor: dados.valor ?? multaExistente.valor, excluirId: id, apenasAdministrativa: competencia === PERFIS.GESTOR_FROTA },
          trx
        );

      let atualizada: Multa | undefined;
      try {
<<<<<<< HEAD
        atualizada = await multaModel.atualizar(id, {
          ...dadosMulta,
          ...(mudouContexto ? { versao_vinculo: multaExistente.versao_vinculo! + 1 } : {}),
        }, trx);
      } catch (erro) {
        if (ehErroUnicidadeMulta(erro)) {
          throw new AppError(
            'Já existe uma multa registrada para este órgão autuador e número de auto de infração.',
=======
        atualizada = await multaModel.atualizar(id, dadosAtualizacao, trx);
      } catch (erro) {
        if (ehErroUnicidadeMulta(erro)) {
          throw new AppError(
            'Já existe uma multa registrada para este órgão autuador, número de auto de infração e placa do veículo.',
>>>>>>> origin/develop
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

  async excluir(id: number, autorId: number, perfil?: Perfil): Promise<void> {
    await db.transaction(async (trx) => {
      const competencia = await validarAutor(trx, autorId, perfil);
      const multaExistente = await multaModel.buscarParaAtualizar(id, trx);
      if (!multaExistente) {
        throw new AppError('Multa não encontrada', 404);
      }

<<<<<<< HEAD
      await bloquearVinculos(trx, competencia, multaExistente, multaExistente.veiculo_id, multaExistente.motorista_id, false);
      if (await multaModel.possuiHistoricoVinculo(id, trx)) {
        throw new AppError('A multa possui histórico de vínculo e não pode ser excluída.', 409, 'MULTA_COM_HISTORICO');
=======
      await validarVeiculoNoEscopo(trx, multaExistente.veiculo_id, competencia);
      if (multaExistente.motorista_id != null) {
        await validarMotoristaNoEscopo(trx, multaExistente.motorista_id, competencia);
>>>>>>> origin/develop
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

  async listar(perfil: Perfil): Promise<Multa[]> {
    if (perfil !== PERFIS.ADMINISTRADOR && perfil !== PERFIS.GESTOR_FROTA) {
      throw new AppError('Sem permissão para consultar multas', 403);
    }
    return perfil === PERFIS.GESTOR_FROTA ? multaModel.listar(undefined, true) : multaModel.listar();
  },
};
