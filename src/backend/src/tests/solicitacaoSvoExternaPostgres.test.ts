import { acompanhamentoExternoSvoModel } from '../models/acompanhamentoExternoSvoModel';
import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import knex, { type Knex } from 'knex';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../app';
import { ipKeyGenerator } from 'express-rate-limit';
import { limitarTentativasAcompanhamentoExterno } from '../routes/acompanhamentoExternoSvoRoutes';
import { db } from '../config/database';
import { env } from '../config/env';
import { carregarRecursosOperacionais } from '../config/recursosOperacionais';
import { configNotificacoes } from '../config/notificacoes';
import { acompanhamentoExternoSvoService, calcularDigestCredencialExterna } from '../services/acompanhamentoExternoSvoService';
import { EVENTO_SVO_S1, notificacaoSvoService } from '../services/notificacaoSvoService';
import { solicitacaoSvoExternaService } from '../services/solicitacaoSvoExternaService';
import { solicitacaoSvoExternaSchema } from '../validators/solicitacaoSvoExternaSchemas';
import { usarBancoComExclusividade } from './exclusividadeNoBanco';

// SCRUM-264 de ponta a ponta por HTTP e PostgreSQL: criação pública, transação, idempotência, concorrência,
// rollback, resposta perdida e compatibilidade REAL com a SCRUM-266 (credencial, recuperação e consulta pública).
// A aplicação usa a role restrita POSTGRES_APP_USER (provado por current_user); fixtures e verificações de
// privilégio usam outra conexão, administrativa. Só roda num banco descartável explicitamente identificado, depois de
// `npm run migrate`. Todos os dados são sintéticos.
const habilitado = process.env.ENDPOINT_PUBLICO_SVO_POSTGRES_TESTS === '1';
const nonce = () => randomBytes(4).toString('hex');
const URL_EXTERNA = '/api/solicitacoes-svo/externas';

interface Conta { id: number; token: string }

async function conta(admin: Knex, perfil: 'ADMINISTRADOR' | 'GESTOR_SVO' | 'SOLICITANTE' | 'MOTORISTA_SVO' | 'INTEGRANTE_SVO', ativo = true): Promise<Conta> {
  const chave = nonce();
  const [u] = await admin('usuarios').insert({
    nome: `Teste ${chave}`, email: `${chave}@testes.invalid`, senha: 'hash-de-teste', perfil, ativo,
    tipo_usuario: perfil === 'MOTORISTA_SVO' ? 'MOTORISTA' : perfil,
  }).returning('*');
  if (perfil === 'GESTOR_SVO') {
    const unidade = await admin('unidades').where({ nome: 'SVO' }).first('id');
    await admin('gestores_unidades').insert({ unidade_id: unidade.id, usuario_id: u.id });
  }
  const agora = Math.floor(Date.now() / 1000);
  const token = jwt.sign({ typ: 'access', perfil, sv: u.versao_sessao, sessao_exp: agora + 3600 }, env.jwtSecret, {
    algorithm: 'HS256', issuer: 'fsph-frotas-api', audience: 'fsph-frotas-web', subject: String(u.id), expiresIn: 1800,
  });
  return { id: u.id, token: `Bearer ${token}` };
}

const corpo = (extra: Record<string, unknown> = {}) => ({
  tipo_solicitante: 'PESSOA_FISICA',
  nome_solicitante: 'Nome Sentinela Sintetico',
  telefone_solicitante: '(79) 99999-0000',
  email_solicitante: 'sentinela@example.com',
  cpf_solicitante: '529.982.247-25',
  nome_falecido: 'Falecido Sintetico',
  local_ocorrencia: 'Rua Ficticia dos Testes',
  numero_imovel: '10',
  descricao_ocorrencia: 'Descricao sintetica da ocorrencia.',
  data_hora_ocorrencia: '2026-01-10T10:00:00-03:00',
  ciencia_aviso_privacidade: true,
  versao_aviso_privacidade: '2026-11-v1',
  ...extra,
});

const tentativa = () => ({ chave: `tentativa-${nonce()}${nonce()}`, prova: `${nonce()}${nonce()}`.repeat(4) });

const enviar = (dados: unknown, t: { chave: string; prova: string }) =>
  request(app).post(URL_EXTERNA).set({ 'Idempotency-Key': t.chave, 'X-Prova-Tentativa': t.prova }).send(dados as object);

const contarExternas = async (): Promise<number> =>
  Number((await db('solicitacoes_svo').where({ canal_origem: 'EXTERNA' }).count({ total: '*' }).first())?.total ?? 0);
const contarAuditoriasExternas = async (): Promise<number> =>
  Number((await db('auditorias').where('acao', 'like', 'CRIOU_SOLICITACAO_SVO_EXTERNA%').count({ total: '*' }).first())?.total ?? 0);
const solicitacaoPorProtocolo = (protocolo: string) => db('solicitacoes_svo').where({ protocolo }).first();

// Mesma regra de quem recebe o S1: administradores ativos e gestores SVO ativos associados à unidade SVO
async function audienciaEsperada(): Promise<number[]> {
  return db('usuarios as u')
    .leftJoin('gestores_unidades as gu', 'gu.usuario_id', 'u.id')
    .leftJoin('unidades as un', function () { this.on('un.id', '=', 'gu.unidade_id').andOnVal('un.nome', '=', 'SVO'); })
    .where('u.ativo', true)
    .andWhere(function () {
      this.where('u.perfil', 'ADMINISTRADOR').orWhere(function () { this.where('u.perfil', 'GESTOR_SVO').whereNotNull('un.id'); });
    })
    .distinct().orderBy('u.id').pluck('u.id');
}

const avisosS1 = (id: number) =>
  db('notificacoes').where({ referencia_tipo: 'SOLICITACAO_SVO', referencia_id: id, tipo: EVENTO_SVO_S1 }).orderBy('usuario_id');

describe.skipIf(!habilitado)('Solicitação SVO externa em PostgreSQL descartável (SCRUM-264)', () => {
  let administrador: Conta, gestorSvo: Conta;
  let administradorInativo: Conta, solicitante: Conta;
  let admin: Knex;
  const criadas: number[] = [];
  usarBancoComExclusividade();

  beforeAll(async () => {
    if (process.env.POSTGRES_HOST !== '127.0.0.1' || process.env.POSTGRES_DB !== 'frotas_teste') {
      throw new Error('A suíte exige PostgreSQL descartável em 127.0.0.1/frotas_teste');
    }
    if (!process.env.POSTGRES_APP_USER) {
      throw new Error('A suíte exige POSTGRES_APP_USER: a aplicação precisa rodar com a role restrita (npm run db:provisionar-app-user)');
    }
    admin = knex({
      client: 'pg',
      pool: { min: 0, max: 1 },
      connection: {
        host: process.env.POSTGRES_HOST, port: Number(process.env.POSTGRES_PORT), database: process.env.POSTGRES_DB,
        user: process.env.POSTGRES_MIGRATION_USER || process.env.POSTGRES_USER,
        password: process.env.POSTGRES_MIGRATION_PASSWORD || process.env.POSTGRES_PASSWORD,
      },
    });
    administrador = await conta(admin, 'ADMINISTRADOR');
    gestorSvo = await conta(admin, 'GESTOR_SVO');
    administradorInativo = await conta(admin, 'ADMINISTRADOR', false);
    solicitante = await conta(admin, 'SOLICITANTE');
  }, 60_000);

  const rolesDoPortal = {
    PORTAL_SVO_ATIVO: 'true',
    ACOMPANHAMENTO_EXTERNO_SVO_ATIVO: 'true',
    GPS_OBRIGATORIO_ATIVO: 'false',
  };

  beforeEach(async () => {
    await db('limites_portal_svo').delete();
    // Supertest compartilha o IP de loopback. Isola os casos sem desativar o limitador.
    for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      await limitarTentativasAcompanhamentoExterno.resetKey(ipKeyGenerator(ip));
    }
    env.recursosOperacionais = carregarRecursosOperacionais(rolesDoPortal);
    configNotificacoes.ativas = true;
  });

  afterEach(() => {
    configNotificacoes.ativas = false;
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    // Limpeza best-effort do que esta suíte criou, para não interferir nas outras suítes
    for (const comando of [
      (ids: number[]) => admin('notificacao_outbox').where({ referencia_tipo: 'SOLICITACAO_SVO' }).whereIn('referencia_id', ids).delete(),
      (ids: number[]) => admin('notificacoes').where({ referencia_tipo: 'SOLICITACAO_SVO' }).whereIn('referencia_id', ids).delete(),
      (ids: number[]) => admin('solicitacoes_svo_recuperacoes_tentativa').whereIn('solicitacao_id', ids).delete(),
      (ids: number[]) => admin('solicitacoes_svo_credenciais_externas').whereIn('solicitacao_id', ids).delete(),
      (ids: number[]) => admin('solicitacoes_svo_dados_externos').whereIn('solicitacao_id', ids).delete(),
      (ids: number[]) => admin('solicitacoes_svo').whereIn('id', ids).delete(),
    ]) {
      try { if (criadas.length > 0) await comando(criadas); } catch { /* o banco é descartável */ }
    }
    await admin?.destroy();
    await db.destroy();
  });

  it('a aplicação roda com a role restrita: current_user, sem poderes administrativos e sem privilégios extras', async () => {
    const { rows: [atual] } = await db.raw('SELECT current_user AS role');
    const { rows: [administrativa] } = await admin.raw('SELECT current_user AS role');
    expect(atual.role).toBe(process.env.POSTGRES_APP_USER);
    expect(administrativa.role).not.toBe(atual.role);

    const { rows: [poderes] } = await admin.raw(
      `SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls AS admin FROM pg_roles WHERE rolname = ?`,
      [atual.role],
    );
    expect(poderes.admin).toBe(false);

    const { rows: [privilegios] } = await admin.raw(
      `SELECT has_table_privilege(?, 'solicitacoes_svo_credenciais_externas', 'DELETE') AS apaga,
              has_column_privilege(?, 'solicitacoes_svo_credenciais_externas', 'emitida_em', 'INSERT') AS grava_emitida_em,
              has_column_privilege(?, 'solicitacoes_svo_credenciais_externas', 'segredo_digest', 'UPDATE') AS altera_digest`,
      [atual.role, atual.role, atual.role],
    );
    // Privilégios mínimos: a emissão usa o padrão do banco para emitida_em e não há DELETE nem troca de digest
    expect(privilegios).toEqual({ apaga: false, grava_emitida_em: false, altera_digest: false });
  });

  it('sucesso: devolve o protocolo após o commit, grava tudo e aparece na fila', async () => {
    const t = tentativa();
    const antes = await contarExternas();
    const resposta = await enviar(corpo(), t);

    expect(resposta.status).toBe(201);
    expect(resposta.headers['cache-control']).toContain('no-store');
    expect(Object.keys(resposta.body).sort()).toEqual(['credencial', 'protocolo', 'registrada_em', 'status', 'status_label']);
    expect(resposta.body.protocolo).toMatch(/^SVO-[0-9]{8}-[A-Z0-9]{12}$/);
    expect(await contarExternas()).toBe(antes + 1);

    const s = await solicitacaoPorProtocolo(resposta.body.protocolo);
    criadas.push(s.id);
    expect(s).toMatchObject({
      canal_origem: 'EXTERNA', registrante_id: null, status: 'EM_TRIAGEM', material_sensivel: false,
      dados_solicitante: 'Solicitação externa', local_ocorrencia: 'Rua Ficticia dos Testes',
    });

    const dados = await db('solicitacoes_svo_dados_externos').where({ solicitacao_id: s.id }).first();
    expect(dados).toMatchObject({ cpf_solicitante: '52998224725', tipo_solicitante: 'PESSOA_FISICA', nome_instituicao: null });

    // Só digests: a credencial e a prova nunca ficam em texto claro
    const credencial = await db('solicitacoes_svo_credenciais_externas').where({ solicitacao_id: s.id }).first();
    expect(resposta.body.credencial).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(credencial.segredo_digest).toBe(
      calcularDigestCredencialExterna(resposta.body.credencial, credencial.algoritmo_digest, credencial.versao_credencial),
    );
    expect(credencial.algoritmo_digest).toBe('HMAC-SHA-256');
    expect(JSON.stringify(credencial)).not.toContain(resposta.body.credencial);
    expect(JSON.stringify(credencial)).not.toContain(t.prova);
    // Envelope de recuperação cifrado (AES-256-GCM da SCRUM-266): nada em texto claro, expira em 15 minutos
    const recuperacao = await db('solicitacoes_svo_recuperacoes_tentativa').where({ solicitacao_id: s.id }).first();
    expect(JSON.stringify(recuperacao)).not.toContain(resposta.body.credencial);
    expect(JSON.stringify(recuperacao)).not.toContain(resposta.body.protocolo);
    // Os dois prazos usam a mesma referência da emissão no banco.
    const janelaMs = new Date(recuperacao.expira_em).getTime() - new Date(credencial.emitida_em).getTime();
    expect(janelaMs).toBe(15 * 60 * 1000);

    // Na fila interna, sem dados pessoais
    const fila = await request(app).get('/api/solicitacoes-svo?status=EM_TRIAGEM&limite=100').set('Authorization', gestorSvo.token);
    expect(fila.status).toBe(200);
    const item = fila.body.dados.find((linha: { id: number }) => linha.id === s.id);
    expect(item).toMatchObject({ canal_origem: 'EXTERNA', registrante_id: null, dados_solicitante: 'Solicitação externa' });
    expect(JSON.stringify(item)).not.toMatch(/Sentinela|52998224725|example\.com/);
  });

  it('um S1 por destinatário elegível, sem S2 e sem avisar quem não deve', async () => {
    const resposta = await enviar(corpo(), tentativa());
    expect(resposta.status).toBe(201);
    const s = await solicitacaoPorProtocolo(resposta.body.protocolo);
    criadas.push(s.id);

    const esperados = await audienciaEsperada();
    expect(esperados).toEqual(expect.arrayContaining([administrador.id, gestorSvo.id]));
    expect(esperados).not.toContain(administradorInativo.id);
    expect(esperados).not.toContain(solicitante.id);

    const avisos = await avisosS1(s.id);
    expect(avisos.map((a) => a.usuario_id)).toEqual(esperados);
    const todos = await db('notificacoes').where({ referencia_tipo: 'SOLICITACAO_SVO', referencia_id: s.id });
    expect(todos).toHaveLength(esperados.length);
    // Texto neutro: sem endereço, CPF ou dados clínicos
    expect(JSON.stringify(todos)).not.toMatch(/Rua Ficticia|52998224725|Sentinela|Falecido/);
    const outbox = await db('notificacao_outbox').where({ referencia_tipo: 'SOLICITACAO_SVO', referencia_id: s.id });
    expect(outbox.map((o) => o.usuario_id).sort()).toEqual([...esperados].sort());
  });

  it('repetição da mesma intenção devolve o mesmo resultado, sem novo chamado nem novo S1', async () => {
    const t = tentativa();
    const primeira = await enviar(corpo(), t);
    expect(primeira.status).toBe(201);
    const s = await solicitacaoPorProtocolo(primeira.body.protocolo);
    criadas.push(s.id);
    const antes = await contarExternas();
    const avisosAntes = (await avisosS1(s.id)).length;

    const segunda = await enviar(corpo(), t);
    expect(segunda.status).toBe(200);
    expect(segunda.body).toEqual(primeira.body);
    expect(await contarExternas()).toBe(antes);
    expect((await avisosS1(s.id)).length).toBe(avisosAntes);
  });

  it('concorrência com a mesma chave gera um chamado e um S1 por destinatário', async () => {
    const t = tentativa();
    const antes = await contarExternas();
    const iniciais = await Promise.all(Array.from({ length: 6 }, () => enviar(corpo(), t)));
    const respostas = [];
    for (const resposta of iniciais) {
      if (resposta.status === 429) {
        expect(resposta.headers['retry-after']).toBe('1');
        respostas.push(await enviar(corpo(), t));
      } else {
        respostas.push(resposta);
      }
    }

    expect(respostas.filter((r) => r.status === 201)).toHaveLength(1);
    expect(respostas.filter((r) => r.status === 200)).toHaveLength(5);
    const protocolos = new Set(respostas.map((r) => r.body.protocolo));
    const credenciais = new Set(respostas.map((r) => r.body.credencial));
    expect(protocolos.size).toBe(1);
    expect(credenciais.size).toBe(1);
    expect(await contarExternas()).toBe(antes + 1);

    const s = await solicitacaoPorProtocolo([...protocolos][0]!);
    criadas.push(s.id);
    const esperados = await audienciaEsperada();
    expect((await avisosS1(s.id)).map((a) => a.usuario_id)).toEqual(esperados);

    // Garante também disputa real de 6 transações simultâneas no banco com a mesma chave (sem fila HTTP).
    const tParalelo = tentativa();
    const dadosParalelos = solicitacaoSvoExternaSchema.parse(corpo());
    const antesSrv = await contarExternas();
    const resultadosSrv = await Promise.all(
      Array.from({ length: 6 }, () =>
        solicitacaoSvoExternaService.registrar(dadosParalelos, {
          chaveIdempotencia: tParalelo.chave,
          provaTentativa: tParalelo.prova,
        }),
      ),
    );
    expect(resultadosSrv.filter((r) => r.criada)).toHaveLength(1);
    expect(resultadosSrv.filter((r) => !r.criada)).toHaveLength(5);
    expect(new Set(resultadosSrv.map((r) => r.protocolo)).size).toBe(1);
    expect(new Set(resultadosSrv.map((r) => r.credencial)).size).toBe(1);
    expect(await contarExternas()).toBe(antesSrv + 1);
    const sSrv = await solicitacaoPorProtocolo(resultadosSrv[0]!.protocolo);
    criadas.push(sSrv.id);
    expect((await avisosS1(sSrv.id)).map((a) => a.usuario_id)).toEqual(esperados);
  });

  it('mesma chave: prova errada recebe 401 uniforme; conteúdo diferente só para quem prova a posse (409)', async () => {
    const t = tentativa();
    const primeira = await enviar(corpo(), t);
    expect(primeira.status).toBe(201);
    criadas.push((await solicitacaoPorProtocolo(primeira.body.protocolo)).id);
    const antes = await contarExternas();
    const auditoriasAntes = await contarAuditoriasExternas();

    const provaErrada = { ...t, prova: 'Z'.repeat(43) };
    const mesmoConteudo = await enviar(corpo(), provaErrada);
    const outroConteudo = await enviar(corpo({ descricao_ocorrencia: 'Outra descricao sintetica.' }), provaErrada);
    const chaveInexistente = await enviar(corpo({ descricao_ocorrencia: 'Outra descricao sintetica.' }), { ...t, chave: `inexistente-${nonce()}${nonce()}` });
    for (const resposta of [mesmoConteudo, outroConteudo]) {
      expect(resposta.status).toBe(401);
      expect(resposta.body.codigo).toBe('CREDENCIAL_EXTERNA_INVALIDA');
      expect(JSON.stringify(resposta.body)).not.toContain(primeira.body.credencial);
    }
    // Quem erra a prova não distingue "payload diferente" de "prova errada"
    expect(outroConteudo.body).toEqual(mesmoConteudo.body);
    criadas.push(...(await db('solicitacoes_svo').where({ protocolo: chaveInexistente.body.protocolo }).pluck('id')));

    const conflito = await enviar(corpo({ descricao_ocorrencia: 'Outra descricao sintetica.' }), t);
    expect(conflito.status).toBe(409);
    expect(conflito.body.codigo).toBe('CONFLITO_IDEMPOTENCIA');
    expect(JSON.stringify(conflito.body)).not.toContain(primeira.body.credencial);

    // Só a chave inexistente criou chamado; nenhuma das outras tentativas gravou
    expect(await contarExternas()).toBe(antes + 1);
    expect(await contarAuditoriasExternas()).toBe(auditoriasAntes + 1);
  });

  it('rollback: falha ao publicar o S1 não deixa chamado, credencial, aviso ou auditoria órfãos', async () => {
    const t = tentativa();
    const antes = await contarExternas();
    const auditoriasAntes = await contarAuditoriasExternas();
    const avisosAntes = Number((await db('notificacoes').where({ tipo: EVENTO_SVO_S1 }).count({ total: '*' }).first())?.total ?? 0);
    vi.spyOn(notificacaoSvoService, 'publicarAlertasRegistroSolicitacao').mockRejectedValueOnce(new Error('falha simulada'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const falha = await enviar(corpo(), t);
    expect(falha.status).toBe(500);
    expect(falha.body).toEqual({ erro: 'Erro interno do servidor' });

    expect(await contarExternas()).toBe(antes);
    expect(await contarAuditoriasExternas()).toBe(auditoriasAntes);
    expect(await db('solicitacoes_svo_credenciais_externas').where({ chave_idempotencia_criacao: t.chave })).toHaveLength(0);
    const avisosDepois = Number((await db('notificacoes').where({ tipo: EVENTO_SVO_S1 }).count({ total: '*' }).first())?.total ?? 0);
    expect(avisosDepois).toBe(avisosAntes);

    // A chave não ficou "queimada": a mesma tentativa funciona depois
    const novamente = await enviar(corpo(), t);
    expect(novamente.status).toBe(201);
    criadas.push((await solicitacaoPorProtocolo(novamente.body.protocolo)).id);
  });

  it('perda da primeira resposta após o commit: a repetição recupera protocolo e credencial válidos', async () => {
    const t = tentativa();
    const perdida = await enviar(corpo(), t); // o cidadão nunca viu esta resposta
    expect(perdida.status).toBe(201);
    const s = await solicitacaoPorProtocolo(perdida.body.protocolo);
    criadas.push(s.id);

    const recuperada = await enviar(corpo(), t);
    expect(recuperada.status).toBe(200);
    expect(recuperada.body.protocolo).toBe(perdida.body.protocolo);
    expect(recuperada.body.credencial).toBe(perdida.body.credencial);

    const credencial = await db('solicitacoes_svo_credenciais_externas').where({ solicitacao_id: s.id }).first();
    expect(credencial.segredo_digest).toBe(
      calcularDigestCredencialExterna(recuperada.body.credencial, credencial.algoritmo_digest, credencial.versao_credencial),
    );
    expect(await db('solicitacoes_svo').where({ protocolo: perdida.body.protocolo })).toHaveLength(1);
    expect((await avisosS1(s.id)).length).toBe((await audienciaEsperada()).length);
  });

  describe('integração real com a SCRUM-266 (serviço, API de acompanhamento e recuperação)', () => {
    const consultar = (protocolo: string, credencial: string) =>
      request(app).post(`${URL_EXTERNA}/acompanhamento`).send({ protocolo, credencial });

    it('SCRUM-268 QA: preserva bloqueio de 15 falhas por IP no acompanhamento real', async () => {
      const criada = await enviar(corpo(), tentativa()).expect(201);
      const { protocolo, credencial } = criada.body;
      const { id } = await solicitacaoPorProtocolo(protocolo);
      criadas.push(id);
      await consultar(protocolo, credencial).expect(200);
      for (let i = 0; i < 15; i++) {
        await consultar(protocolo, 'x'.repeat(43)).expect(401);
      }
      const bloqueada = await consultar(protocolo, credencial).expect(429);
      expect(bloqueada.headers['cache-control']).toContain('no-store');
    });

      it('SCRUM-268: corrige contato e localização com histórico e idempotência reais', async () => {
    const { rows: [role] } = await db.raw(
      'SELECT current_user AS role',
    );

    expect(role.role).toBe(process.env.POSTGRES_APP_USER);
    // A role é fornecida pelo ambiente de integração, inclusive no CI.

    const criada = await enviar(
      corpo({
        latitude_ocorrencia: -10.9472,
        longitude_ocorrencia: -37.0731,
      }),
      tentativa(),
    ).expect(201);

    const { protocolo, credencial } = criada.body;
    const { id } = await solicitacaoPorProtocolo(protocolo);

    criadas.push(id);

    const url = `/api/solicitacoes-svo/${id}`;

    const lerDados = () =>
      db('solicitacoes_svo_dados_externos')
        .where({ solicitacao_id: id })
        .first();

    const lerHistorico = () =>
      db('solicitacoes_svo_alteracoes_externas')
        .where({ solicitacao_id: id })
        .orderBy('versao_resultante');

    const corrigir = (
      versao: number,
      chave: string,
      campos: Record<string, unknown>,
    ) =>
      request(app)
        .post(`${URL_EXTERNA}/correcao`)
        .set('Idempotency-Key', chave)
        .send({
          protocolo,
          credencial,
          versao,
          ...campos,
        });

    // Inicia a análise pela rota interna real.
    await request(app)
      .patch(`${url}/iniciar-analise`)
      .set('Authorization', gestorSvo.token)
      .expect(200);

    const consulta = await consultar(
      protocolo,
      credencial,
    ).expect(200);

    expect(consulta.body).toMatchObject({
      status: 'EM_ANALISE',
      pode_corrigir: true,
    });

    const versao = consulta.body.versao;
    const antes = await lerDados();
    const chave = tentativa().chave;

    const telefone = '(79) 98888-0000';

    // Corrige apenas o contato.
    const primeira = await corrigir(
      versao,
      chave,
      { telefone_solicitante: telefone },
    ).expect(200);

    expect(primeira.headers['cache-control'])
      .toContain('no-store');

    expect(primeira.body.versao).toBe(versao + 1);

    const depois = await lerDados();

    expect(depois).toMatchObject({
      telefone_solicitante: telefone,
      email_solicitante: antes.email_solicitante,
      latitude_ocorrencia: antes.latitude_ocorrencia,
      longitude_ocorrencia: antes.longitude_ocorrencia,
      cpf_solicitante: antes.cpf_solicitante,
      nome_falecido: antes.nome_falecido,
      versao_dados: versao + 1,
    });

    // A mesma tentativa não gera outra alteração.
    await corrigir(
      versao,
      chave,
      { telefone_solicitante: telefone },
    ).expect(200);

    expect(await lerHistorico()).toHaveLength(1);
    expect((await lerDados()).versao_dados)
      .toBe(versao + 1);

    // Mesma chave com outro conteúdo.
    await corrigir(
      versao,
      chave,
      { telefone_solicitante: '(79) 97777-0000' },
    ).expect(409);

    // Nova chave com versão antiga.
    await corrigir(
      versao,
      tentativa().chave,
      { email_solicitante: 'outro@example.com' },
    ).expect(409);

    // Corrige a localização.
    const segunda = await corrigir(
      versao + 1,
      tentativa().chave,
      {
        local_ocorrencia: 'Rua Sintetica Corrigida',
        numero_imovel: '456',
      },
    ).expect(200);

    expect(segunda.body.versao).toBe(versao + 2);

    const solicitacao = await solicitacaoPorProtocolo(
      protocolo,
    );

    expect(solicitacao.local_ocorrencia)
      .toBe('Rua Sintetica Corrigida');

    expect(solicitacao.local_lat).toBeNull();
    expect(solicitacao.local_lng).toBeNull();

    const finais = await lerDados();

    expect(finais).toMatchObject({
      numero_imovel: '456',
      telefone_solicitante: telefone,
      latitude_ocorrencia: null,
      longitude_ocorrencia: null,
      versao_dados: versao + 2,
    });

    const historico = await lerHistorico();

    expect(historico).toHaveLength(2);

    expect(historico[0]).toMatchObject({
      tipo: 'CORRECAO',
      versao_anterior: versao,
      versao_resultante: versao + 1,
      campos_alterados: ['telefone_solicitante'],
    });

    expect(historico[1].campos_alterados)
      .toEqual(expect.arrayContaining([
        'local_ocorrencia',
        'numero_imovel',
      ]));

    // Histórico e DTO público não expõem valores pessoais.
    const serializado = JSON.stringify([
      historico,
      primeira.body,
      segunda.body,
    ]);

    for (const sensivel of [
      credencial,
      telefone,
      'Rua Sintetica Corrigida',
      antes.email_solicitante,
      antes.cpf_solicitante,
      chave,
    ]) {
      expect(serializado).not.toContain(sensivel);
    }

    const auditorias = await db('auditorias')
      .where(
        'acao',
        'like',
        `CORRIGIU_SOLICITACAO_EXTERNA_SVO id=${id} %`,
      );

    expect(auditorias).toHaveLength(2);
  });


  it('SCRUM-268: nega correções fora da análise, credencial inválida e campos proibidos', async () => {
    const criada = await enviar(
      corpo(),
      tentativa(),
    ).expect(201);

    const { protocolo, credencial } = criada.body;
    const { id } = await solicitacaoPorProtocolo(protocolo);

    criadas.push(id);

    const consulta = await consultar(
      protocolo,
      credencial,
    ).expect(200);

    expect(consulta.body).toMatchObject({
      status: 'RECEBIDA',
      pode_corrigir: false,
    });

    const versao = consulta.body.versao;

    const corrigir = (
      extra: Record<string, unknown> = {},
    ) =>
      request(app)
        .post(`${URL_EXTERNA}/correcao`)
        .set('Idempotency-Key', tentativa().chave)
        .send({
          protocolo,
          credencial,
          versao,
          telefone_solicitante: '(79) 98888-0000',
          ...extra,
        });

    // Ainda não está em análise.
    await corrigir().expect(409);

    await request(app)
      .patch(`/api/solicitacoes-svo/${id}/iniciar-analise`)
      .set('Authorization', gestorSvo.token)
      .expect(200);

    // Credencial inválida.
    await corrigir({
      credencial: 'x'.repeat(43),
    }).expect(401);

    // Tentativa de alterar campo proibido.
    await corrigir({
      nome_falecido: 'Nome indevido',
    }).expect(400);

    await corrigir({
      status: 'CANCELADA',
    }).expect(400);

    // As tentativas inválidas não geram novas versões.
    const dados = await db('solicitacoes_svo_dados_externos')
      .where({ solicitacao_id: id })
      .first();

    expect(dados.versao_dados).toBe(versao);

    expect(dados.telefone_solicitante)
      .toBe('(79) 99999-0000');

    const historico = await db(
      'solicitacoes_svo_alteracoes_externas',
    ).where({ solicitacao_id: id });

    expect(historico).toHaveLength(0);
  });


  it('SCRUM-268: serializa correção externa concorrente com confirmação real', async () => {
    const criada = await enviar(
      corpo(),
      tentativa(),
    ).expect(201);

    const { protocolo, credencial } = criada.body;
    const { id } = await solicitacaoPorProtocolo(protocolo);

    criadas.push(id);

    const url = `/api/solicitacoes-svo/${id}`;

    await request(app)
      .patch(`${url}/iniciar-analise`)
      .set('Authorization', gestorSvo.token)
      .expect(200);

    const consulta = await consultar(
      protocolo,
      credencial,
    ).expect(200);

    const versao = consulta.body.versao;

    // Dispara as duas operações simultaneamente.
    const [correcao, confirmacao] = await Promise.all([
      request(app)
        .post(`${URL_EXTERNA}/correcao`)
        .set('Idempotency-Key', tentativa().chave)
        .send({
          protocolo,
          credencial,
          versao,
          local_ocorrencia: 'Endereco Sintetico Novo',
        }),

      request(app)
        .patch(`${url}/confirmar`)
        .set('Authorization', gestorSvo.token),
    ]);

    expect(confirmacao.status).toBe(201);
    expect([200, 409]).toContain(correcao.status);

    const solicitacao = await solicitacaoPorProtocolo(
      protocolo,
    );

    const dados = await db('solicitacoes_svo_dados_externos')
      .where({ solicitacao_id: id })
      .first();

    const historico = await db(
      'solicitacoes_svo_alteracoes_externas',
    ).where({ solicitacao_id: id });

    expect(solicitacao.status).toBe('CONFIRMADA');

    if (correcao.status === 200) {
      // A correção obteve o bloqueio primeiro.
      expect(solicitacao.local_ocorrencia)
        .toBe('Endereco Sintetico Novo');

      expect(confirmacao.body.solicitacao.local_ocorrencia)
        .toBe('Endereco Sintetico Novo');

      expect(dados.versao_dados).toBe(versao + 1);
      expect(historico).toHaveLength(1);
    } else {
      // A confirmação obteve o bloqueio primeiro.
      expect(solicitacao.local_ocorrencia)
        .toBe('Rua Ficticia dos Testes');

      expect(dados.versao_dados).toBe(versao);
      expect(historico).toHaveLength(0);
    }

    const final = await consultar(
      protocolo,
      credencial,
    ).expect(200);

    expect(final.body).toMatchObject({
      status: 'CONFIRMADA',
      pode_corrigir: false,
    });
  });

    it('SCRUM-270: detalhes minimizados e correção administrativa concorrente com versão e auditoria', async () => {
      const criada = await enviar(corpo(), tentativa()).expect(201);
      const { protocolo, credencial } = criada.body;
      const { id } = await solicitacaoPorProtocolo(protocolo);
      criadas.push(id);
      const base = `/api/solicitacoes-svo/${id}`;
      await request(app).get(`${base}/detalhes-externos`).set('Authorization', solicitante.token).expect(403);
      const semAssociacao = await conta(admin, 'GESTOR_SVO');
      await admin('gestores_unidades').where({ usuario_id: semAssociacao.id }).delete();
      await request(app).get(`${base}/detalhes-externos`).set('Authorization', semAssociacao.token).expect(403);
      await request(app).post(`${base}/verificacao-autenticidade`).set('Authorization', semAssociacao.token).send({}).expect(403);
      const revogado = await conta(admin, 'GESTOR_SVO');
      await admin('usuarios').where({ id: revogado.id }).increment('versao_sessao', 1);
      await request(app).get(`${base}/detalhes-externos`).set('Authorization', revogado.token).expect(401);
      await request(app).post(`${base}/verificacao-autenticidade`).set('Authorization', revogado.token).send({}).expect(401);
      const detalhes = await request(app).get(`${base}/detalhes-externos`).set('Authorization', gestorSvo.token).expect(200);
      expect(detalhes.headers['cache-control']).toContain('no-store');
      expect(detalhes.body).toMatchObject({
        tipo_solicitante: 'PESSOA_FISICA',
        nome_solicitante: 'Nome Sentinela Sintetico',
        telefone_solicitante: '(79) 99999-0000',
        email_solicitante: 'sentinela@example.com',
        documento_solicitante: { tipo: 'CPF', titular: 'SOLICITANTE', valor_mascarado: '***.982.247-**' },
        nome_falecido: 'Falecido Sintetico',
        numero_imovel: '10',
        possui_informacoes_medicas: false,
      });
      // Nunca expõe CPF completo, texto médico nem credenciais no detalhe padrão
      expect(JSON.stringify(detalhes.body)).not.toMatch(/52998224725|529\.982\.247-25|credencial|segredo_digest/i);
      await request(app).post(`${base}/verificacao-autenticidade`).set('Authorization', solicitante.token).send({}).expect(403);
      const verificar = (versao: number) => request(app).post(`${base}/verificacao-autenticidade`)
        .set('Authorization', gestorSvo.token).send({ versao });
      const versao = detalhes.body.versao_dados;
      expect((await verificar(versao).expect(200)).body).toEqual({ solicitacao_id: id, registrada: true, versao });
      const snapshot = () => request(app).get(`${base}/detalhes-externos`).set('Authorization', gestorSvo.token).expect(200);
      expect((await snapshot()).body.versao_conferida).toBe(versao);
      const antigo = await request(app).get(base).set('Authorization', gestorSvo.token).expect(200);
      expect(antigo.body.local_ocorrencia).toBe('Rua Ficticia dos Testes');
      await request(app).patch(`${base}/iniciar-analise`).set('Authorization', gestorSvo.token).expect(200);
      await request(app).post(`${URL_EXTERNA}/correcao`).set('Idempotency-Key', tentativa().chave)
        .send({ protocolo, credencial, versao, local_ocorrencia: 'Rua B do portal' }).expect(200);
      expect((await snapshot()).body).toMatchObject({ local_ocorrencia: 'Rua B do portal',
        versao_dados: versao + 1, local_lat: null, local_lng: null, versao_conferida: null });
      await verificar(versao).expect(409);
      const payload = { versao: versao + 1, local_ocorrencia: 'Rua alterada sintetica', coordenadas: null,
        numero_imovel: null, sem_numero_imovel: true, complemento_ocorrencia: null, ponto_referencia: 'Praça nova' };
      await request(app).patch(`${base}/local-triagem`).set('Authorization', solicitante.token).send(payload).expect(403);
      await request(app).patch(`${base}/local-triagem`).set('Authorization', semAssociacao.token).send(payload).expect(403);
      const corrigir = (token: string) => request(app).patch(`${base}/local-triagem`).set('Authorization', token).send(payload);
      await request(app).patch(`${base}/local-triagem`).set('Authorization', gestorSvo.token)
        .send({ ...payload, numero_imovel: '30' }).expect(400);
      const respostas = await Promise.all([corrigir(gestorSvo.token), corrigir(administrador.token)]);
      expect(respostas.map(r => r.status).sort()).toEqual([200, 409]);
      expect(await solicitacaoPorProtocolo(protocolo)).toMatchObject({ local_ocorrencia: payload.local_ocorrencia, local_lat: null, local_lng: null });
      expect((await snapshot()).body).toMatchObject({ versao_dados: versao + 2, versao_conferida: null,
        numero_imovel: null, sem_numero_imovel: true, complemento_ocorrencia: null, ponto_referencia: 'Praça nova' });
      const audit = await db('auditorias').where('modulo', 'SOLICITACOES_SVO').where('acao', 'like', `%SVO id=${id} %`)
        .select('acao', 'usuario_id', 'data_hora');
      expect(audit.filter(a => a.acao.startsWith('REGISTROU_VERIFICACAO_MANUAL_AUTENTICIDADE_SVO'))).toEqual([
        expect.objectContaining({ acao: `REGISTROU_VERIFICACAO_MANUAL_AUTENTICIDADE_SVO id=${id} versao=${versao}`,
          usuario_id: gestorSvo.id, data_hora: expect.any(Date) }),
      ]);
      expect(audit.filter(a => a.acao.startsWith('CORRIGIU_LOCAL_TRIAGEM_SVO'))).toHaveLength(1);
      const acompanhamento = await consultar(protocolo, credencial).expect(200);
      expect(acompanhamento.body).toMatchObject({ versao: versao + 2 });
      expect(acompanhamento.body).not.toHaveProperty('versao_conferida');
      const confirmada = await request(app).patch(`${base}/confirmar`).set('Authorization', gestorSvo.token).expect(201);
      expect(confirmada.body.solicitacao).toMatchObject({ local_ocorrencia: payload.local_ocorrencia, local_lat: null, local_lng: null });
      expect(await db('ordens_svo').where({ solicitacao_id: id })).toHaveLength(1);
    });

    it('SCRUM-411: instituição com CNPJ alfanumérico (zero inicial), idempotência, detalhe mascarado, revelação auditada e bloqueios de acesso/IDOR', async () => {
      const payloadInst = {
        ...corpo(),
        tipo_solicitante: 'INSTITUICAO',
        nome_instituicao: 'Hospital Regional Alfanumerico',
        cpf_solicitante: undefined,
        cnpj_solicitante: '00.abc.123/0001-86',
        documento_falecido: 'PRONT-88776655',
        informacoes_medicas: 'Dado clinico sensivel sentinela 411',
      };
      const t = tentativa();
      const criada = await enviar(payloadInst, t).expect(201);
      const { protocolo, credencial } = criada.body;
      const s = await solicitacaoPorProtocolo(protocolo);
      criadas.push(s.id);

      // Retry e recuperação autenticada preservam o mesmo protocolo/credencial com CNPJ normalizado
      const replay = await enviar(payloadInst, t).expect(200);
      expect(replay.body).toEqual(criada.body);
      const recup = await request(app)
        .post(`${URL_EXTERNA}/recuperar-comprovante`)
        .set({ 'Idempotency-Key': t.chave, 'X-Prova-Tentativa': t.prova })
        .send({ payload: payloadInst })
        .expect(200);
      expect(recup.body.protocolo).toBe(protocolo);
      expect(recup.body.credencial).toBe(credencial);
      // Conflito ao trocar documento na mesma chave
      await enviar({ ...payloadInst, cnpj_solicitante: '12.ABC.345/01DE-35' }, t).expect(409);

      const linhaDados = await db('solicitacoes_svo_dados_externos').where({ solicitacao_id: s.id }).first();
      expect(linhaDados).toMatchObject({
        tipo_solicitante: 'INSTITUICAO',
        nome_instituicao: 'Hospital Regional Alfanumerico',
        cpf_solicitante: null,
        cnpj_solicitante: '00ABC123000186',
      });

      // Lista, detalhe base, acompanhamento público e S1 não vazam PII nem CNPJ
      const base = `/api/solicitacoes-svo/${s.id}`;
      const [fila, detalheBase, acomp, avisos] = await Promise.all([
        request(app).get('/api/solicitacoes-svo?limite=100').set('Authorization', gestorSvo.token).expect(200),
        request(app).get(base).set('Authorization', gestorSvo.token).expect(200),
        consultar(protocolo, credencial).expect(200),
        avisosS1(s.id),
      ]);
      const itemFila = fila.body.dados.find((row: { id: number }) => row.id === s.id);
      expect(JSON.stringify([itemFila, detalheBase.body, acomp.body, avisos])).not.toMatch(
        /00ABC123000186|PRONT-88776655|Dado clinico sensivel|Sentinela/,
      );

      // Correção externa não permite alterar CNPJ nem CPF
      await request(app).patch(`${base}/iniciar-analise`).set('Authorization', gestorSvo.token).expect(200);
      const versaoAtual = (await consultar(protocolo, credencial).expect(200)).body.versao;
      await request(app)
        .post(`${URL_EXTERNA}/correcao`)
        .set('Idempotency-Key', tentativa().chave)
        .send({ protocolo, credencial, versao: versaoAtual, cnpj_solicitante: '12.ABC.345/01DE-35' })
        .expect(400);

      // Detalhe externo mascarado por padrão
      const detalhes = await request(app).get(`${base}/detalhes-externos`).set('Authorization', gestorSvo.token).expect(200);
      expect(detalhes.headers['cache-control']).toContain('no-store');
      expect(detalhes.body).toMatchObject({
        tipo_solicitante: 'INSTITUICAO',
        nome_instituicao: 'Hospital Regional Alfanumerico',
        nome_solicitante: 'Nome Sentinela Sintetico',
        documento_solicitante: {
          tipo: 'CNPJ',
          titular: 'INSTITUICAO',
          valor_mascarado: '**.***.123/0001-**',
        },
        documento_falecido_mascarado: 'PR********55',
        possui_documento_falecido: true,
        possui_informacoes_medicas: true,
      });
      expect(JSON.stringify(detalhes.body)).not.toMatch(
        /00ABC123000186|00\.ABC\.123\/0001-86|PRONT-88776655|Dado clinico sensivel|credencial/,
      );

      // Bloqueios na revelação: sem auth, perfil indevido, gestor sem unidade SVO, sessão revogada e ID interno (IDOR)
      await request(app).post(`${base}/detalhes-externos/revelar`).send({ escopo: 'DOCUMENTOS', finalidade: 'CONFERENCIA_IDENTIFICACAO' }).expect(401);
      await request(app).post(`${base}/detalhes-externos/revelar`).set('Authorization', solicitante.token).send({ escopo: 'DOCUMENTOS', finalidade: 'CONFERENCIA_IDENTIFICACAO' }).expect(403);
      const semUnidade = await conta(admin, 'GESTOR_SVO');
      await admin('gestores_unidades').where({ usuario_id: semUnidade.id }).delete();
      await request(app).post(`${base}/detalhes-externos/revelar`).set('Authorization', semUnidade.token).send({ escopo: 'DOCUMENTOS', finalidade: 'CONFERENCIA_IDENTIFICACAO' }).expect(403);
      const revogado = await conta(admin, 'GESTOR_SVO');
      await admin('usuarios').where({ id: revogado.id }).increment('versao_sessao', 1);
      await request(app).post(`${base}/detalhes-externos/revelar`).set('Authorization', revogado.token).send({ escopo: 'DOCUMENTOS', finalidade: 'CONFERENCIA_IDENTIFICACAO' }).expect(401);

      const [interna] = await admin('solicitacoes_svo').insert({
        registrante_id: gestorSvo.id,
        dados_solicitante: 'Solicitante Interno 411',
        local_ocorrencia: 'Rua Interna 411',
        status: 'EM_TRIAGEM',
        material_sensivel: false,
      }).returning('id');
      criadas.push(interna.id);
      await request(app).get(`/api/solicitacoes-svo/${interna.id}/detalhes-externos`).set('Authorization', gestorSvo.token).expect(404);
      await request(app).post(`/api/solicitacoes-svo/${interna.id}/detalhes-externos/revelar`).set('Authorization', gestorSvo.token).send({ escopo: 'DOCUMENTOS', finalidade: 'CONFERENCIA_IDENTIFICACAO' }).expect(404);

      // Revelação autorizada de documentos (gestor SVO) e dados médicos (admin), sem credencial e com auditoria limpa
      const revDoc = await request(app)
        .post(`${base}/detalhes-externos/revelar`)
        .set('Authorization', gestorSvo.token)
        .send({ escopo: 'DOCUMENTOS', finalidade: 'CONFERENCIA_IDENTIFICACAO' })
        .expect(200);
      expect(revDoc.headers['cache-control']).toContain('no-store');
      expect(revDoc.body).toEqual({
        solicitacao_id: s.id,
        escopo: 'DOCUMENTOS',
        documento_solicitante: {
          tipo: 'CNPJ',
          titular: 'INSTITUICAO',
          valor: '00ABC123000186',
          valor_formatado: '00.ABC.123/0001-86',
        },
        documento_falecido: 'PRONT-88776655',
      });
      expect(JSON.stringify(revDoc.body)).not.toContain(credencial);

      const revMed = await request(app)
        .post(`${base}/detalhes-externos/revelar`)
        .set('Authorization', administrador.token)
        .send({ escopo: 'INFORMACOES_MEDICAS', finalidade: 'TRIAGEM_CLINICA_SVO' })
        .expect(200);
      expect(revMed.headers['cache-control']).toContain('no-store');
      expect(revMed.body).toEqual({
        solicitacao_id: s.id,
        escopo: 'INFORMACOES_MEDICAS',
        informacoes_medicas: 'Dado clinico sensivel sentinela 411',
      });
      expect(JSON.stringify(revMed.body)).not.toContain(credencial);

      const auditorias411 = await db('auditorias')
        .where({ modulo: 'SOLICITACOES_SVO' })
        .where('acao', 'like', `%id=${s.id}%`);
      expect(auditorias411.some((a) => a.acao === `REVELOU_DOCUMENTOS_EXTERNOS_SVO id=${s.id} finalidade=CONFERENCIA_IDENTIFICACAO` && a.usuario_id === gestorSvo.id)).toBe(true);
      expect(auditorias411.some((a) => a.acao === `REVELOU_INFORMACOES_MEDICAS_SVO id=${s.id} finalidade=TRIAGEM_CLINICA_SVO` && a.usuario_id === administrador.id)).toBe(true);
      expect(JSON.stringify(auditorias411)).not.toMatch(/00ABC123000186|PRONT-88776655|Dado clinico sensivel/);
    });

    it('SCRUM-268: pedido pendente não cancela a ordem, repetição é única e gestor decide atomicamente', async () => {
      const criada = await enviar(corpo(), tentativa()).expect(201);
      const { protocolo, credencial } = criada.body;
      const { id } = await solicitacaoPorProtocolo(protocolo);
      criadas.push(id);
      const base = `/api/solicitacoes-svo/${id}`;
      const confirmado = await request(app).patch(`${base}/confirmar`).set('Authorization', gestorSvo.token).expect(201);
      const ordemId = confirmado.body.ordem.id;
      const antes = await consultar(protocolo, credencial).expect(200);
      const versao = antes.body.versao;
      const chave = tentativa().chave;
      const payload = { protocolo, credencial, versao, motivo: 'Motivo interno do cidadão sintético' };
      const pedir = () => request(app).post(`${URL_EXTERNA}/pedido-cancelamento`).set('Idempotency-Key', chave).send(payload);
      const [a, b] = await Promise.all([pedir(), pedir()]);
      for (const r of [a, b]) {
        expect(r.status).toBe(200);
        expect(r.body).toMatchObject({ status: 'CONFIRMADA', versao: versao + 1, pode_pedir_cancelamento: false,
          pedido_cancelamento: { estado: 'PENDENTE' } });
        expect(JSON.stringify(r.body)).not.toContain(payload.motivo);
      }
      expect(await db('solicitacoes_svo_alteracoes_externas').where({ solicitacao_id: id, tipo: 'PEDIDO_CANCELAMENTO' })).toHaveLength(1);
      expect((await db('ordens_svo').where({ id: ordemId }).first()).status).toBe('AGUARDANDO_ALOCACAO');
      const fila = await request(app).get('/api/solicitacoes-svo?limite=100').set('Authorization', gestorSvo.token).expect(200);
      expect(fila.body.dados.find((s: { id: number }) => s.id === id)).toMatchObject({ cancelamento_pendente: true });
      const decisao = { decisao: 'ACEITO', justificativa_interna: 'Justificativa interna reservada', mensagem_publica: 'Pedido aprovado pela equipe.' };
      const decidir = (token: string) => request(app).patch(`${base}/pedido-cancelamento/decidir`).set('Authorization', token).send(decisao);
      await decidir(solicitante.token).expect(403);
      const decisoes = await Promise.all([decidir(gestorSvo.token), decidir(administrador.token)]);
      expect(decisoes.map(r => r.status).sort()).toEqual([200, 409]);
      expect((await db('ordens_svo').where({ id: ordemId }).first()).status).toBe('CANCELADA');
      expect((await solicitacaoPorProtocolo(protocolo)).status).toBe('CANCELADA');
      const final = await consultar(protocolo, credencial).expect(200);
      expect(final.body).toMatchObject({ status: 'CANCELADA', versao: versao + 2, pedido_cancelamento: { estado: 'ACEITO', resposta_publica: decisao.mensagem_publica } });
      expect(JSON.stringify(final.body)).not.toContain(decisao.justificativa_interna);
      expect((await db('solicitacoes_svo_dados_externos').where({ solicitacao_id: id }).first()).cancelamento_decidido_por).toBeTruthy();
    });

    it('SCRUM-268: pedido concorrente com decisão, negativa mantém operação e não publica texto interno', async () => {
      const criada = await enviar(corpo(), tentativa()).expect(201);
      const { protocolo, credencial } = criada.body;
      const { id } = await solicitacaoPorProtocolo(protocolo);
      criadas.push(id);
      const base = `/api/solicitacoes-svo/${id}`;
      const versao = (await consultar(protocolo, credencial).expect(200)).body.versao;
      const decisao = { decisao: 'NEGADO', justificativa_interna: 'Análise interna de teste', mensagem_publica: 'O atendimento será mantido.' };
      const decidir = () => request(app).patch(`${base}/pedido-cancelamento/decidir`).set('Authorization', gestorSvo.token).send(decisao);
      const [pedido, resposta] = await Promise.all([
        request(app).post(`${URL_EXTERNA}/pedido-cancelamento`).set('Idempotency-Key', tentativa().chave).send({ protocolo, credencial, versao, motivo: 'Motivo sintético do pedido' }),
        decidir(),
      ]);
      expect(pedido.status).toBe(200);
      expect([200, 409]).toContain(resposta.status);
      // Se ainda estiver pendente, a confirmação deve continuar disponível.
      const confirmado = await request(app).patch(`${base}/confirmar`).set('Authorization', gestorSvo.token).expect(201);
      if (resposta.status === 409) await decidir().expect(200);
      const final = await consultar(protocolo, credencial).expect(200);
      expect(final.body).toMatchObject({ status: 'CONFIRMADA', pedido_cancelamento: { estado: 'NEGADO', resposta_publica: decisao.mensagem_publica }, pode_pedir_cancelamento: false });
      expect(JSON.stringify(final.body)).not.toContain(decisao.justificativa_interna);
      expect((await db('ordens_svo').where({ id: confirmado.body.ordem.id }).first()).status).toBe('AGUARDANDO_ALOCACAO');
    });

    it('SCRUM-268: pedido pendente permite confirmação e nova chave não duplica o pedido', async () => {
      const criada = await enviar(corpo(), tentativa()).expect(201);
      const { protocolo, credencial } = criada.body;
      const { id } = await solicitacaoPorProtocolo(protocolo);
      criadas.push(id);
      const base = `/api/solicitacoes-svo/${id}`;
      const versao = (await consultar(protocolo, credencial).expect(200)).body.versao;
      const payload = { protocolo, credencial, versao, motivo: 'Pedido sintético aguardando análise' };
      const pedir = (dados: typeof payload) => request(app).post(`${URL_EXTERNA}/pedido-cancelamento`).set('Idempotency-Key', tentativa().chave).send(dados);
      await pedir({ ...payload, credencial: 'x'.repeat(43) }).expect(401);
      await pedir(payload).expect(200);
      await pedir({ ...payload, versao: versao + 1 }).expect(409);
      const confirmado = await request(app).patch(`${base}/confirmar`).set('Authorization', gestorSvo.token).expect(201);
      const consulta = await consultar(protocolo, credencial).expect(200);
      expect(consulta.body).toMatchObject({ status: 'CONFIRMADA', pedido_cancelamento: { estado: 'PENDENTE' } });
      await request(app).patch(`${base}/pedido-cancelamento/decidir`).set('Authorization', gestorSvo.token)
        .send({ decisao: 'NEGADO', justificativa_interna: 'Manter operação após análise' }).expect(200);
      expect((await db('ordens_svo').where({ id: confirmado.body.ordem.id }).first()).status).toBe('AGUARDANDO_ALOCACAO');
    });

    it('SCRUM-268: aceita pedido em triagem sem gerar ordem', async () => {
      const criada = await enviar(corpo(), tentativa()).expect(201);
      const { protocolo, credencial } = criada.body;
      const { id } = await solicitacaoPorProtocolo(protocolo);
      criadas.push(id);
      const versao = (await consultar(protocolo, credencial).expect(200)).body.versao;
      await request(app).post(`${URL_EXTERNA}/pedido-cancelamento`).set('Idempotency-Key', tentativa().chave)
        .send({ protocolo, credencial, versao, motivo: 'Atendimento dispensado pelo cidadão' }).expect(200);
      await request(app).patch(`/api/solicitacoes-svo/${id}/pedido-cancelamento/decidir`).set('Authorization', gestorSvo.token)
        .send({ decisao: 'ACEITO', justificativa_interna: 'Análise operacional favorável' }).expect(200);
      const consulta = await consultar(protocolo, credencial).expect(200);
      expect(consulta.body).toMatchObject({ status: 'CANCELADA', pedido_cancelamento: { estado: 'ACEITO' } });
      expect(await db('ordens_svo').where({ solicitacao_id: id })).toHaveLength(0);
    });

    it('SCRUM-268: recusa pública explícita e separada, com validação', async () => {
      const criada = await enviar(corpo(), tentativa()).expect(201);
      const { protocolo, credencial } = criada.body;
      const { id } = await solicitacaoPorProtocolo(protocolo);
      criadas.push(id);
      const recusar = (motivo_recusa_publico?: string | null) => request(app).patch(`/api/solicitacoes-svo/${id}/recusar`)
        .set('Authorization', gestorSvo.token).send({ motivo_recusa: 'Motivo interno reservado', ...(motivo_recusa_publico === undefined ? {} : { motivo_recusa_publico }) });
      const lerDados = () => db('solicitacoes_svo_dados_externos').where({ solicitacao_id: id }).first();
      const lerCredencial = () => admin('solicitacoes_svo_credenciais_externas').where({ solicitacao_id: id }).first();
      const lerAuditoria = () => db('auditorias').where('acao', 'like', `RECUSOU_SOLICITACAO_SVO id=${id}%`);
      const antes = await lerDados();
      const credencialAntes = await lerCredencial();
      const auditoriaAntes = await lerAuditoria();
      for (const motivo of [undefined, null, '', '   ', 'abc', 'Motivo interno reservado', 'MOTIVO  INTERNO RESERVADO', 'x'.repeat(501)]) {
        await recusar(motivo).expect(400);
      }
      await request(app).patch(`/api/solicitacoes-svo/${id}/recusar`)
        .set('Authorization', solicitante.token).send({ motivo_recusa: 'Motivo interno reservado', motivo_recusa_publico: 'Justificativa pública válida' }).expect(403);
      expect((await solicitacaoPorProtocolo(protocolo)).status).toBe('EM_TRIAGEM');
      expect(await lerDados()).toEqual(antes);
      expect(await lerCredencial()).toEqual(credencialAntes);
      expect(await lerAuditoria()).toEqual(auditoriaAntes);
      expect(await db('solicitacoes_svo_alteracoes_externas').where({ solicitacao_id: id })).toHaveLength(0);
      await recusar('Solicitação não acolhida após análise.').expect(200);
      expect(await lerDados()).toMatchObject({ motivo_recusa_publico: 'Solicitação não acolhida após análise.', versao_dados: antes.versao_dados + 1 });
      expect((await lerDados()).encerrado_operacional_em).not.toBeNull();
      expect((await solicitacaoPorProtocolo(protocolo)).motivo_recusa).toBe('Motivo interno reservado');
      expect(await lerAuditoria()).toHaveLength(auditoriaAntes.length + 1);
      const final = await consultar(protocolo, credencial).expect(200);
      expect(final.body.status).toBe('NAO_ACOLHIDA');
      expect(final.body.mensagem_publica).toContain('Solicitação não acolhida após análise.');
      expect(JSON.stringify(final.body)).not.toContain('Motivo interno reservado');
    });

    it('SCRUM-268 QA: remove complemento e referência com null, preserva omissão e invalida coordenadas', async () => {
      const criada = await enviar(corpo({ complemento_ocorrencia: 'Ala sintética', ponto_referencia: 'Praça sintética', latitude_ocorrencia: -10.9472, longitude_ocorrencia: -37.0731 }), tentativa()).expect(201);
      const { protocolo, credencial } = criada.body;
      const { id } = await solicitacaoPorProtocolo(protocolo);
      criadas.push(id);
      await request(app).patch(`/api/solicitacoes-svo/${id}/iniciar-analise`).set('Authorization', gestorSvo.token).expect(200);
      const versao = (await consultar(protocolo, credencial).expect(200)).body.versao;
      const chave = tentativa().chave;
      const corrigir = (v: number, k: string, campos: Record<string, unknown>) => request(app)
        .post(`${URL_EXTERNA}/correcao`).set('Idempotency-Key', k).send({ protocolo, credencial, versao: v, ...campos });
      const ler = () => db('solicitacoes_svo_dados_externos').where({ solicitacao_id: id }).first();
      const historico = () => db('solicitacoes_svo_alteracoes_externas').where({ solicitacao_id: id }).orderBy('versao_resultante');
      const auditorias = () => db('auditorias').where('acao', 'like', `CORRIGIU_SOLICITACAO_EXTERNA_SVO id=${id} %`);
      expect(await ler()).toMatchObject({ complemento_ocorrencia: 'Ala sintética', ponto_referencia: 'Praça sintética' });
      expect((await ler()).latitude_ocorrencia).not.toBeNull();
      expect((await ler()).longitude_ocorrencia).not.toBeNull();
      for (const campo of ['telefone_solicitante', 'email_solicitante', 'local_ocorrencia', 'numero_imovel']) {
        await corrigir(versao, tentativa().chave, { [campo]: null }).expect(400);
      }
      expect((await ler()).versao_dados).toBe(versao);
      const primeiro = await corrigir(versao, chave, { complemento_ocorrencia: null }).expect(200);
      expect(primeiro.body.versao).toBe(versao + 1);
      expect(await ler()).toMatchObject({ complemento_ocorrencia: null, ponto_referencia: 'Praça sintética', latitude_ocorrencia: null, longitude_ocorrencia: null });
      expect(await solicitacaoPorProtocolo(protocolo)).toMatchObject({ local_lat: null, local_lng: null });
      await corrigir(versao, chave, { complemento_ocorrencia: null }).expect(200);
      await corrigir(versao, chave, { ponto_referencia: null }).expect(409);
      await corrigir(versao, tentativa().chave, { ponto_referencia: null }).expect(409);
      expect(await historico()).toHaveLength(1);
      expect(await auditorias()).toHaveLength(1);
      const segundo = await corrigir(versao + 1, tentativa().chave, { ponto_referencia: null }).expect(200);
      expect(segundo.body.versao).toBe(versao + 2);
      expect(await ler()).toMatchObject({ complemento_ocorrencia: null, ponto_referencia: null, latitude_ocorrencia: null, longitude_ocorrencia: null, versao_dados: versao + 2 });
      const registros = await historico();
      expect(registros.map(r => r.campos_alterados)).toEqual([['complemento_ocorrencia'], ['ponto_referencia']]);
      expect(await auditorias()).toHaveLength(2);
      expect(JSON.stringify([registros, primeiro.body, segundo.body])).not.toMatch(/Ala sintética|Praça sintética/);
    });

    it('SCRUM-268 QA: consulta recusa externa histórica sem justificativa pública', async () => {
      const criada = await enviar(corpo(), tentativa()).expect(201);
      const { protocolo, credencial } = criada.body;
      const { id } = await solicitacaoPorProtocolo(protocolo);
      criadas.push(id);
      // Fixture histórica deliberada: não usa o endpoint novo, que exige os dois motivos.
      await admin.transaction(async trx => {
        await trx('solicitacoes_svo').where({ id }).update({ status: 'RECUSADA', motivo_recusa: 'SENTINELA_INTERNA_LEGADA' });
        await trx('solicitacoes_svo_dados_externos').where({ solicitacao_id: id }).update({ encerrado_operacional_em: trx.fn.now() });
      });
      const consulta = await consultar(protocolo, credencial).expect(200);
      expect(consulta.body).toMatchObject({ status: 'NAO_ACOLHIDA', mensagem_publica: 'A solicitação foi analisada e não pôde ser acolhida pelo SVO.' });
      expect(JSON.stringify(consulta.body)).not.toContain('SENTINELA_INTERNA_LEGADA');
    });

    it('cria, perde a resposta, repete, recupera o mesmo comprovante e consulta pelo acompanhamento real', async () => {
      const t = tentativa();
      const perdida = await enviar(corpo(), t); // 1-2: criou e commitou; o cidadão não recebeu a resposta
      expect(perdida.status).toBe(201);
      const s = await solicitacaoPorProtocolo(perdida.body.protocolo);
      criadas.push(s.id);

      const repetida = await enviar(corpo(), t); // 3-5: repetição dentro da janela recupera o mesmo comprovante
      expect(repetida.status).toBe(200);
      expect(repetida.body.protocolo).toBe(perdida.body.protocolo);
      expect(repetida.body.credencial).toBe(perdida.body.credencial);

      // 6: a API de acompanhamento da SCRUM-266 aceita a credencial emitida pelo endpoint público
      const consulta = await consultar(repetida.body.protocolo, repetida.body.credencial);
      expect(consulta.status).toBe(200);
      expect(consulta.headers['cache-control']).toContain('no-store');
      expect(consulta.body).toMatchObject({ protocolo: repetida.body.protocolo, status: 'RECEBIDA', status_label: 'Recebida' });
      expect(JSON.stringify(consulta.body)).not.toMatch(/Sentinela|52998224725|example\.com/);
      expect((await consultar(repetida.body.protocolo, 'x'.repeat(43))).status).toBe(401);

      // 7: um único chamado e um S1 lógico por destinatário
      expect(await db('solicitacoes_svo').where({ protocolo: perdida.body.protocolo })).toHaveLength(1);
      expect(await db('solicitacoes_svo_credenciais_externas').where({ solicitacao_id: s.id })).toHaveLength(1);
      expect((await avisosS1(s.id)).map((a) => a.usuario_id)).toEqual(await audienciaEsperada());
    });

    it('persiste o marco de triagem para outro gestor, sem expor dados externos protegidos', async () => {
      const externa = await enviar(corpo(), tentativa()).expect(201);
      const { id } = await solicitacaoPorProtocolo(externa.body.protocolo);
      criadas.push(id);
      const base = '/api/solicitacoes-svo';
      const detalhe = (token: string) => request(app).get(`${base}/${id}`).set('Authorization', token);
      const iniciar = (token: string) => request(app).patch(`${base}/${id}/iniciar-analise`).set('Authorization', token);
      const gestorSemUnidade = await conta(admin, 'GESTOR_SVO');
      await admin('gestores_unidades').where({ usuario_id: gestorSemUnidade.id }).delete();
      await detalhe(gestorSemUnidade.token).expect(403);
      await iniciar(gestorSemUnidade.token).expect(403);
      await iniciar(solicitante.token).expect(403);
      expect((await detalhe(gestorSvo.token).expect(200)).body.analise_iniciada_em).toBeNull();

      const [primeira, segunda] = await Promise.all([
        iniciar(administrador.token).expect(200),
        iniciar(gestorSvo.token).expect(200),
      ]);
      const marco = primeira.body.analise_iniciada_em;
      expect(Date.parse(marco)).toBeGreaterThan(0);
      expect(segunda.body.analise_iniciada_em).toBe(marco);
      const persistido = await detalhe(gestorSvo.token).expect(200);
      expect(persistido.body.analise_iniciada_em).toBe(marco);
      const fila = await request(app).get(base).set('Authorization', gestorSvo.token).expect(200);
      const item = fila.body.dados.find((s: { id: number }) => s.id === id);
      expect(item).toMatchObject({ id, canal_origem: 'EXTERNA' });
      expect(item).not.toHaveProperty('analise_iniciada_em');
      expect(JSON.stringify([item, persistido.body])).not.toMatch(/Sentinela|52998224725|example\.com/);

      const confirmar = () => request(app).patch(`${base}/${id}/confirmar`).set('Authorization', gestorSvo.token);
      const confirmacoes = await Promise.all([confirmar(), confirmar()]);
      expect(confirmacoes.map(({ status }) => status).sort()).toEqual([200, 201]);
      expect(confirmacoes[0]!.body.ordem.id).toBe(confirmacoes[1]!.body.ordem.id);
      expect((await detalhe(administrador.token).expect(200)).body.analise_iniciada_em).toBe(marco);
      await iniciar(gestorSvo.token).expect(409);
    });

    it('devolve conflito se o marco externo não for gravado e preserva o legado interno', async () => {
      const criada = await enviar(corpo(), tentativa()).expect(201);
      const externa = await solicitacaoPorProtocolo(criada.body.protocolo);
      const [interna] = await admin('solicitacoes_svo').insert({
        registrante_id: gestorSvo.id, dados_solicitante: 'Interno sintético',
        local_ocorrencia: 'Rua Teste', status: 'EM_TRIAGEM', material_sensivel: false,
      }).returning('id');
      criadas.push(externa.id, interna.id);
      // Simula uma escrita sem alteração sem remover linhas protegidas por integridade referencial.
      vi.spyOn(acompanhamentoExternoSvoModel, 'registrarInicioAnalise').mockResolvedValue(false);
      for (const { id } of [externa, interna]) {
        const url = `/api/solicitacoes-svo/${id}`;
        const detalhe = await request(app).get(url).set('Authorization', gestorSvo.token).expect(200);
        expect(detalhe.body.analise_iniciada_em).toBeNull();
        await request(app).patch(`${url}/iniciar-analise`).set('Authorization', gestorSvo.token).expect(409);
      }
    });

    it('percorre os sete estados públicos com as transições operacionais reais', async () => {
      const criar = async () => {
        const resposta = await enviar(corpo(), tentativa()).expect(201);
        const { id } = await solicitacaoPorProtocolo(resposta.body.protocolo);
        criadas.push(id);
        return {
          id,
          estado: async (status: string) => {
            const respostaPublica = await consultar(resposta.body.protocolo, resposta.body.credencial).expect(200);
            expect(respostaPublica.body.status).toBe(status);
            return respostaPublica.body;
          },
        };
      };
      const emAtendimento = await criar();
      await emAtendimento.estado('RECEBIDA');
      const fluxo = (id: number, acao: string) => request(app)
        .patch('/api/solicitacoes-svo/' + id + '/' + acao).set('Authorization', gestorSvo.token);
      const confirmar = async (id: number) => {
        await fluxo(id, 'confirmar').expect(201);
        return db('ordens_svo').where({ solicitacao_id: id }).first('id');
      };
      await fluxo(emAtendimento.id, 'iniciar-analise').expect(200);
      await emAtendimento.estado('EM_ANALISE');
      const ordem = await confirmar(emAtendimento.id);
      await emAtendimento.estado('CONFIRMADA');

      const condutor = await conta(admin, 'MOTORISTA_SVO');
      const integrante = await conta(admin, 'INTEGRANTE_SVO');
      const chave = nonce();
      const [veiculo] = await admin('veiculos').insert({
        placa: 'T' + chave, modelo: 'Veículo sintético', tipo_frota: 'SVO',
        capacidade_maxima: 4, lotacao_cabine: 3, status: 'DISPONIVEL',
      }).returning('id');
      const [motorista] = await admin('motoristas').insert({
        usuario_id: condutor.id, numero_cnh: chave, categoria_cnh: 'B',
        validade_cnh: '2099-12-31', tipo_motorista: 'SVO', status: 'DISPONIVEL',
      }).returning('id');
      const [equipe] = await admin('equipes_svo').insert({ nome_equipe: 'Equipe sintética ' + chave }).returning('id');
      await admin('equipes_svo_integrantes').insert({
        equipe_id: equipe.id, usuario_id: integrante.id, vinculado_em: new Date(),
      });
      await request(app).post('/api/viagens').set('Authorization', gestorSvo.token).send({
        tipo_operacao: 'SVO', solicitacao_id: emAtendimento.id, veiculo_id: veiculo.id,
        motorista_id: motorista.id, equipe_id: equipe.id, integrantes_ids: [integrante.id],
        inicio_previsto: new Date(Date.now() + 60_000).toISOString(),
        fim_previsto: new Date(Date.now() + 3_600_000).toISOString(),
      }).expect(200);
      expect((await db('solicitacoes_svo').where({ id: emAtendimento.id }).first()).status).toBe('EM_ANDAMENTO');
      await emAtendimento.estado('CONFIRMADA');

      // Avança somente a janela da fixture para exercitar a liberação e saída reais sem esperar um minuto.
      await admin('ordens_svo').where({ id: ordem.id }).update({ inicio_previsto: new Date(Date.now() - 60_000) });
      const motoristaNaOrdem = (caminho: string) => request(app).patch('/api/viagens/' + caminho)
        .set('Authorization', condutor.token);
      await motoristaNaOrdem(ordem.id + '/iniciar').send({ tipo_operacao: 'SVO', km_inicial: 10 }).expect(200);
      await emAtendimento.estado('EM_ANDAMENTO');
      await motoristaNaOrdem('ordens-svo/' + ordem.id + '/chegar-local').expect(200);
      await emAtendimento.estado('EM_ANDAMENTO');
      await motoristaNaOrdem(ordem.id + '/finalizar').send({ tipo_operacao: 'SVO', km_final: 20 }).expect(200);
      const encerrada = await emAtendimento.estado('CONCLUIDA');
      expect(Date.parse(encerrada.consulta_disponivel_ate) - Date.parse(encerrada.encerrada_em)).toBe(30 * 86_400_000);

      const recusada = await criar();
      await fluxo(recusada.id, 'recusar').send({ motivo_recusa: 'Justificativa interna sintética', motivo_recusa_publico: 'Atendimento não acolhido após análise.' }).expect(200);
      const naoAcolhida = await recusada.estado('NAO_ACOLHIDA');
      expect(JSON.stringify(naoAcolhida)).not.toContain('Justificativa interna sintética');
      const cancelada = await criar();
      const ordemCancelada = await confirmar(cancelada.id);
      await request(app).patch('/api/viagens/' + ordemCancelada.id + '/cancelar')
        .set('Authorization', gestorSvo.token).send({ tipo_operacao: 'SVO', cancelar_solicitacao: true }).expect(200);
      await cancelada.estado('CANCELADA');
    });

    it('o endpoint de recuperação da SCRUM-266 devolve o mesmo comprovante (payload original)', async () => {
      const t = tentativa();
      const criada = await enviar(corpo(), t);
      expect(criada.status).toBe(201);
      criadas.push((await solicitacaoPorProtocolo(criada.body.protocolo)).id);

      const recuperada = await request(app)
        .post(`${URL_EXTERNA}/recuperar-comprovante`)
        .set({ 'Idempotency-Key': t.chave, 'X-Prova-Tentativa': t.prova })
        .send({ payload: corpo() });
      expect(recuperada.status).toBe(200);
      expect(recuperada.body.protocolo).toBe(criada.body.protocolo);
      expect(recuperada.body.credencial).toBe(criada.body.credencial);
    });

    it('janela de recuperação expirada: não devolve a credencial nem cria novo chamado', async () => {
      const t = tentativa();
      const criada = await enviar(corpo(), t);
      expect(criada.status).toBe(201);
      criadas.push((await solicitacaoPorProtocolo(criada.body.protocolo)).id);
      const antes = await contarExternas();

      const dados = solicitacaoSvoExternaSchema.parse(corpo());
      const depoisDaJanela = new Date(Date.now() + 16 * 60 * 1000);
      await expect(
        solicitacaoSvoExternaService.registrar(dados, { chaveIdempotencia: t.chave, provaTentativa: t.prova }, { agora: depoisDaJanela }),
      ).rejects.toMatchObject({ statusCode: 401, codigo: 'CREDENCIAL_EXTERNA_INVALIDA' });
      expect(await contarExternas()).toBe(antes);
    });

    it('bloqueia consulta e recuperação em conexões separadas até a revogação concluir', async () => {
      const t = tentativa();
      const criada = await enviar(corpo(), t);
      expect(criada.status).toBe(201);
      const s = await solicitacaoPorProtocolo(criada.body.protocolo);
      criadas.push(s.id);
      const revogacao = await db.transaction();
      const consulta = await db.transaction();
      const recuperacao = await db.transaction();
      try {
        const { rows: [{ pid: pidConsulta }] } = await consulta.raw('SELECT pg_backend_pid() AS pid');
        const { rows: [{ pid: pidRecuperacao }] } = await recuperacao.raw('SELECT pg_backend_pid() AS pid');
        expect(pidConsulta).not.toBe(pidRecuperacao);
        await acompanhamentoExternoSvoModel.revogarCredencial(s.id, 'revogação sintética', new Date(), revogacao);
        const acessos = Promise.allSettled([
          acompanhamentoExternoSvoService.consultarAcompanhamentoPublico(
            criada.body.protocolo, criada.body.credencial, { conexao: consulta },
          ).finally(() => consulta.rollback()),
          acompanhamentoExternoSvoService.recuperarComprovanteTentativa({
            chaveIdempotencia: t.chave,
            provaTentativa: t.prova,
            payloadNormalizado: solicitacaoSvoExternaSchema.parse(corpo()),
          }, recuperacao).finally(() => recuperacao.rollback()),
        ]);
        await vi.waitFor(async () => {
          const { rows: [bloqueios] } = await admin.raw(
            'SELECT cardinality(pg_blocking_pids(?)) AS consulta, cardinality(pg_blocking_pids(?)) AS recuperacao',
            [pidConsulta, pidRecuperacao],
          );
          expect(bloqueios.consulta).toBeGreaterThan(0);
          expect(bloqueios.recuperacao).toBeGreaterThan(0);
        });
        await revogacao.commit();
        expect(await acessos).toEqual([
          { status: 'rejected', reason: expect.objectContaining({ statusCode: 401 }) },
          { status: 'rejected', reason: expect.objectContaining({ statusCode: 401 }) },
        ]);
        const envelope = await admin('solicitacoes_svo_recuperacoes_tentativa').where({ solicitacao_id: s.id }).first();
        expect(envelope).toMatchObject({ envelope_cifrado: null, descartada_em: expect.any(Date) });
      } finally {
        await Promise.all([revogacao, consulta, recuperacao].map(async (trx) => {
          if (!trx.isCompleted()) await trx.rollback();
        }));
      }
    });

    it('credencial revogada: a repetição responde 401 uniforme e não cria novo chamado', async () => {
      const t = tentativa();
      const criada = await enviar(corpo(), t);
      expect(criada.status).toBe(201);
      const s = await solicitacaoPorProtocolo(criada.body.protocolo);
      criadas.push(s.id);
      await admin('solicitacoes_svo_credenciais_externas')
        .where({ solicitacao_id: s.id })
        .update({ revogada_em: admin.fn.now(), revogada_motivo: 'teste de revogacao', atualizado_em: admin.fn.now() });
      const antes = await contarExternas();

      const repetida = await enviar(corpo(), t);
      expect(repetida.status).toBe(401);
      expect(repetida.body.codigo).toBe('CREDENCIAL_EXTERNA_INVALIDA');
      expect((await consultar(criada.body.protocolo, criada.body.credencial)).status).toBe(401);
      expect(await contarExternas()).toBe(antes);
    });

    it('rotação de chaves: a tentativa antiga continua recuperável com a versão com que foi emitida', async () => {
      const t = tentativa();
      const original = env.credencialExternaSvo;
      const criada = await enviar(corpo(), t);
      expect(criada.status).toBe(201);
      criadas.push((await solicitacaoPorProtocolo(criada.body.protocolo)).id);

      const mutavel = env as unknown as { credencialExternaSvo: typeof original };
      mutavel.credencialExternaSvo = {
        ...original,
        versaoAtual: original.versaoAtual + 1,
        segredoAtual: `rotacao-${nonce()}${nonce()}`.padEnd(48, 'r'),
        segredosAnteriores: { ...original.segredosAnteriores, [original.versaoAtual]: original.segredoAtual },
      };
      try {
        const recuperada = await enviar(corpo(), t);
        expect(recuperada.status).toBe(200);
        expect(recuperada.body.credencial).toBe(criada.body.credencial);
        expect((await consultar(criada.body.protocolo, criada.body.credencial)).status).toBe(200);

        // Tentativa nova já nasce com a versão nova
        const nova = await enviar(corpo(), tentativa());
        expect(nova.status).toBe(201);
        const linha = await solicitacaoPorProtocolo(nova.body.protocolo);
        criadas.push(linha.id);
        const credencial = await db('solicitacoes_svo_credenciais_externas').where({ solicitacao_id: linha.id }).first();
        expect(credencial.versao_credencial).toBe(original.versaoAtual + 1);
      } finally {
        mutavel.credencialExternaSvo = original;
      }
    });

    it('falha transacional da SCRUM-266 desfaz o chamado inteiro', async () => {
      const t = tentativa();
      const antes = await contarExternas();
      vi.spyOn(acompanhamentoExternoSvoService, 'emitirCredencialNaTransacao').mockRejectedValueOnce(new Error('falha simulada'));
      vi.spyOn(console, 'error').mockImplementation(() => {});

      expect((await enviar(corpo(), t)).status).toBe(500);
      expect(await contarExternas()).toBe(antes);
      expect(await db('solicitacoes_svo_credenciais_externas').where({ chave_idempotencia_criacao: t.chave })).toHaveLength(0);
    });
  });

  it('flag desligada bloqueia sem gravar nada', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({ PORTAL_SVO_ATIVO: 'false' });
    const antes = await contarExternas();
    const resposta = await enviar(corpo(), tentativa());
    expect(resposta.status).toBe(404);
    expect(await contarExternas()).toBe(antes);
  });

  it('campos inválidos e corpo acima do teto não gravam nada', async () => {
    const antes = await contarExternas();
    expect((await enviar(corpo({ cpf_solicitante: '529.982.247-26' }), tentativa())).status).toBe(400);
    expect((await enviar(corpo({ status: 'CONFIRMADA' }), tentativa())).status).toBe(400);
    expect((await enviar(corpo({ descricao_ocorrencia: 'a'.repeat(150_000) }), tentativa())).status).toBe(413);
    expect(await contarExternas()).toBe(antes);
  });

  it('o registro interno continua válido: registrante do usuário, canal INTERNA e sem protocolo', async () => {
    const resposta = await request(app).post('/api/solicitacoes-svo').set('Authorization', gestorSvo.token)
      .send({ dados_solicitante: 'Familiar Sintetico', local_ocorrencia: 'Rua Interna Sintetica' });
    expect(resposta.status).toBe(201);
    criadas.push(resposta.body.id);
    const s = await db('solicitacoes_svo').where({ id: resposta.body.id }).first();
    expect(s).toMatchObject({ registrante_id: gestorSvo.id, canal_origem: 'INTERNA', protocolo: null, status: 'EM_TRIAGEM' });
    const recusar = (dados: object) => request(app).patch(`/api/solicitacoes-svo/${s.id}/recusar`).set('Authorization', gestorSvo.token).send(dados);
    await recusar({ motivo_recusa: 'Justificativa interna legada', motivo_recusa_publico: 'Campo público indevido' }).expect(400);
    expect((await db('solicitacoes_svo').where({ id: s.id }).first()).status).toBe('EM_TRIAGEM');
    await recusar({ motivo_recusa: 'Justificativa interna legada' }).expect(200);
    expect((await db('solicitacoes_svo').where({ id: s.id }).first())).toMatchObject({ status: 'RECUSADA', motivo_recusa: 'Justificativa interna legada' });
  });

  it('S1 com oráculo independente RBAC: cobre classes padrão, personalizadas, associação SVO, inativas, removidas e revogação sem PII', async () => {
    const svo = await admin('unidades').where({ nome: 'SVO' }).first('id');
    const permSvo = await admin('permissoes').where({ codigo: 'solicitacoes_svo.consultar' }).first('id');
    const permAdm = await admin('permissoes').where({ codigo: 'veiculos.consultar' }).first('id');
    const sufixo = randomBytes(4).toString('hex');

    const criarClasse = async (nome: string, estado: 'ATIVO' | 'DESATIVADO', concessoes: Array<{ pid: number; op: string; alc: string }>) => {
      const [c] = await admin('perfis_acesso').insert({ nome: `${nome} ${sufixo}`, descricao: 'Oráculo S1', estado }).returning('id');
      for (const item of concessoes) {
        await admin('perfil_permissoes').insert({ perfil_acesso_id: c.id, permissao_id: item.pid, operacao: item.op, alcance: item.alc });
      }
      return Number(c.id);
    };
    const criarContaClasse = async (classeId: number, opcoes: { ativo?: boolean; removido?: boolean; associarSvo?: boolean } = {}) => {
      const [u] = await admin('usuarios').insert({
        nome: `Oraculo S1 ${randomBytes(3).toString('hex')}`,
        email: `s1-${randomBytes(5).toString('hex')}@example.invalid`,
        senha: 'hash-nao-usado-no-teste',
        perfil: 'PERSONALIZADO',
        tipo_usuario: 'PERSONALIZADO',
        perfil_acesso_id: classeId,
        ativo: opcoes.ativo ?? true,
      }).returning('id');
      if (opcoes.associarSvo) {
        await admin('gestores_unidades').insert({ unidade_id: svo.id, usuario_id: u.id });
      }
      if (opcoes.removido) {
        await admin('usuarios').where({ id: u.id }).update({
          ativo: false,
          email: `removido+${u.id}@arquivado.fsph.invalid`,
          removido_em: admin.fn.now(),
          removido_por: administrador.id,
          motivo_remocao: 'Arquivamento sintético oráculo S1',
          email_removido_sha256: randomBytes(32).toString('hex'),
        });
      }
      return Number(u.id);
    };

    const classeSvoUnidades = await criarClasse('S1 SVO Unidades', 'ATIVO', [{ pid: permSvo.id, op: 'SVO', alc: 'UNIDADES' }]);
    const classeSvoOperacao = await criarClasse('S1 SVO Operacao', 'ATIVO', [{ pid: permSvo.id, op: 'SVO', alc: 'OPERACAO' }]);
    const classeSomenteAdm = await criarClasse('S1 Somente ADM', 'ATIVO', [{ pid: permAdm.id, op: 'ADM', alc: 'OPERACAO' }]);
    const classeDesativada = await criarClasse('S1 Classe Desativada', 'ATIVO', [{ pid: permSvo.id, op: 'SVO', alc: 'OPERACAO' }]);

    const [gestorSvoSemUnidade] = await admin('usuarios').insert({
      nome: `Gestor SVO Sem Unidade ${sufixo}`,
      email: `gsvo-sem-${sufixo}@example.invalid`,
      senha: 'hash-nao-usado-no-teste',
      perfil: 'GESTOR_SVO',
      tipo_usuario: 'GESTOR_SVO',
      ativo: true,
    }).returning('id');

    const persSvoAssociado = await criarContaClasse(classeSvoUnidades, { associarSvo: true });
    const persSvoSemUnidade = await criarContaClasse(classeSvoUnidades, { associarSvo: false });
    const persSvoOperacao = await criarContaClasse(classeSvoOperacao);
    const persSemCapacidadeSvo = await criarContaClasse(classeSomenteAdm, { associarSvo: false });
    const persInativo = await criarContaClasse(classeSvoUnidades, { ativo: false, associarSvo: true });
    const persRemovido = await criarContaClasse(classeSvoUnidades, { ativo: false, removido: true, associarSvo: true });
    const persClasseDesativada = await criarContaClasse(classeDesativada);
    // D08: o banco impede desativar classe ainda em uso; após realocar a conta para classe sem SVO, desativa-se a classe.
    await expect(
      admin('perfis_acesso').where({ id: classeDesativada }).update({ estado: 'DESATIVADO' }),
    ).rejects.toMatchObject({ code: '23503' });
    await admin('usuarios').where({ id: persClasseDesativada }).update({ perfil_acesso_id: classeSomenteAdm });
    await admin('perfis_acesso').where({ id: classeDesativada }).update({ estado: 'DESATIVADO' });

    const usuariosCriados = [
      Number(gestorSvoSemUnidade.id),
      persSvoAssociado,
      persSvoSemUnidade,
      persSvoOperacao,
      persSemCapacidadeSvo,
      persInativo,
      persRemovido,
      persClasseDesativada,
    ];

    try {
      const res1 = await enviar(corpo(), tentativa());
      expect(res1.status).toBe(201);
      const s1 = await solicitacaoPorProtocolo(res1.body.protocolo);
      criadas.push(s1.id);

      const avisos1 = await avisosS1(s1.id);
      const ids1 = avisos1.map((a) => Number(a.usuario_id));
      // Sem duplicatas
      expect(new Set(ids1).size).toBe(ids1.length);
      // Positivos obrigatórios (oráculo independente)
      for (const positivo of [administrador.id, gestorSvo.id, persSvoAssociado, persSvoOperacao]) {
        expect(ids1).toContain(positivo);
      }
      // Negativos obrigatórios (oráculo independente)
      for (const negativo of [
        administradorInativo.id,
        solicitante.id,
        Number(gestorSvoSemUnidade.id),
        persSvoSemUnidade,
        persSemCapacidadeSvo,
        persInativo,
        persRemovido,
        persClasseDesativada,
      ]) {
        expect(ids1).not.toContain(negativo);
      }
      // Ausência de PII na notificação
      expect(JSON.stringify(avisos1)).not.toMatch(/Rua Ficticia|52998224725|Sentinela|Falecido/);

      // Revogação efetiva de permissão: remove solicitacoes_svo.consultar de classeSvoOperacao e testa novo S1
      await admin('perfil_permissoes').where({ perfil_acesso_id: classeSvoOperacao, permissao_id: permSvo.id }).delete();
      const res2 = await enviar(corpo(), tentativa());
      expect(res2.status).toBe(201);
      const s2 = await solicitacaoPorProtocolo(res2.body.protocolo);
      criadas.push(s2.id);

      const ids2 = (await avisosS1(s2.id)).map((a) => Number(a.usuario_id));
      expect(ids2).not.toContain(persSvoOperacao);
      expect(ids2).toContain(persSvoAssociado);
    } finally {
      await admin('notificacao_outbox').whereIn('usuario_id', usuariosCriados).delete();
      await admin('notificacoes').whereIn('usuario_id', usuariosCriados).delete();
      await admin('gestores_unidades').whereIn('usuario_id', usuariosCriados).delete();
      await admin('usuarios').whereIn('id', usuariosCriados.filter((id) => id !== persRemovido)).delete();
    }
  });
});
