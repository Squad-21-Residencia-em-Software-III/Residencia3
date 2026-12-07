import { createHash } from 'node:crypto';
import type { Knex } from 'knex';
import { db } from '../config/database';
import { parametrosCapturaPeriodica } from '../config/capturaPeriodicaGps';
import { AppError } from '../errors/AppError';
import type { AmostraPercursoGps, BatchCapturaPeriodicaGpsInput } from '../validators/capturaPeriodicaGpsSchemas';
import { authService } from './authService';
import { carregarAutorizacao, permiteCapacidade } from './autorizacaoService';

type Operacao = BatchCapturaPeriodicaGpsInput['operacao'];
type Escopo = { viagem_frota_id: number } | { deslocamento_svo_id: number };
type Registro = { id: number; motorista_id: number; status: string; inicio: Date | null; fim: Date | null };
type AmostraRow = {
  sequencia: number;
  tipo: 'PONTO' | 'LACUNA';
  capturado_em: Date;
  latitude: number | null;
  longitude: number | null;
  precisao_metros: number | null;
  lacuna_inicio_em: Date | null;
  lacuna_fim_em: Date | null;
  lacuna_motivo: string | null;
};

const JANELA_OFFLINE_MS = 24 * 60 * 60 * 1000;
const OPERACOES = {
  ADMINISTRATIVA: {
    tabela: 'viagens_frota', capacidadeOperacao: 'ADM', statusAtivo: 'EM_ANDAMENTO',
    inicio: 'data_hora_efetiva_saida', fim: 'data_hora_efetiva_chegada',
  },
  SVO: {
    tabela: 'deslocamentos_svo', capacidadeOperacao: 'SVO', statusAtivo: 'EM_CURSO',
    inicio: 'data_hora_saida', fim: 'data_hora_conclusao',
  },
} as const;

function negado() {
  return new AppError('Operação indisponível para este motorista.', 403, 'GPS_ATOR_INDEVIDO');
}

function conflito(mensagem: string, codigo = 'GPS_CONFLITO_AMOSTRA') {
  return new AppError(mensagem, 409, codigo);
}

const inicioAmostra = (amostra: AmostraPercursoGps) => Date.parse(
  amostra.tipo === 'PONTO' ? amostra.capturadoEm : amostra.inicioEm
);
const fimAmostra = (amostra: AmostraPercursoGps) => Date.parse(
  amostra.tipo === 'PONTO' ? amostra.capturadoEm : amostra.fimEm
);

function dadosAmostra(amostra: AmostraPercursoGps): AmostraRow {
  const ponto = amostra.tipo === 'PONTO';
  return {
    sequencia: amostra.sequencia, tipo: amostra.tipo, capturado_em: new Date(fimAmostra(amostra)),
    latitude: ponto ? amostra.coordenadas.latitude : null,
    longitude: ponto ? amostra.coordenadas.longitude : null,
    precisao_metros: ponto ? amostra.precisaoMetros : null,
    lacuna_inicio_em: ponto ? null : new Date(amostra.inicioEm),
    lacuna_fim_em: ponto ? null : new Date(amostra.fimEm),
    lacuna_motivo: ponto ? null : amostra.motivo,
  };
}

const COLUNAS_AMOSTRA = [
  'sequencia', 'tipo', 'capturado_em', 'latitude', 'longitude', 'precisao_metros',
  'lacuna_inicio_em', 'lacuna_fim_em', 'lacuna_motivo',
] as const;

function identidadeAmostra(row: AmostraRow) {
  return COLUNAS_AMOSTRA.map((coluna) => row[coluna]);
}

async function carregarMotorista(trx: Knex.Transaction, token: string) {
  const sessao = await authService.sessaoDeCaptura(token, trx);
  const ator = await carregarAutorizacao(sessao.usuario.id, trx);
  const motorista = await trx('motoristas').where({ usuario_id: ator.id }).forShare()
    .first<{ id: number; tipo_motorista: string }>('id', 'tipo_motorista');
  if (!motorista || (motorista.tipo_motorista !== 'SVO' && motorista.tipo_motorista !== 'FROTA')) {
    throw negado();
  }
  const operacao: Operacao = motorista.tipo_motorista === 'SVO' ? 'SVO' : 'ADMINISTRATIVA';
  return { sessao, ator, motoristaId: motorista.id, operacao };
}

function consultarOperacoes(trx: Knex.Transaction, operacao: Operacao) {
  const contrato = OPERACOES[operacao];
  return trx<Registro>(contrato.tabela).select('id', 'motorista_id', 'status')
    .select({ inicio: contrato.inicio, fim: contrato.fim });
}

async function exigirEstrutura(trx: Knex.Transaction) {
  const { rows: [estrutura] } = await trx.raw(
    "SELECT to_regclass('public.lotes_percurso_gps') IS NOT NULL AS disponivel"
  );
  if (!estrutura.disponivel) throw new AppError('Ingestão de GPS indisponível.', 503, 'GPS_BANCO_INDISPONIVEL');
}

export async function consultarCapturaGps(token: string) {
  const parametros = parametrosCapturaPeriodica();
  return db.transaction(async (trx) => {
    const { sessao, ator, motoristaId: motorista_id, operacao } = await carregarMotorista(trx, token);
    const capacidadeOperacao = OPERACOES[operacao].capacidadeOperacao;
    const codigo = 'gps.consultar_captura';
    if (!ator.concessoes.some((c) => c.codigo === codigo && c.operacao === capacidadeOperacao && c.alcance === 'VINCULADO')) {
      throw negado();
    }
    await exigirEstrutura(trx);
    const ativos = await consultarOperacoes(trx, operacao)
      .where({ motorista_id, status: OPERACOES[operacao].statusAtivo })
      .whereNotNull(OPERACOES[operacao].inicio).limit(2);
    if (ativos.length > 1) throw conflito('Há mais de uma operação ativa.', 'GPS_OPERACAO_AMBIGUA');
    const ativa = ativos[0];
    if (!ativa) return null;
    if (!permiteCapacidade(ator, codigo, { operacao: capacidadeOperacao, vinculado: true })) throw negado();
    return {
      operacao, viagemId: ativa.id, iniciadaEm: ativa.inicio!.toISOString(), sessao: sessao.id,
      sessaoExpiraEm: new Date(sessao.expiraEm).toISOString(), parametros,
    };
  });
}

function validarTempos(amostras: AmostraPercursoGps[], registro: Registro, operacao: Operacao, agora: Date) {
  const inicio = registro.inicio?.getTime();
  const fim = registro.status === OPERACOES[operacao].statusAtivo ? agora.getTime() : registro.fim?.getTime();
  if (inicio === undefined || fim === undefined || fim < inicio) {
    throw conflito('A operação não possui período efetivo disponível.', 'GPS_OPERACAO_INDISPONIVEL');
  }

  let ultimoFim = inicio;
  for (const amostra of amostras) {
    const inicioGps = inicioAmostra(amostra);
    const fimGps = fimAmostra(amostra);
    if (inicioGps < inicio || fimGps > fim || fimGps > agora.getTime() || inicioGps < agora.getTime() - JANELA_OFFLINE_MS) {
      throw new AppError('Amostra fora do período da operação ou da janela de 24 horas.', 422, 'GPS_FORA_DO_PERIODO');
    }
    if (inicioGps < ultimoFim) {
      throw new AppError('Ordem temporal incompatível com a sequência do lote.', 422, 'GPS_ORDEM_INVALIDA');
    }
    ultimoFim = fimGps;
  }
}

async function validarVizinhos(
  trx: Knex.Transaction, escopo: Escopo, geracao: string, novas: AmostraRow[], agora: Date
) {
  if (novas.length === 0) return;
  const coluna = 'viagem_frota_id' in escopo ? 'viagem_frota_id' : 'deslocamento_svo_id';
  const id = 'viagem_frota_id' in escopo ? escopo.viagem_frota_id : escopo.deslocamento_svo_id;
  const payload = JSON.stringify(novas.map((row) => ({
    sequencia: row.sequencia,
    inicio: row.lacuna_inicio_em ?? row.capturado_em,
    fim: row.capturado_em, lacuna: row.tipo === 'LACUNA',
  })));
  // Cada busca de vizinho usa (escopo, geração, sequência), sem percorrer o intervalo inteiro entre IDs.
  const { rows: [resultado] } = await trx.raw(`
    WITH novas AS (
      SELECT * FROM jsonb_to_recordset(?::jsonb) AS n(sequencia int, inicio timestamptz, fim timestamptz, lacuna boolean)
    )
    SELECT EXISTS (
      SELECT FROM novas n
      LEFT JOIN LATERAL (
        SELECT capturado_em FROM pontos_percurso_gps
        WHERE ?? = ? AND geracao = ? AND sequencia < n.sequencia ORDER BY sequencia DESC LIMIT 1
      ) anterior ON TRUE
      LEFT JOIN LATERAL (
        SELECT coalesce(lacuna_inicio_em, capturado_em) AS inicio FROM pontos_percurso_gps
        WHERE ?? = ? AND geracao = ? AND sequencia > n.sequencia ORDER BY sequencia LIMIT 1
      ) posterior ON TRUE
      WHERE anterior.capturado_em > n.inicio OR posterior.inicio < n.fim
    ) OR EXISTS (
      SELECT FROM novas n JOIN pontos_percurso_gps p ON p.?? = ?
      WHERE p.capturado_em BETWEEN ? AND ?
        AND ((n.lacuna AND p.tipo = 'PONTO' AND p.capturado_em > n.inicio AND p.capturado_em < n.fim)
          OR (p.tipo = 'LACUNA' AND p.lacuna_inicio_em < n.fim AND p.lacuna_fim_em > n.inicio))
    ) AS conflito
  `, [payload, coluna, id, geracao, coluna, id, geracao, coluna, id,
    new Date(agora.getTime() - JANELA_OFFLINE_MS), agora]);
  if (resultado.conflito) throw conflito('Amostra em conflito com a sequência ou com uma lacuna existente.');
}

export async function ingerirLotePercursoGps(lote: BatchCapturaPeriodicaGpsInput, token: string) {
  parametrosCapturaPeriodica();
  const escopo: Escopo = lote.operacao === 'ADMINISTRATIVA'
    ? { viagem_frota_id: lote.viagemId } : { deslocamento_svo_id: lote.viagemId };
  const amostras = [...lote.amostras].sort((a, b) => a.sequencia - b.sequencia);
  const dados = amostras.map(dadosAmostra);
  const hash = createHash('sha256')
    .update(JSON.stringify([lote.sessao, lote.geracao, dados.map(identidadeAmostra)])).digest();

  return db.transaction(async (trx) => {
    const { sessao, ator, motoristaId, operacao } = await carregarMotorista(trx, token);
    const codigo = 'gps.sincronizar_posicoes';
    const capacidadeOperacao = OPERACOES[operacao].capacidadeOperacao;
    if (lote.sessao !== sessao.id || lote.operacao !== operacao ||
        !ator.concessoes.some((c) => c.codigo === codigo && c.operacao === capacidadeOperacao && c.alcance === 'VINCULADO')) {
      throw negado();
    }
    // A mesma trava cobre transições, batches simultâneos e reconciliação de sequências.
    const registro = await consultarOperacoes(trx, operacao)
      .where({ id: lote.viagemId, motorista_id: motoristaId }).forUpdate().first();
    if (!registro || !permiteCapacidade(ator, codigo, { operacao: capacidadeOperacao, vinculado: true })) {
      throw negado();
    }
    await exigirEstrutura(trx);
    const { rows: [{ agora }] } = await trx.raw<{ rows: [{ agora: Date }] }>('SELECT clock_timestamp() AS agora');
    if (sessao.expiraEm <= agora.getTime()) throw new AppError('Sessão expirada.', 401);

    const lotes = () => trx('lotes_percurso_gps');
    const existente = await lotes().where({ ...escopo, chave: lote.chaveLote }).first(
      'motorista_id', 'hash_conteudo', 'recebido_em'
    );
    if (existente) {
      if (existente.motorista_id !== sessao.usuario.id || !hash.equals(existente.hash_conteudo)) {
        throw conflito('A chave do lote já está associada a outro conteúdo.', 'GPS_CONFLITO_LOTE');
      }
      return {
        duplicado: true, chaveLote: lote.chaveLote, recebidoEm: existente.recebido_em.toISOString(),
        pontosAceitos: 0, lacunasAceitas: 0,
      };
    }

    validarTempos(amostras, registro, lote.operacao, agora);
    const salvas = await trx('pontos_percurso_gps').select<AmostraRow[]>(...COLUNAS_AMOSTRA)
      .where({ ...escopo, geracao: lote.geracao }).whereIn('sequencia', dados.map((row) => row.sequencia));
    const porSequencia = new Map(salvas.map((row) => [row.sequencia, row]));
    const novas = dados.filter((row) => {
      const anterior = porSequencia.get(row.sequencia);
      if (!anterior) return true;
      if (JSON.stringify(identidadeAmostra(anterior)) !== JSON.stringify(identidadeAmostra(row))) {
        throw conflito('Sequência já persistida com outro conteúdo.');
      }
      return false;
    });
    await validarVizinhos(trx, escopo, lote.geracao, novas, agora);
    const [gravado] = await lotes().insert({
      ...escopo, chave: lote.chaveLote, motorista_id: sessao.usuario.id, hash_conteudo: hash,
    }).returning(['id', 'recebido_em']);
    if (novas.length > 0) {
      await trx('pontos_percurso_gps').insert(novas.map((row) => ({
        ...escopo, ...row, operacao: lote.operacao, lote_id: gravado.id, geracao: lote.geracao,
      })));
    }
    const pontosAceitos = novas.filter((row) => row.tipo === 'PONTO').length;
    return {
      duplicado: false, chaveLote: lote.chaveLote, recebidoEm: gravado.recebido_em.toISOString(),
      pontosAceitos, lacunasAceitas: novas.length - pontosAceitos,
    };
  });
}
