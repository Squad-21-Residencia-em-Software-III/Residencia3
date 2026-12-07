import type { Knex } from 'knex';
import { db } from '../config/database';
import { configMotoristas } from '../config/motoristas';
import { LIMITE_HISTORICO_CONFERENCIAS } from '../constants/conferenciaCnh';
import { normalizarCnh, validarEstruturaCnh } from '../constants/cnh';
import { estadoConferencia, type EstadoConferenciaCnh } from '../constants/conferenciaCnh';
import { indicarCnh, type IndicacaoCnh } from '../constants/situacaoCnh';
import { AppError } from '../errors/AppError';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { conferenciaCnhModel, type ConferenciaCnhGravada, type ConferenciaPorChave } from '../models/conferenciaCnhModel';
import { motoristaModel, type MotoristaComNome, type TipoMotorista } from '../models/motoristaModel';
import type { RegistrarConferenciaInput } from '../validators/conferenciaCnhSchemas';
import { conferirAutor, exigirVersaoCnh, versaoCnh, type AutorMotorista } from './motoristaService';

export interface ConferenciaCnhItem extends ConferenciaCnhGravada {
  /** false quando a CNH foi editada depois desta conferência. */
  aplicavel: boolean;
  /** true na conferência que define o estado atual (regra em conferenciaCnhModel.ultimasPorMotoristas). */
  prevalente: boolean;
}

export interface HistoricoConferenciasCnh {
  motorista: {
    id: number;
    nome: string;
    tipo_motorista: TipoMotorista;
    situacao_cnh: IndicacaoCnh;
    versao_cnh: string;
    revisao_cnh: number;
    /** Dia civil em que a revisão atual começou; null na revisão 1. Observações anteriores são recusadas. */
    cnh_revisada_em: string | null;
  };
  estado: EstadoConferenciaCnh;
  /** Até LIMITE_HISTORICO_CONFERENCIAS registros, mais recente primeiro; total_registros informa o recorte. */
  historico: ConferenciaCnhItem[];
  total_registros: number;
  limite_historico: number;
}

export interface ResultadoRegistroConferencia {
  conferencia: ConferenciaCnhItem;
  /** true quando a chave já tinha sido gravada (retry): nada novo foi inserido. */
  repetida: boolean;
}

// Fora do escopo do autor a resposta é a mesma de um id inexistente: não revela que o motorista existe.
const motoristaNaoEncontrado = () => new AppError('Motorista não encontrado', 404);
const conflitoIdempotencia = () =>
  new AppError('Esta chave de envio já foi usada para outra conferência. Recarregue e envie novamente.', 409, 'IDEMPOTENCIA_CONFLITO');

function item(c: ConferenciaCnhGravada, revisaoAtual: number, prevalenteId?: number): ConferenciaCnhItem {
  return { ...c, aplicavel: c.revisao_cnh === revisaoAtual, prevalente: c.id === prevalenteId };
}

/**
 * CONFERE afirma que número, categoria e validade foram comparados com o cadastro. Essa comparação só é
 * possível pela leitura protegida da 308 (GET /motoristas/:id); sem ela, não há confirmação positiva às cegas.
 */
function exigirLeituraCadastral(dados: RegistrarConferenciaInput): void {
  if (dados.resultado === 'CONFERE' && !configMotoristas.escritaAtiva) {
    throw new AppError(
      'Os dados cadastrais da CNH não estão disponíveis para comparação. Registre um resultado não positivo ou aguarde a liberação da consulta do cadastro.',
      422,
      'CONFERENCIA_SEM_DADOS_CADASTRAIS',
    );
  }
}

/** A conferência fica ligada à revisão atual; uma observação anterior ao início dela é de outra revisão. */
function exigirObservacaoDaRevisaoAtual(motorista: MotoristaComNome, dados: RegistrarConferenciaInput): void {
  if (motorista.cnh_revisada_em && dados.data_conferencia < motorista.cnh_revisada_em) {
    const [ano, mes, dia] = motorista.cnh_revisada_em.split('-');
    throw new AppError(
      `A CNH foi alterada no cadastro em ${dia}/${mes}/${ano}. Uma observação anterior não vale para os dados atuais: faça uma nova conferência.`,
      422,
      'CONFERENCIA_ANTERIOR_A_REVISAO',
    );
  }
}

function mesmoEnvio(existente: ConferenciaPorChave, motoristaId: number, autorId: number, dados: RegistrarConferenciaInput): boolean {
  return (
    Number(existente.motorista_id) === motoristaId &&
    Number(existente.autor_id) === autorId &&
    existente.fonte === dados.fonte &&
    existente.resultado === dados.resultado &&
    existente.data_conferencia === dados.data_conferencia &&
    (existente.justificativa ?? null) === (dados.justificativa ?? null)
  );
}

async function motoristaNoEscopo(id: number, autor: AutorMotorista, trx: Knex.Transaction, travar: boolean): Promise<MotoristaComNome> {
  const tipos = await conferirAutor(autor, trx, travar ? 'motoristas.registrar_conferencia' : 'motoristas.consultar_conferencias', travar);
  const motorista = await motoristaModel.buscarDetalhe(id, tipos, trx, travar);
  if (!motorista) throw motoristaNaoEncontrado();
  return motorista;
}

function semChave(c: ConferenciaPorChave): ConferenciaCnhGravada {
  const { chave_idempotencia: _chave, ...conferencia } = c;
  return { ...conferencia, id: Number(conferencia.id) };
}

function repeticao(
  existente: ConferenciaPorChave,
  motorista: MotoristaComNome,
  autor: AutorMotorista,
  dados: RegistrarConferenciaInput,
): ResultadoRegistroConferencia {
  if (!mesmoEnvio(existente, motorista.id, autor.id, dados)) throw conflitoIdempotencia();
  return { conferencia: item(semChave(existente), motorista.revisao_cnh), repetida: true };
}

function violouChave(erro: unknown): boolean {
  return Boolean(
    erro && typeof erro === 'object' && 'code' in erro && erro.code === '23505' &&
    'constraint' in erro && erro.constraint === 'uq_conferencias_cnh_chave',
  );
}

export const conferenciaCnhService = {
  async listar(motoristaId: number, autor: AutorMotorista): Promise<HistoricoConferenciasCnh> {
    return db.transaction(async (trx) => {
      const motorista = await motoristaNoEscopo(motoristaId, autor, trx, false);
      const historico = (await conferenciaCnhModel.listarPorMotorista(motorista.id, trx)).map((c) => ({ ...c, id: Number(c.id) }));
      const [prevalente] = await conferenciaCnhModel.ultimasPorMotoristas([motorista.id], trx);
      const total = await conferenciaCnhModel.contarPorMotorista(motorista.id, trx);
      return {
        motorista: {
          id: motorista.id,
          nome: motorista.nome,
          tipo_motorista: motorista.tipo_motorista,
          situacao_cnh: indicarCnh({
            numero_estrutural: validarEstruturaCnh(normalizarCnh(motorista.numero_cnh ?? '')) === null,
            categoria_cnh: motorista.categoria_cnh,
            validade_cnh: motorista.validade_cnh,
          }),
          versao_cnh: versaoCnh(motorista),
          revisao_cnh: motorista.revisao_cnh,
          cnh_revisada_em: motorista.cnh_revisada_em,
        },
        estado: estadoConferencia(prevalente, motorista.revisao_cnh),
        historico: historico.map((c) => item(c, motorista.revisao_cnh, prevalente && Number(prevalente.id))),
        total_registros: total,
        limite_historico: LIMITE_HISTORICO_CONFERENCIAS,
      };
    });
  },

  /**
   * Grava uma conferência manual numa única transação com a auditoria. O motorista fica travado
   * (FOR UPDATE) até o fim, serializando conferências e edições da CNH. A chave de idempotência
   * permite repetir o envio após falha de rede sem duplicar o histórico.
   */
  async registrar(
    motoristaId: number,
    dados: RegistrarConferenciaInput,
    autor: AutorMotorista,
    versaoEsperada: string | undefined,
    chave: string,
  ): Promise<ResultadoRegistroConferencia> {
    try {
      return await db.transaction(async (trx) => {
        const motorista = await motoristaNoEscopo(motoristaId, autor, trx, true);

        // Antes da versão: um retry depois de uma edição da CNH devolve o registro original.
        const existente = await conferenciaCnhModel.buscarPorChave(chave, trx);
        if (existente) return repeticao(existente, motorista, autor, dados);

        exigirVersaoCnh(motorista, versaoEsperada, 'registrar a conferência');
        exigirLeituraCadastral(dados);
        exigirObservacaoDaRevisaoAtual(motorista, dados);

        const id = await conferenciaCnhModel.inserir(
          {
            motorista_id: motorista.id,
            revisao_cnh: motorista.revisao_cnh,
            fonte: dados.fonte,
            resultado: dados.resultado,
            data_conferencia: dados.data_conferencia,
            autor_id: autor.id,
            justificativa: dados.justificativa ?? null,
            chave_idempotencia: chave,
          },
          trx,
        );
        // A justificativa não entra na auditoria: fica só no histórico, com acesso restrito.
        await auditoriaModel.registrar(
          {
            usuario_id: autor.id,
            acao: `CONFERIU_CNH motorista=${motorista.id} conferencia=${id} fonte=${dados.fonte} resultado=${dados.resultado}`,
            modulo: MODULOS_AUDITORIA.MOTORISTAS,
          },
          trx,
        );
        const gravada = await conferenciaCnhModel.buscarPorChave(chave, trx);
        if (!gravada) throw new AppError('Falha ao recuperar a conferência gravada', 500);
        return { conferencia: item(semChave(gravada), motorista.revisao_cnh), repetida: false };
      });
    } catch (erro) {
      if (!violouChave(erro)) throw erro;
      // Dois envios simultâneos com a mesma chave: o perdedor relê o que o vencedor gravou.
      return db.transaction(async (trx) => {
        const motorista = await motoristaNoEscopo(motoristaId, autor, trx, false);
        const existente = await conferenciaCnhModel.buscarPorChave(chave, trx);
        if (!existente) throw conflitoIdempotencia();
        return repeticao(existente, motorista, autor, dados);
      });
    }
  },
};
