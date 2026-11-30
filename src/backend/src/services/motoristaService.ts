import { createHmac } from 'node:crypto';
import type { Knex } from 'knex';
import { configConferenciaCnh } from '../config/conferenciaCnh';
import { db } from '../config/database';
import { env } from '../config/env';
import { cnhVencida, hojeCivil, normalizarCnh, validarEstruturaCnh } from '../constants/cnh';
import { dataCivilDoBanco, indicarCnh, mensagemCnhVencidaNoPeriodo, type IndicacaoCnh } from '../constants/situacaoCnh';
import { PERFIS, type Perfil } from '../constants/perfis';
import { UNIDADES } from '../constants/unidades';
import { AppError } from '../errors/AppError';
import { conferenciaCnhModel } from '../models/conferenciaCnhModel';
import { resumirConferencia, resumoSemConferencia, type ResumoConferenciaCnh } from './conferenciaCnhResumo';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { unidadeModel } from '../models/unidadeModel';
import {
  motoristaModel,
  type AlteracoesCnh,
  type MotoristaComNome,
  type MotoristaIdentificacao,
  type MotoristaResumo,
  type TipoMotorista,
  type UsuarioElegivel,
} from '../models/motoristaModel';
import type { AtualizarMotoristaInput, CriarMotoristaInput, ListarMotoristasFiltros } from '../validators/motoristaSchemas';

export interface AutorMotorista {
  id: number;
  perfil: Perfil;
}

export interface MotoristaGravado extends Omit<MotoristaComNome, 'numero_cnh'> {
  cnh_vencida: boolean;
  situacao_cnh: IndicacaoCnh;
}

export interface MotoristaDetalhe extends MotoristaComNome {
  cnh_vencida: boolean;
  versao_cnh: string;
  situacao_cnh: IndicacaoCnh;
}

/** Item da lista com a indicação cadastral calculada no backend (SCRUM-309). */
export interface MotoristaResumoComSituacao extends MotoristaResumo {
  situacao_cnh: IndicacaoCnh;
  impedimento_cnh_no_periodo?: string | null;
  /** Só com CONFERENCIA_CNH_ATIVA (SCRUM-310). */
  conferencia_cnh?: ResumoConferenciaCnh;
}

/** Indicação para quem tem o número integral em mãos (detalhe e gravação). */
function indicarComNumero(m: MotoristaComNome): IndicacaoCnh {
  return indicarCnh({
    numero_estrutural: validarEstruturaCnh(normalizarCnh(m.numero_cnh ?? '')) === null,
    categoria_cnh: m.categoria_cnh,
    validade_cnh: m.validade_cnh,
  });
}

const cnhDuplicada = () => new AppError('Já existe um motorista cadastrado com esta CNH', 409, 'CNH_DUPLICADA');
const usuarioJaMotorista = () => new AppError('Este usuário já possui cadastro de motorista', 409, 'MOTORISTA_JA_CADASTRADO');
const motoristaNaoEncontrado = () => new AppError('Motorista não encontrado', 404);
const usuarioNaoElegivel = () => new AppError('Selecione um usuário ativo com perfil de motorista', 422, 'USUARIO_NAO_ELEGIVEL');

const INDICES_CNH = ['uq_motoristas_numero_cnh_canonico', 'motoristas_numero_cnh_unique'];
const INDICE_USUARIO = 'uq_motoristas_usuario_id';

const TIPO_DO_PERFIL: Partial<Record<Perfil, TipoMotorista>> = {
  [PERFIS.MOTORISTA_FROTA]: 'FROTA',
  [PERFIS.MOTORISTA_SVO]: 'SVO',
};

export function tiposGerenciaveis(perfil: Perfil): TipoMotorista[] {
  if (perfil === PERFIS.ADMINISTRADOR) return ['FROTA', 'SVO'];
  if (perfil === PERFIS.GESTOR_FROTA) return ['FROTA'];
  if (perfil === PERFIS.GESTOR_SVO) return ['SVO'];
  return [];
}

export async function conferirAutor(autor: AutorMotorista, trx: Knex.Transaction): Promise<TipoMotorista[]> {
  const tipos = tiposGerenciaveis(autor.perfil);
  if (!tipos.length || !(await motoristaModel.travarAutorAtivo(autor.id, autor.perfil, trx))) {
    throw new AppError('Você não tem permissão para acessar este recurso', 403);
  }
  if (autor.perfil === PERFIS.GESTOR_SVO && !(await unidadeModel.estaAssociadoPorNome(UNIDADES.SVO, autor.id, trx, true))) {
    throw new AppError('Você não está associado à unidade SVO', 403);
  }
  return tipos;
}

async function resumirConferencias(linhas: { id: number; revisao_cnh: number }[]): Promise<Map<number, ResumoConferenciaCnh>> {
  const revisoes = new Map(linhas.map((l) => [l.id, l.revisao_cnh]));
  const ultimas = await conferenciaCnhModel.ultimasPorMotoristas([...revisoes.keys()]);
  return new Map(ultimas.map((c) => [c.motorista_id, resumirConferencia(c, revisoes.get(c.motorista_id) ?? 0)]));
}

function traduzirConflito(erro: unknown): never {
  if (erro && typeof erro === 'object' && 'code' in erro && erro.code === '23505') {
    const restricao = 'constraint' in erro ? String(erro.constraint) : '';
    if (restricao === INDICE_USUARIO) throw usuarioJaMotorista();
    if (INDICES_CNH.includes(restricao)) throw cnhDuplicada();
  }
  throw erro;
}

export function versaoCnh(motorista: MotoristaComNome): string {
  return createHmac('sha256', env.jwtSecret)
    .update(JSON.stringify(['motoristas.cnh.v1', motorista.id, motorista.numero_cnh, motorista.categoria_cnh, motorista.validade_cnh]))
    .digest('base64url');
}

/** Garante que a operação parte dos dados da CNH que o gestor viu (SCRUM-308; reaproveitado na 310). */
export function exigirVersaoCnh(atual: MotoristaComNome, versaoEsperada: string | undefined, operacao: string): void {
  if (versaoEsperada?.length !== 43 || Buffer.from(versaoEsperada, 'base64url').toString('base64url') !== versaoEsperada) {
    throw new AppError(`Informe a revisão da CNH obtida no detalhe antes de ${operacao}.`, 400, 'VERSAO_CNH_INVALIDA');
  }
  if (versaoEsperada !== versaoCnh(atual)) {
    throw new AppError(`Os dados da CNH foram alterados. Recarregue o cadastro antes de ${operacao}.`, 409, 'CNH_DESATUALIZADA');
  }
}

function respostaGravacao(motorista: MotoristaComNome): MotoristaGravado {
  const { numero_cnh: _numero, ...dados } = motorista;
  return { ...dados, cnh_vencida: cnhVencida(dados.validade_cnh), situacao_cnh: indicarComNumero(motorista) };
}

export const motoristaService = {
  async listar(filtros: ListarMotoristasFiltros): Promise<MotoristaResumoComSituacao[]> {
    const hoje = hojeCivil();
    const ultimoDia = filtros.fim_previsto && hojeCivil(new Date(filtros.fim_previsto));
    const linhas = ultimoDia ? await motoristaModel.listar(filtros, ultimoDia) : await motoristaModel.listar(filtros);
    const conferencias = configConferenciaCnh.ativa ? await resumirConferencias(linhas) : undefined;
    return linhas.map(({ numero_estrutural, cnh_cobre_periodo, ...motorista }) => ({
      ...motorista,
      ...(ultimoDia && {
        impedimento_cnh_no_periodo: cnh_cobre_periodo === true
          ? null : mensagemCnhVencidaNoPeriodo(dataCivilDoBanco(motorista.validade_cnh), ultimoDia),
      }),
      situacao_cnh: indicarCnh({
        numero_estrutural: Boolean(numero_estrutural),
        categoria_cnh: motorista.categoria_cnh,
        validade_cnh: motorista.validade_cnh,
      }, hoje),
      ...(conferencias && { conferencia_cnh: conferencias.get(motorista.id) ?? resumoSemConferencia() }),
    }));
  },

  async buscarPorUsuarioId(usuarioId: number): Promise<MotoristaIdentificacao | undefined> {
    return motoristaModel.buscarPorUsuarioId(usuarioId);
  },

  async listarUsuariosElegiveis(autor: AutorMotorista): Promise<UsuarioElegivel[]> {
    return db.transaction(async (trx) => {
      const tipos = await conferirAutor(autor, trx);
      return motoristaModel.listarUsuariosElegiveis(tipos, trx);
    });
  },

  async buscarDetalhe(id: number, autor: AutorMotorista): Promise<MotoristaDetalhe> {
    return db.transaction(async (trx) => {
      const tipos = await conferirAutor(autor, trx);
      const motorista = await motoristaModel.buscarDetalhe(id, tipos, trx);
      if (!motorista) throw motoristaNaoEncontrado();
      return {
        ...motorista,
        cnh_vencida: cnhVencida(motorista.validade_cnh),
        versao_cnh: versaoCnh(motorista),
        situacao_cnh: indicarComNumero(motorista),
      };
    });
  },

  async criar(dados: CriarMotoristaInput, autor: AutorMotorista): Promise<MotoristaGravado> {
    try {
      return await db.transaction(async (trx) => {
        const tipos = await conferirAutor(autor, trx);
        const usuario = await motoristaModel.travarUsuarioElegivel(dados.usuario_id, tipos, trx);
        const tipo = usuario ? TIPO_DO_PERFIL[usuario.perfil as Perfil] : undefined;
        if (!usuario || !tipo) throw usuarioNaoElegivel();
        const tipoCadastrado = await motoristaModel.tipoCadastradoParaUsuario(usuario.id, trx);
        if (tipoCadastrado && tipoCadastrado !== tipo) throw usuarioNaoElegivel();
        if (tipoCadastrado) throw usuarioJaMotorista();

        const numero = normalizarCnh(dados.numero_cnh);
        await motoristaModel.travarNumeroCnh(numero, trx);
        if (await motoristaModel.existeCnhCanonica(numero, trx)) throw cnhDuplicada();

        const novoId = await motoristaModel.criar(
          { ...dados, usuario_id: usuario.id, numero_cnh: numero, tipo_motorista: tipo },
          trx,
        );
        await auditoriaModel.registrar(
          { usuario_id: autor.id, acao: 'CADASTROU_MOTORISTA id=' + novoId + ' usuario_id=' + usuario.id, modulo: MODULOS_AUDITORIA.MOTORISTAS },
          trx,
        );
        const criado = await motoristaModel.buscarDetalhe(novoId, tipos, trx);
        if (!criado) throw new AppError('Falha ao recuperar o registro gravado', 500);
        return respostaGravacao(criado);
      });
    } catch (erro) {
      traduzirConflito(erro);
    }
  },

  async atualizar(id: number, dados: AtualizarMotoristaInput, autor: AutorMotorista, versaoEsperada: string | undefined): Promise<MotoristaGravado> {
    try {
      return await db.transaction(async (trx) => {
        const tipos = await conferirAutor(autor, trx);
        const atual = await motoristaModel.buscarDetalhe(id, tipos, trx, true);
        if (!atual) throw motoristaNaoEncontrado();
        exigirVersaoCnh(atual, versaoEsperada, 'editar');

        const alteracoes: AlteracoesCnh = {};
        if (dados.numero_cnh !== undefined) {
          const numero = normalizarCnh(dados.numero_cnh);
          if (numero !== normalizarCnh(atual.numero_cnh)) {
            await motoristaModel.travarNumeroCnh(numero, trx);
            if (await motoristaModel.existeCnhCanonica(numero, trx, id)) throw cnhDuplicada();
            alteracoes.numero_cnh = numero;
          }
        }
        if (dados.categoria_cnh !== undefined && dados.categoria_cnh !== atual.categoria_cnh) alteracoes.categoria_cnh = dados.categoria_cnh;
        if (dados.validade_cnh !== undefined && dados.validade_cnh !== atual.validade_cnh) alteracoes.validade_cnh = dados.validade_cnh;

        const campos = Object.keys(alteracoes);
        if (campos.length) {
          await motoristaModel.atualizarCnh(id, alteracoes, trx);
          await auditoriaModel.registrar(
            { usuario_id: autor.id, acao: 'ATUALIZOU_MOTORISTA id=' + id + ' campos=' + campos.join(','), modulo: MODULOS_AUDITORIA.MOTORISTAS },
            trx,
          );
        }
        return respostaGravacao({ ...atual, ...alteracoes, revisao_cnh: atual.revisao_cnh + (campos.length ? 1 : 0) });
      });
    } catch (erro) {
      traduzirConflito(erro);
    }
  },
};
