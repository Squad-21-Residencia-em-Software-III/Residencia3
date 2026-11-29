import type { Knex } from 'knex';
import { db } from '../config/database';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { motoristaModel } from '../models/motoristaModel';
import {
  multaModel,
  type HistoricoVinculo,
  type Multa,
  type TipoDecisaoVinculo,
} from '../models/multaModel';
import { viagemModel } from '../models/viagemModel';
import type {
  AtualizarMultaInput,
  ConsultaCandidatosInput,
  CriarMultaInput,
  DecidirVinculoInput,
  EvidenciaVinculoInput,
} from '../validators/multaSchemas';
import { PERFIS, type Perfil } from '../constants/perfis';
import {
  classificarInstante,
  FUSO_CIVIL,
  montarSugestao,
  type SugestaoMotoristas,
} from './sugestaoMotoristaMulta';

type Conexao = Knex | Knex.Transaction;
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

async function garantirVeiculoExiste(veiculoId: number): Promise<void> {
  const veiculo = await db('veiculos').where({ id: veiculoId }).first();

  if (!veiculo) {
    throw new AppError('Veículo não encontrado', 404);
  }
}

async function garantirMotoristaExiste(motoristaId: number): Promise<void> {
  const motorista = await motoristaModel.buscarPorId(motoristaId);

  if (!motorista) {
    throw new AppError('Motorista não encontrado', 404);
  }
}

/**
 * Escopo da matriz de acesso, revalidado no servidor: o Administrador acessa as duas frotas, o
 * Gestor de Frota só a administrativa e nenhum outro perfil (inclusive Gestor SVO) acessa multas.
 * Devolve o modo (origem dos deslocamentos) conforme a frota do veículo.
 */
async function modoPermitido(veiculoId: number, perfil: Perfil, conexao: Conexao = db): Promise<ModoFrota> {
  if (perfil !== PERFIS.ADMINISTRADOR && perfil !== PERFIS.GESTOR_FROTA) {
    throw new AppError('Acesso não autorizado', 403);
  }

  const veiculo = await conexao('veiculos').where({ id: veiculoId }).first('tipo_frota');
  if (!veiculo) {
    throw new AppError('Veículo não encontrado', 404);
  }
  if (perfil === PERFIS.GESTOR_FROTA && veiculo.tipo_frota !== 'ADMINISTRATIVA') {
    throw new AppError('Acesso não autorizado a veículo SVO', 403);
  }

  return veiculo.tipo_frota === 'SVO' ? 'SVO' : 'ADMINISTRATIVA';
}

async function sugerirPorInstante(
  veiculoId: number,
  instante: Date,
  modo: ModoFrota,
  conexao: Conexao = db
): Promise<SugestaoMotoristas> {
  const [janelas, planejadas] = await Promise.all([
    viagemModel.buscarJanelasRealizadas(veiculoId, instante, modo, conexao as Knex),
    viagemModel.contarSomentePlanejadas(veiculoId, instante, modo, conexao as Knex),
  ]);

  return montarSugestao(janelas, instante, planejadas);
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

/**
 * Revalida, na gravação, a evidência e a justificativa da decisão. Não confia no que a tela
 * mostrou: recalcula os candidatos no escopo do perfil para o horário da infração.
 */
async function validarDecisao(
  multa: { veiculo_id: number; instante_infracao: Date },
  tipo: TipoDecisaoVinculo,
  novoMotoristaId: number | null,
  evidencia: EvidenciaVinculoInput,
  perfil: Perfil,
  trx: Knex.Transaction
): Promise<string | null> {
  const modo = await modoPermitido(multa.veiculo_id, perfil, trx);
  const motivo = motivoNormalizado(evidencia.motivo);
  const manual = evidencia.origem_evidencia === 'MANUAL';

  if (!manual) {
    const sugestao = await sugerirPorInstante(multa.veiculo_id, multa.instante_infracao, modo, trx);
    const candidato = sugestao.candidatos.find(
      (c) =>
        c.motorista_id === novoMotoristaId &&
        c.evidencias.some(
          (e) => e.origem === evidencia.origem_evidencia && e.registro_id === evidencia.evidencia_id
        )
    );
    if (!candidato) {
      throw new AppError(
        'A evidência informada não confirma este motorista para o horário e o veículo da multa. ' +
          'Atualize a sugestão ou registre a decisão como manual, com o motivo.',
        422,
        'EVIDENCIA_NAO_CONFIRMA'
      );
    }
    if (candidato.confianca === 'JANELA_INCOMPLETA' && !motivo) {
      throw new AppError(
        'O deslocamento não tem encerramento registrado. Informe o motivo da decisão.',
        422,
        'MOTIVO_OBRIGATORIO'
      );
    }
  }

  if ((manual || tipo === 'CORRECAO' || tipo === 'REMOCAO') && !motivo) {
    throw new AppError(
      'Informe o motivo da decisão (obrigatório para correção, remoção ou decisão sem evidência do sistema).',
      422,
      'MOTIVO_OBRIGATORIO'
    );
  }

  return motivo;
}

export const multaService = {
  /**
   * BL25/RN17 - Sugere motoristas pelos deslocamentos efetivamente realizados do veículo no
   * horário da infração. Somente leitura: não vincula nem atribui responsabilidade.
   */
  async sugerirMotoristas(
    consulta: ConsultaCandidatosInput,
    perfil: Perfil
  ): Promise<SugestaoMotoristasMulta> {
    const tipoInstante = classificarInstante(consulta.data_infracao);
    if (!tipoInstante) {
      throw new AppError('Data e hora da infração inválidas', 400);
    }

    const modo = await modoPermitido(consulta.veiculo_id, perfil);
    const instante = await viagemModel.normalizarInstante(consulta.data_infracao, tipoInstante);
    const sugestao = await sugerirPorInstante(consulta.veiculo_id, instante, modo);

    return {
      veiculo_id: consulta.veiculo_id,
      modo,
      instante_consultado: instante.toISOString(),
      fuso: FUSO_CIVIL,
      ...sugestao,
      decisao_humana_obrigatoria: true,
    };
  },

  async criar(dados: CriarMultaInput, autorId: number, perfil: Perfil): Promise<Multa> {
    const { vinculo, ...dadosMulta } = dados;
    await garantirVeiculoExiste(dadosMulta.veiculo_id);

    if (dadosMulta.motorista_id !== undefined && dadosMulta.motorista_id !== null) {
      await garantirMotoristaExiste(dadosMulta.motorista_id);
    }

    return db.transaction(async (trx) => {
      // O motorista só entra pela decisão auditada, na mesma transação do registro da multa.
      const multa = await multaModel.cadastrar({ ...dadosMulta, motorista_id: null }, trx);
      let resultado = multa;

      if (dadosMulta.motorista_id != null && vinculo) {
        const lida = await multaModel.buscarParaDecisaoVinculo(multa.id, trx);
        if (!lida) throw new AppError('Multa não encontrada', 404);

        const motivo = await validarDecisao(
          lida,
          'VINCULO',
          dadosMulta.motorista_id,
          vinculo,
          perfil,
          trx
        );
        const vinculada = await multaModel.aplicarVinculo(multa.id, dadosMulta.motorista_id, lida.versao_vinculo, trx);
        if (!vinculada) throw new AppError('Erro ao vincular motorista', 500);

        await multaModel.registrarHistoricoVinculo(
          {
            multa_id: multa.id,
            motorista_anterior_id: null,
            motorista_novo_id: dadosMulta.motorista_id,
            tipo_decisao: 'VINCULO',
            origem_evidencia: vinculo.origem_evidencia,
            evidencia_id: vinculo.evidencia_id ?? null,
            motivo,
            // A multa nasce na versão 1; a primeira decisão de vínculo a leva para a versão 2.
            versao_anterior: lida.versao_vinculo,
            versao_nova: lida.versao_vinculo + 1,
            autor_id: autorId,
          },
          trx
        );
        resultado = vinculada;
      }

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `Multa ${multa.id} cadastrada`,
          modulo: MODULOS_AUDITORIA.MULTAS,
        },
        trx
      );

      return resultado;
    });
  },

  async atualizar(id: number, dados: AtualizarMultaInput, autorId: number): Promise<Multa> {
    const multaExistente = await multaModel.buscarPorId(id);
    if (!multaExistente) {
      throw new AppError('Multa não encontrada', 404);
    }

    if (dados.veiculo_id) {
      await garantirVeiculoExiste(dados.veiculo_id);
    }

    // O vínculo não muda por aqui: toda alteração passa pela decisão auditada (histórico e motivo).
    const { motorista_id: motoristaInformado, ...demaisDados } = dados;
    if (
      motoristaInformado !== undefined &&
      (motoristaInformado ?? null) !== (multaExistente.motorista_id ?? null)
    ) {
      throw new AppError(
        'O vínculo com o motorista só pode ser alterado pela decisão auditada do vínculo, com o motivo.',
        409,
        'VINCULO_EXIGE_DECISAO'
      );
    }

    if (Object.keys(demaisDados).length === 0) {
      return multaExistente;
    }

    return db.transaction(async (trx) => {
      const atualizada = await multaModel.atualizar(id, demaisDados, trx);
      if (!atualizada) {
        throw new AppError('Erro ao atualizar multa', 500);
      }

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `Multa ${id} atualizada`,
          modulo: MODULOS_AUDITORIA.MULTAS,
        },
        trx
      );

      return atualizada;
    });
  },

  /**
   * Grava, corrige ou remove o vínculo com o motorista após confirmação explícita. Em uma
   * transação: bloqueia a linha, confere a versão que o gestor viu, revalida escopo e evidência e
   * registra autor, data, vínculo anterior/novo e motivo no histórico.
   */
  async decidirVinculo(
    id: number,
    dados: DecidirVinculoInput,
    autorId: number,
    perfil: Perfil
  ): Promise<Multa> {
    if (dados.motorista_id !== null) {
      await garantirMotoristaExiste(dados.motorista_id);
    }

    return db.transaction(async (trx) => {
      const multa = await multaModel.buscarParaDecisaoVinculo(id, trx);
      if (!multa) {
        throw new AppError('Multa não encontrada', 404);
      }

      // Escopo antes de qualquer outra informação sobre a multa: ID de outra frota é barrado.
      await modoPermitido(multa.veiculo_id, perfil, trx);

      if (multa.versao_vinculo !== dados.versao_vinculo) {
        throw new AppError(
          'Outro gestor já decidiu o vínculo desta multa. Recarregue e revise antes de decidir novamente.',
          409,
          'VINCULO_DESATUALIZADO',
          { versao_atual: multa.versao_vinculo, motorista_id_atual: multa.motorista_id }
        );
      }

      const anterior = multa.motorista_id ?? null;
      const novo = dados.motorista_id;
      if (anterior !== null && anterior === novo) {
        throw new AppError('Este motorista já está vinculado à multa', 409, 'VINCULO_SEM_ALTERACAO');
      }

      const tipo = tipoDaDecisao(anterior, novo);
      const motivo = await validarDecisao(multa, tipo, novo, dados, perfil, trx);

      const atualizada = await multaModel.aplicarVinculo(id, novo, dados.versao_vinculo, trx);
      if (!atualizada) {
        // Defesa extra: a linha estava bloqueada, mas a condição de versão é a garantia final.
        throw new AppError(
          'Outro gestor já decidiu o vínculo desta multa. Recarregue e revise antes de decidir novamente.',
          409,
          'VINCULO_DESATUALIZADO'
        );
      }

      await multaModel.registrarHistoricoVinculo(
        {
          multa_id: id,
          motorista_anterior_id: anterior,
          motorista_novo_id: novo,
          tipo_decisao: tipo,
          origem_evidencia: dados.origem_evidencia,
          evidencia_id: dados.evidencia_id ?? null,
          motivo,
          versao_anterior: dados.versao_vinculo,
          versao_nova: dados.versao_vinculo + 1,
          autor_id: autorId,
        },
        trx
      );

      await auditoriaModel.registrar(
        {
          usuario_id: autorId,
          acao: `Multa ${id}: decisão de vínculo (${tipo})`,
          modulo: MODULOS_AUDITORIA.MULTAS,
        },
        trx
      );

      return atualizada;
    });
  },

  async listarHistoricoVinculo(id: number): Promise<HistoricoVinculo[]> {
    const multa = await multaModel.buscarPorId(id);
    if (!multa) {
      throw new AppError('Multa não encontrada', 404);
    }
    return multaModel.listarHistoricoVinculo(id);
  },

  async excluir(id: number, autorId: number): Promise<void> {
    const multaExistente = await multaModel.buscarPorId(id);
    if (!multaExistente) {
      throw new AppError('Multa não encontrada', 404);
    }

    if (await multaModel.possuiHistoricoVinculo(id)) {
      throw new AppError(
        'A multa possui histórico de decisão de vínculo e não pode ser excluída, para preservar a auditoria.',
        409,
        'MULTA_COM_HISTORICO'
      );
    }

    await db.transaction(async (trx) => {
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

  async listar(perfil?: Perfil): Promise<Multa[]> {
    return perfil === PERFIS.GESTOR_FROTA ? multaModel.listar(undefined, true) : multaModel.listar();
  },
};
