import knex from 'knex';
import { createHmac, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { ipKeyGenerator } from 'express-rate-limit';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { configNotificacoes } from '../config/notificacoes';
import { carregarRecursosOperacionais } from '../config/recursosOperacionais';
import { PERFIS } from '../constants/perfis';
import { AppError } from '../errors/AppError';
import {
  limitarEscrita,
  limitarLeitura,
  limitarPortalSvoAuxiliarEscrita,
  limitarPortalSvoAuxiliarLeitura,
  limitarPortalSvoCadastro,
} from '../middlewares/limitarTentativasLogin';
import { executarLimpezaCotasExpiradas } from '../middlewares/protegerPortalSvo';
import type { Usuario } from '../models/usuarioModel';
import { authService } from '../services/authService';
import { acompanhamentoExternoSvoService } from '../services/acompanhamentoExternoSvoService';
import { EVENTO_SVO_S1 } from '../services/notificacaoSvoService';
import { limitarTentativasAcompanhamentoExterno } from '../routes/acompanhamentoExternoSvoRoutes';

const PUBLICO = '/api/portal-svo/mapas';
const FORMULARIO = '/api/solicitacoes-svo/externas';
const tabela = 'limites_portal_svo';
const recursosAnteriores = env.recursosOperacionais;
const portalAtivo = { PORTAL_SVO_ATIVO: 'true', MAPAS_SVO_ATIVOS: 'true' };
const executarPostgres = process.env.PORTAL_SVO_POSTGRES_TESTS === '1';

afterEach(() => {
  env.recursosOperacionais = recursosAnteriores;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('mantém o mapa público desligado e as rotas internas autenticadas', async () => {
  env.recursosOperacionais = carregarRecursosOperacionais({
    PORTAL_SVO_ATIVO: 'true',
    MAPAS_SVO_ATIVOS: 'false',
  });
  await request(app).get(PUBLICO + '/buscar?cep=49000-000').expect(404).expect('Cache-Control', 'private, no-store');
  await request(app).get('/api/mapas/buscar?cep=49000-000').expect(401);
  env.recursosOperacionais = carregarRecursosOperacionais({ PORTAL_SVO_ATIVO: 'false' });
  await request(app).post(FORMULARIO).send({}).expect(404).expect('Cache-Control', 'private, no-store');
});

describe.skipIf(!executarPostgres)('portal SVO por HTTP com PostgreSQL descartável', () => {
  const http = vi.fn<typeof fetch>();
  const cliente = (ip: string) => request(app).get(PUBLICO + '/reverso?lat=0&lon=0').set('X-Forwarded-For', ip);
  const appTrustProxy = app.get('trust proxy');
  const admin = knex({
    client: 'pg',
    pool: { min: 0, max: 1 },
    connection: {
      host: process.env.POSTGRES_HOST,
      port: Number(process.env.POSTGRES_PORT ?? 5432),
      database: process.env.POSTGRES_DB,
      user: process.env.POSTGRES_MIGRATION_USER || process.env.POSTGRES_USER,
      password: process.env.POSTGRES_MIGRATION_PASSWORD || process.env.POSTGRES_PASSWORD,
    },
  });

  beforeAll(async () => {
    if (!['localhost', '127.0.0.1'].includes(process.env.POSTGRES_HOST ?? '') ||
        !process.env.POSTGRES_DB?.endsWith('_teste') || !process.env.POSTGRES_APP_USER) {
      throw new Error('Os testes exigem PostgreSQL local descartável com sufixo _teste e POSTGRES_APP_USER.');
    }
    const { rows } = await db.raw('SELECT current_user');
    expect(rows[0].current_user).toBe(process.env.POSTGRES_APP_USER);
  });

  beforeEach(async () => {
    env.recursosOperacionais = carregarRecursosOperacionais(portalAtivo);
    app.set('trust proxy', 1);
    await db(tabela).delete();
    http.mockReset().mockImplementation(async () => Response.json({ type: 'FeatureCollection', features: [] }));
    vi.stubGlobal('fetch', http);
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    app.set('trust proxy', appTrustProxy);
  });

  afterAll(async () => {
    await Promise.all([db.destroy(), admin.destroy()]);
  });

  it('expõe CEP e reverso e rejeita texto livre, parâmetros internos e roteirização', async () => {
    await request(app).get(PUBLICO + '/buscar?q=texto+reservado').expect(400);
    await request(app).get(PUBLICO + '/buscar?cep=49000-000&operacao=SVO').expect(400);
    await request(app).get(PUBLICO + '/rota?pontos=0,0&pontos=1,1').expect(404);
    await request(app).get(PUBLICO + '/reverso?lat=0&lon=' + '1'.repeat(520)).expect(414);
    expect(http).not.toHaveBeenCalled();
    await cliente('203.0.113.10').expect(200).expect('Cache-Control', 'private, no-store');
    expect(http).toHaveBeenCalledTimes(1);
    expect(String(http.mock.calls[0]![0])).toContain('/reverse?');
  });

  it('respeita NAT, cota por IP e cota global efetiva no banco', async () => {
    const ip = '203.0.113.20';
    await cliente(ip).expect(200);
    await cliente(ip).expect(200);
    const chaveIp = createHmac('sha256', env.jwtSecret).update('portal-svo:' + ip).digest('hex');
    await db.raw(`INSERT INTO limites_portal_svo (expira_em, escopo, total)
      SELECT (floor(extract(epoch FROM clock_timestamp()) / 60) + j) * 60, ?, 12
      FROM generate_series(1, 2) j
      ON CONFLICT (expira_em, escopo) DO UPDATE SET total = excluded.total`, ['geocodificar:' + chaveIp]);
    await cliente('203.0.113.20').set('X-Vercel-Forwarded-For', '198.51.100.20').expect(429)
      .expect(({ headers }) => expect(Number(headers['retry-after'])).toBeGreaterThan(0));
    await cliente('203.0.113.21').expect(200);

    // Reserva as janelas corrente e seguinte para o teste poder cruzar o limite do segundo.
    await db.raw(`INSERT INTO limites_portal_svo (expira_em, escopo, total)
      SELECT (floor(extract(epoch FROM clock_timestamp()) / 60) + j) * 60, 'portal:auxiliar:minuto', 240
      FROM generate_series(1, 2) j
      ON CONFLICT (expira_em, escopo) DO UPDATE SET total = excluded.total`);
    await cliente('203.0.113.22').expect(429).expect('Cache-Control', 'private, no-store');
    expect(await db(tabela).where('escopo', 'like', '%203.0.113%')).toEqual([]);

    // Acompanhar e recuperar também aplicam cota por IP individual.
    await db(tabela).delete();
    env.recursosOperacionais = carregarRecursosOperacionais({
      ...portalAtivo,
      ACOMPANHAMENTO_EXTERNO_SVO_ATIVO: 'true',
    });
    const chaveAcomp = createHmac('sha256', env.jwtSecret).update('portal-svo:203.0.113.25').digest('hex');
    await db.raw(`INSERT INTO limites_portal_svo (expira_em, escopo, total)
      SELECT (floor(extract(epoch FROM clock_timestamp()) / 60) + j) * 60, ?, 20
      FROM generate_series(1, 2) j
      ON CONFLICT (expira_em, escopo) DO UPDATE SET total = excluded.total`, ['acompanhar:' + chaveAcomp]);
    await request(app).post(FORMULARIO + '/acompanhamento').set('X-Forwarded-For', '203.0.113.25').send({}).expect(429);
    const chaveRec = createHmac('sha256', env.jwtSecret).update('portal-svo:203.0.113.26').digest('hex');
    await db.raw(`INSERT INTO limites_portal_svo (expira_em, escopo, total)
      SELECT (floor(extract(epoch FROM clock_timestamp()) / 60) + j) * 60, ?, 15
      FROM generate_series(1, 2) j
      ON CONFLICT (expira_em, escopo) DO UPDATE SET total = excluded.total`, ['recuperar:' + chaveRec]);
    await request(app).post(FORMULARIO + '/recuperar-comprovante').set('X-Forwarded-For', '203.0.113.26').send({}).expect(429);
  });

  it('usa o prefixo IPv6 do proxy autorizado e ignora o cabeçalho sem autorização', async () => {
    const segredoAnterior = env.proxySecret;
    const segredo = randomBytes(24).toString('hex');
    env.proxySecret = segredo;
    const chave = (ip: string) => 'geocodificar:' + createHmac('sha256', env.jwtSecret)
      .update('portal-svo:' + ipKeyGenerator(ip)).digest('hex');
    const porProxy = (ip: string) => cliente('203.0.113.42')
      .set('X-Proxy-Secret', segredo).set('X-Vercel-Forwarded-For', ip);
    try {
      await porProxy('2001:db8:1234::1').expect(200);
      await porProxy('2001:db8:1234::2').expect(200);
      await cliente('203.0.113.42').set('X-Proxy-Secret', 'incorreto')
        .set('X-Vercel-Forwarded-For', '2001:db8:5678::1').expect(200);
      expect(await db(tabela).where({ escopo: chave('2001:db8:1234::1') }).sum({ total: 'total' }).first())
        .toEqual({ total: '2' });
      expect(await db(tabela).where({ escopo: chave('203.0.113.42') }).first()).toMatchObject({ total: 1 });
      expect(await db(tabela).where({ escopo: chave('2001:db8:5678::1') }).first()).toBeUndefined();
    } finally {
      env.proxySecret = segredoAnterior;
    }
  });

  it('limpa cotas vencidas em lotes e ignora uma linha bloqueada em outra conexão', async () => {
    await admin(tabela).insert(Array.from({ length: 51 }, (_, indice) => ({
      expira_em: indice + 1, escopo: `teste-vencido:${indice + 1}`, total: 1,
    })));
    const vencidas = () => admin(tabela).where('escopo', 'like', 'teste-vencido:%').orderBy('expira_em');
    await admin.transaction(async (trx) => {
      await trx(tabela).where({ expira_em: 1, escopo: 'teste-vencido:1' }).forUpdate().first();
      await executarLimpezaCotasExpiradas();
      expect(await vencidas().transacting(trx)).toEqual([{ expira_em: '1', escopo: 'teste-vencido:1', total: 1 }]);
    });
    await executarLimpezaCotasExpiradas();
    expect(await vencidas()).toEqual([]);
  });

  it('isola o orçamento reservado do cadastro contra rajadas auxiliares e impede um único IP de derrubar outros hospitais', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({
      ...portalAtivo,
      ACOMPANHAMENTO_EXTERNO_SVO_ATIVO: 'true',
    });
    const corpoAcompValido = { protocolo: 'SVO-20261128-ABCDEFGHJKLM', credencial: 'a'.repeat(43) };
    const corpoCadastroValido = {
      tipo_solicitante: 'PESSOA_FISICA',
      nome_solicitante: 'Hospital Legitimo Teste',
      telefone_solicitante: '(79) 99999-0000',
      email_solicitante: 'hospital@example.invalid',
      cpf_solicitante: '529.982.247-25',
      nome_falecido: 'Falecido Teste Isolamento',
      local_ocorrencia: 'Rua do Hospital Sintetico',
      numero_imovel: '10',
      descricao_ocorrencia: 'Descricao sintetica de isolamento.',
      data_hora_ocorrencia: '2026-01-10T10:00:00-03:00',
      ciencia_aviso_privacidade: true,
      versao_aviso_privacidade: '2026-11-v1',
    };
    const cabecalhosValidos = () => ({
      'Idempotency-Key': `tentativa-iso-${randomBytes(8).toString('hex')}`,
      'X-Prova-Tentativa': randomBytes(32).toString('hex'),
    });

    await db.raw(`INSERT INTO limites_portal_svo (expira_em, escopo, total)
      SELECT (floor(extract(epoch FROM clock_timestamp()) / 10) + j) * 10, 'portal:auxiliar:rajada', 80
      FROM generate_series(1, 2) j`);
    await db.raw(`INSERT INTO limites_portal_svo (expira_em, escopo, total)
      SELECT (floor(extract(epoch FROM clock_timestamp()) / 60) + j) * 60, 'portal:auxiliar:minuto', 240
      FROM generate_series(1, 2) j`);
    await cliente('203.0.113.32').expect(429);
    await request(app).post(FORMULARIO + '/acompanhamento').set('X-Forwarded-For', '203.0.113.32').send(corpoAcompValido).expect(429);
    // Mesmo com o pool auxiliar completamente saturado, o cadastro passa da camada de cota.
    await request(app).post(FORMULARIO).set('X-Forwarded-For', '203.0.113.33').send({}).expect(400);
    expect(http).not.toHaveBeenCalled();

    // Um único IP abusivo enviando 8 requisições inválidas ({} / honeypot) esgota sua própria rajada (6/10s),
    // mas NUNCA consome os contadores globais compartilhados cadastrar:rajada ou cadastrar!
    await db(tabela).delete();
    const ipAbusivo = '203.0.113.35';
    for (let i = 0; i < 6; i++) {
      await request(app).post(FORMULARIO).set('X-Forwarded-For', ipAbusivo).send({}).expect(400);
    }
    await request(app).post(FORMULARIO).set('X-Forwarded-For', ipAbusivo).send({}).expect(429)
      .expect(({ body }) => expect(body.codigo).toBe('PORTAL_LIMITE'));
    expect(await db(tabela).whereIn('escopo', ['cadastrar:rajada', 'cadastrar'])).toEqual([]);

    // Outro hospital legítimo cria normalmente (201) mesmo com o IP abusivo bloqueado na rajada por IP!
    const resHospital = await request(app)
      .post(FORMULARIO)
      .set('X-Forwarded-For', '203.0.113.36')
      .set(cabecalhosValidos())
      .send(corpoCadastroValido)
      .expect(201);
    const criadaHospital = await db('solicitacoes_svo').where({ protocolo: resHospital.body.protocolo }).first('id');
    try {
      // O orçamento reservado global do cadastro também respeita teto próprio de rajada (36/10s) para payloads válidos.
      await db.raw(`INSERT INTO limites_portal_svo (expira_em, escopo, total)
        SELECT (floor(extract(epoch FROM clock_timestamp()) / 10) + j) * 10, 'cadastrar:rajada', 36
        FROM generate_series(1, 2) j
        ON CONFLICT (expira_em, escopo) DO UPDATE SET total = excluded.total`);
      await request(app)
        .post(FORMULARIO)
        .set('X-Forwarded-For', '203.0.113.34')
        .set(cabecalhosValidos())
        .send(corpoCadastroValido)
        .expect(429);
    } finally {
      if (criadaHospital?.id) {
        await admin.transaction(async (trx) => {
          await trx('notificacao_outbox').where({ referencia_tipo: 'SOLICITACAO_SVO', referencia_id: criadaHospital.id }).delete();
          await trx('notificacoes').where({ referencia_tipo: 'SOLICITACAO_SVO', referencia_id: criadaHospital.id }).delete();
          await trx('solicitacoes_svo_recuperacoes_tentativa').where({ solicitacao_id: criadaHospital.id }).delete();
          await trx('solicitacoes_svo_credenciais_externas').where({ solicitacao_id: criadaHospital.id }).delete();
          await trx('solicitacoes_svo_dados_externos').where({ solicitacao_id: criadaHospital.id }).delete();
          await trx('solicitacoes_svo').where({ id: criadaHospital.id }).delete();
        });
      }
    }
  });

  it('não conta 429 da cota nem 503 como falha de credencial no NAT, bloqueia força bruta real e evita gasto de cota após bloqueio', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({
      ...portalAtivo,
      ACOMPANHAMENTO_EXTERNO_SVO_ATIVO: 'true',
    });
    const natIp = '203.0.113.55';
    await limitarTentativasAcompanhamentoExterno.resetKey(ipKeyGenerator(natIp));
    const caminho = FORMULARIO + '/acompanhamento';
    const consultaMock = vi.spyOn(acompanhamentoExternoSvoService, 'consultarAcompanhamentoPublico');
    const corpoValido = { protocolo: 'SVO-20261128-ABCDEFGHJKLM', credencial: 'a'.repeat(43) };

    // 1. Satura cota global do portal e gera 18 respostas 429 (> limite 15 de credenciais).
    await db.raw(`INSERT INTO limites_portal_svo (expira_em, escopo, total)
      SELECT (floor(extract(epoch FROM clock_timestamp()) / 60) + j) * 60, 'acompanhar', 120
      FROM generate_series(1, 2) j`);
    for (let i = 0; i < 18; i++) {
      await request(app).post(caminho).set('X-Forwarded-For', natIp).send(corpoValido).expect(429)
        .expect(({ body }) => expect(body.codigo).toBe('PORTAL_LIMITE'));
    }

    // 2. Gera 5 erros 503 de infraestrutura no mesmo NAT.
    await db(tabela).delete();
    consultaMock.mockRejectedValue(new AppError('Serviço temporariamente indisponível', 503));
    for (let i = 0; i < 5; i++) {
      await request(app).post(caminho).set('X-Forwarded-For', natIp).send(corpoValido).expect(503);
    }

    // 3. Credencial válida no mesmo NAT continua recebendo 200 (zero falso bloqueio).
    consultaMock.mockResolvedValueOnce({
      protocolo: corpoValido.protocolo,
      status: 'RECEBIDA',
      status_label: 'Recebida',
      etapas: [],
      atualizado_em: new Date().toISOString(),
      pode_corrigir: false,
      pode_pedir_cancelamento: false,
    } as never);
    await request(app).post(caminho).set('X-Forwarded-For', natIp).send(corpoValido).expect(200);

    // 4. 15 falhas reais de credencial (401) atingem o bloqueio de força bruta na 16ª tentativa.
    await db(tabela).delete();
    consultaMock.mockRejectedValue(new AppError('Credencial inválida', 401));
    for (let i = 0; i < 15; i++) {
      await request(app).post(caminho).set('X-Forwarded-For', natIp).send(corpoValido).expect(401);
    }
    // 5. Após o IP estar bloqueado por credencial, novas tentativas são barradas em memória ANTES do banco
    //    sem gravar nem consumir nenhuma cota compartilhada (acompanhar / portal:auxiliar:*).
    await db(tabela).delete();
    for (let i = 0; i < 10; i++) {
      await request(app).post(caminho).set('X-Forwarded-For', natIp).send(corpoValido).expect(429)
        .expect(({ body }) => expect(body.erro).toContain('credencial inválida'));
    }
    expect(await db(tabela).select('*')).toEqual([]);
    await limitarTentativasAcompanhamentoExterno.resetKey(ipKeyGenerator(natIp));
  });

  it('cobre ambos os caminhos de acompanhamento com a mesma cota e flag independente', async () => {
    const acompanhamento = FORMULARIO + '/acompanhamento';
    env.recursosOperacionais = carregarRecursosOperacionais({ ACOMPANHAMENTO_EXTERNO_SVO_ATIVO: 'false' });
    await request(app).post(acompanhamento).send({}).expect(404);
    env.recursosOperacionais = carregarRecursosOperacionais({ ACOMPANHAMENTO_EXTERNO_SVO_ATIVO: 'true' });
    await db.raw(`INSERT INTO limites_portal_svo (expira_em, escopo, total)
      SELECT (floor(extract(epoch FROM clock_timestamp()) / 60) + j) * 60, 'acompanhar', 120
      FROM generate_series(1, 2) j`);
    const credencial = 'a'.repeat(43);
    await request(app)
      .post(acompanhamento)
      .send({ protocolo: 'SVO-20261128-ABCDEFGHJKLM', credencial })
      .expect(429)
      .expect('Cache-Control', /no-store/);
    await request(app)
      .get(acompanhamento + '/PROTOCOLO-SINTETICO')
      .set('X-Credencial-Acompanhamento', credencial)
      .expect(429)
      .expect(({ headers }) => expect(Number(headers['retry-after'])).toBeGreaterThan(0));
  });

  it('mantém as vagas da consulta depois do timeout até o trabalho real do controlador terminar', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({ ACOMPANHAMENTO_EXTERNO_SVO_ATIVO: 'true' });
    const timeoutAnterior = env.requestTimeoutMs;
    env.requestTimeoutMs = 1_000;
    let liberar!: () => void;
    const pendente = new Promise<never>((_resolve, rejeitar) => {
      liberar = () => rejeitar(new Error('Falha sintética do processamento'));
    });
    const consulta = vi.spyOn(acompanhamentoExternoSvoService, 'consultarAcompanhamentoPublico')
      .mockReturnValue(pendente);
    const caminho = FORMULARIO + '/acompanhamento';
    const corpo = { protocolo: 'SVO-20261128-ABCDEFGHJKLM', credencial: 'a'.repeat(43) };
    const consultar = () => request(app).post(caminho).send(corpo);
    try {
      await Promise.all(Array.from({ length: 4 }, () => consultar().expect(503)));
      expect(consulta).toHaveBeenCalledTimes(4);
      await consultar().expect(429).expect('Retry-After', '1');
      expect(consulta).toHaveBeenCalledTimes(4);
      consulta.mockRestore();
      liberar();
      await consultar().expect(401);
    } finally {
      env.requestTimeoutMs = timeoutAnterior;
      liberar();
    }
  });

  it('limita concorrência antes de alocar processamento no provedor', async () => {
    let liberar!: () => void;
    const espera = new Promise<void>((resolve) => { liberar = resolve; });
    let iniciou!: () => void;
    const entradas = new Promise<void>((resolve) => { iniciou = resolve; });
    http.mockImplementation(async () => {
      if (http.mock.calls.length === 2) iniciou();
      await espera;
      return Response.json({ type: 'FeatureCollection', features: [] });
    });
    const pendentes = [1, 2].map((lat) => request(app).get(PUBLICO + '/reverso?lon=0&lat=' + lat).then((res) => res));
    try {
      await Promise.race([entradas, Promise.all(pendentes).then(() => { throw new Error('Consultas terminaram cedo.'); })]);
      await cliente('203.0.113.40').expect(429).expect('Retry-After', '1');
    } finally {
      liberar();
      for (const resposta of await Promise.all(pendentes)) expect(resposta.status).toBe(200);
    }
  });

  it('sinaliza duplicidade somente no detalhe autorizado e preserva os chamados', async () => {
    const documento = 'DOC-' + randomBytes(8).toString('hex');
    const ids = await db.transaction(async (trx) => {
      const solicitacoes = [];
      for (const [indice, documentoFalecido] of [documento, documento, documento + '-DISTINTO', null].entries()) {
        const protocolo = 'SVO-' + randomBytes(12).toString('hex').toUpperCase();
        const [{ id }] = await trx('solicitacoes_svo').insert({
          canal_origem: 'EXTERNA', protocolo, dados_solicitante: 'Solicitação externa',
          local_ocorrencia: 'Endereço sintético', status: 'EM_TRIAGEM',
        }).returning('id');
        await trx('solicitacoes_svo_dados_externos').insert({
          solicitacao_id: id, tipo_solicitante: 'PESSOA_FISICA',
          nome_solicitante: 'Pessoa sintética', telefone_solicitante: '(79) 99911-2233',
          email_solicitante: 'sintetico@example.invalid',
          cpf_solicitante: '52998224725', nome_falecido: 'Falecido sintético',
          documento_falecido: documentoFalecido,
          sem_numero_imovel: true, descricao_ocorrencia: 'Ocorrência sintética',
          data_hora_ocorrencia: new Date(Date.UTC(2025, 0, 1, 10, indice)),
          ciencia_aviso_privacidade: true, versao_aviso_privacidade: 'teste',
        });
        await trx('solicitacoes_svo_credenciais_externas').insert({
          solicitacao_id: id, algoritmo_digest: 'SHA-256', chave_idempotencia_criacao: protocolo,
          segredo_digest: randomBytes(32).toString('hex'), payload_criacao_digest: randomBytes(32).toString('hex'),
          prova_tentativa_digest: randomBytes(32).toString('hex'),
        });
        solicitacoes.push(id);
      }
      return solicitacoes;
    });
    const usuariosCriados: number[] = [];
    try {
      const classeAdmin = await admin('perfis_acesso').where({ codigo_legado: 'ADMINISTRADOR' }).first('id');
      const classeMotorista = await admin('perfis_acesso').where({ codigo_legado: 'MOTORISTA_SVO' }).first('id');
      const [contaAdmin] = await admin('usuarios')
        .insert({
          nome: 'Admin Portal Duplicidade',
          email: `admin-dup-${randomBytes(4).toString('hex')}@example.invalid`,
          senha: 'hash-sintetico-teste',
          tipo_usuario: 'ADMINISTRADOR',
          perfil: PERFIS.ADMINISTRADOR,
          perfil_acesso_id: classeAdmin.id,
          ativo: true,
        })
        .returning(['id']);
      const [contaMotorista] = await admin('usuarios')
        .insert({
          nome: 'Motorista Portal Duplicidade',
          email: `mot-dup-${randomBytes(4).toString('hex')}@example.invalid`,
          senha: 'hash-sintetico-teste',
          tipo_usuario: 'MOTORISTA',
          perfil: PERFIS.MOTORISTA_SVO,
          perfil_acesso_id: classeMotorista.id,
          ativo: true,
        })
        .returning(['id']);
      usuariosCriados.push(contaAdmin.id, contaMotorista.id);

      const auth = vi.spyOn(authService, 'usuarioDoToken').mockResolvedValue({
        id: contaAdmin.id, perfil: PERFIS.ADMINISTRADOR, ativo: true,
      } as Usuario);
      const consultar = (id: number) => request(app).get('/api/solicitacoes-svo/' + id)
        .set('Authorization', 'Bearer token-sintetico');
      for (const [indice, id] of ids.entries()) {
        await consultar(id).expect(200).expect(({ body }) => {
          expect(body).toMatchObject({ status: 'EM_TRIAGEM', possivel_duplicidade: indice < 2 });
          expect(JSON.stringify(body)).not.toContain(documento);
        });
      }
      auth.mockResolvedValue({ id: contaMotorista.id, perfil: PERFIS.MOTORISTA_SVO, ativo: true } as Usuario);
      await consultar(ids[0]!).expect(403);
    } finally {
      await admin.transaction(async (trx) => {
        await trx('solicitacoes_svo_credenciais_externas').whereIn('solicitacao_id', ids).delete();
        await trx('solicitacoes_svo_dados_externos').whereIn('solicitacao_id', ids).delete();
        await trx('solicitacoes_svo').whereIn('id', ids).delete();
        for (const uid of usuariosCriados) {
          const adminsRestantes = await trx('usuarios')
            .where({ perfil: PERFIS.ADMINISTRADOR, ativo: true })
            .whereNull('removido_em')
            .whereNot({ id: uid })
            .count<{ total: string }[]>({ total: '*' })
            .first();
          const alvo = await trx('usuarios').where({ id: uid }).first('perfil');
          if (alvo?.perfil !== PERFIS.ADMINISTRADOR || Number(adminsRestantes?.total ?? 0) > 0) {
            await trx('usuarios').where({ id: uid }).delete();
          }
        }
      });
    }
  });

  it('aplica honeypot consumindo cota por IP, tamanho e no-store sem depender dos mapas', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({ PORTAL_SVO_ATIVO: 'true' });
    const botIp = '203.0.113.77';
    await request(app).post(FORMULARIO).set('X-Forwarded-For', botIp).send({ website_hp: 'valor-sintetico' }).expect(400)
      .expect('Cache-Control', 'private, no-store');
    const chaveBot = 'cadastrar:' + createHmac('sha256', env.jwtSecret).update('portal-svo:' + botIp).digest('hex');
    expect(await db(tabela).where({ escopo: chaveBot }).first()).toMatchObject({ total: 1 });
    await request(app).post(FORMULARIO).send({ endereco: 'a'.repeat(103000) }).expect(413);
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain('valor-sintetico');
    expect(http).not.toHaveBeenCalled();
  });

  it('mantém cadastro real sintético disponível sob NAT com rate-limit geral E cotas PostgreSQL ativos simultaneamente', async () => {
    const ambienteAnterior = {
      limitarRequisicoes: env.limitarRequisicoes,
      rateLimitEscritaPorMin: env.rateLimitEscritaPorMin,
      rateLimitLeituraPorMin: env.rateLimitLeituraPorMin,
      proxySecret: env.proxySecret,
    };
    const notificacoesAnteriores = configNotificacoes.ativas;
    const natIp = '203.0.113.88';
    const ipv6A = '2001:db8:abcd::1';
    const ipv6B = '2001:db8:abcd::2';
    const proxyIp = '203.0.113.89';
    const segredoProxy = randomBytes(24).toString('hex');
    const chavesReset = [natIp, proxyIp, ipv6A, ipv6B];
    const resetarLimitadores = async () => {
      for (const ip of chavesReset) {
        const chave = ipKeyGenerator(ip);
        for (const lim of [
          limitarLeitura,
          limitarEscrita,
          limitarPortalSvoCadastro,
          limitarPortalSvoAuxiliarEscrita,
          limitarPortalSvoAuxiliarLeitura,
          limitarTentativasAcompanhamentoExterno,
        ]) {
          await lim.resetKey(chave);
        }
      }
    };

    const criadasIds: number[] = [];
    let adminSinteticoId: number | null = null;

    const payloadValido = (sufixo: string) => ({
      tipo_solicitante: 'PESSOA_FISICA',
      nome_solicitante: `Cidadao Sintetico ${sufixo}`,
      telefone_solicitante: '(79) 99999-0000',
      email_solicitante: `sintetico.${sufixo}@example.invalid`,
      cpf_solicitante: '529.982.247-25',
      nome_falecido: `Falecido Sintetico ${sufixo}`,
      local_ocorrencia: 'Rua Sintetica dos Testes Integrados',
      numero_imovel: '100',
      descricao_ocorrencia: 'Ocorrencia sintetica para validacao integrada de isolamento.',
      data_hora_ocorrencia: '2026-01-10T10:00:00-03:00',
      ciencia_aviso_privacidade: true,
      versao_aviso_privacidade: '2026-11-v1',
    });

    const novaTentativa = () => ({
      chave: `tentativa-271-${randomBytes(8).toString('hex')}`,
      prova: randomBytes(32).toString('hex'),
    });

    try {
      await resetarLimitadores();
      // Habilita explicitamente o rate-limit geral com teto controlado para provar isolamento de ponta a ponta.
      Object.assign(env, {
        limitarRequisicoes: true,
        rateLimitEscritaPorMin: 5,
        rateLimitLeituraPorMin: 5,
        proxySecret: segredoProxy,
      });
      env.recursosOperacionais = carregarRecursosOperacionais({
        PORTAL_SVO_ATIVO: 'true',
        ACOMPANHAMENTO_EXTERNO_SVO_ATIVO: 'true',
        MAPAS_SVO_ATIVOS: 'true',
      });
      configNotificacoes.ativas = true;

      // Garante ao menos um destinatário ativo para comprovar emissão única do aviso S1.
      const nonceAdmin = randomBytes(4).toString('hex');
      const [uAdmin] = await admin('usuarios')
        .insert({
          nome: `Admin QA 271 ${nonceAdmin}`,
          email: `admin-qa-271-${nonceAdmin}@testes.invalid`,
          senha: 'hash-nao-utilizado',
          perfil: PERFIS.ADMINISTRADOR,
          tipo_usuario: PERFIS.ADMINISTRADOR,
          ativo: true,
        })
        .returning(['id', 'versao_sessao']);
      adminSinteticoId = uAdmin.id;
      const agoraSeg = Math.floor(Date.now() / 1000);
      const tokenAdmin = jwt.sign(
        { typ: 'access', perfil: PERFIS.ADMINISTRADOR, sv: uAdmin.versao_sessao, sessao_exp: agoraSeg + 3600 },
        env.jwtSecret,
        { algorithm: 'HS256', issuer: 'fsph-frotas-api', audience: 'fsph-frotas-web', subject: String(uAdmin.id), expiresIn: 1800 },
      );

      // 1. Tráfego auxiliar pesado (escrita + leitura) do mesmo NAT esgota os limitadores gerais auxiliares (429 + Retry-After)
      //    e satura também a cota auxiliar no PostgreSQL.
      for (const rotaAux of [
        FORMULARIO + '/acompanhamento',
        FORMULARIO + '/correcao',
        FORMULARIO + '/pedido-cancelamento',
        FORMULARIO + '/recuperar-comprovante',
        FORMULARIO + '/acompanhamento',
      ]) {
        await request(app).post(rotaAux).set('X-Forwarded-For', natIp).send({});
      }
      await request(app)
        .post(FORMULARIO + '/acompanhamento')
        .set('X-Forwarded-For', natIp)
        .send({})
        .expect(429)
        .expect('Cache-Control', 'private, no-store')
        .expect(({ headers }) => expect(Number(headers['retry-after'])).toBeGreaterThan(0));

      for (let i = 0; i < 5; i++) {
        await request(app).get(PUBLICO + '/reverso?lat=0&lon=0').set('X-Forwarded-For', natIp).expect(200);
      }
      await request(app)
        .head(PUBLICO + '/reverso?lat=0&lon=0')
        .set('X-Forwarded-For', natIp)
        .expect(429)
        .expect('Cache-Control', 'private, no-store')
        .expect(({ headers }) => expect(Number(headers['retry-after'])).toBeGreaterThan(0));

      // 2. Mesmo com ambos os limitadores auxiliares esgotados no MESMO NAT, um cadastro real sintético
      //    sem depender de mapa persiste no PostgreSQL com protocolo, credencial e S1 únicos!
      const t1 = novaTentativa();
      const corpo1 = payloadValido('nat1');
      const resCriacao = await request(app)
        .post(FORMULARIO)
        .set('X-Forwarded-For', natIp)
        .set({ 'Idempotency-Key': t1.chave, 'X-Prova-Tentativa': t1.prova })
        .send(corpo1)
        .expect(201)
        .expect('Cache-Control', /no-store/);
      expect(resCriacao.body.protocolo).toMatch(/^SVO-/);
      expect(typeof resCriacao.body.credencial).toBe('string');
      expect(resCriacao.body.credencial.length).toBeGreaterThanOrEqual(32);

      const criada1 = await db('solicitacoes_svo').where({ protocolo: resCriacao.body.protocolo }).first('id');
      expect(criada1).toBeDefined();
      criadasIds.push(criada1.id);

      const s1Antes = await db('notificacoes')
        .where({ referencia_tipo: 'SOLICITACAO_SVO', referencia_id: criada1.id, tipo: EVENTO_SVO_S1 })
        .count<{ total: string }[]>({ total: '*' })
        .first();
      expect(Number(s1Antes?.total)).toBeGreaterThanOrEqual(1);

      // 3. Replay idempotente (com variante de barra final/caixa reconhecida) e múltiplos usuários paralelos no mesmo NAT
      const resReplay = await request(app)
        .post('/api/SOLICITACOES-SVO/EXTERNAS/')
        .set('X-Forwarded-For', natIp)
        .set({ 'Idempotency-Key': t1.chave, 'X-Prova-Tentativa': t1.prova })
        .send(corpo1)
        .expect(200);
      expect(resReplay.body.protocolo).toBe(resCriacao.body.protocolo);
      expect(resReplay.body.credencial).toBe(resCriacao.body.credencial);

      const [t2, t3] = [novaTentativa(), novaTentativa()];
      const paralelas = await Promise.all([
        request(app)
          .post(FORMULARIO)
          .set('X-Forwarded-For', natIp)
          .set({ 'Idempotency-Key': t2.chave, 'X-Prova-Tentativa': t2.prova })
          .send(payloadValido('nat2')),
        request(app)
          .post(FORMULARIO)
          .set('X-Forwarded-For', natIp)
          .set({ 'Idempotency-Key': t3.chave, 'X-Prova-Tentativa': t3.prova })
          .send(payloadValido('nat3')),
      ]);
      for (const r of paralelas) {
        expect(r.status, JSON.stringify(r.body)).toBe(201);
        const row = await db('solicitacoes_svo').where({ protocolo: r.body.protocolo }).first('id');
        expect(row).toBeDefined();
        criadasIds.push(row.id);
      }
      expect(new Set([resCriacao.body.protocolo, paralelas[0]!.body.protocolo, paralelas[1]!.body.protocolo]).size).toBe(3);

      // 4. S1 não foi duplicado pelo replay, e a 5ª criação (mais a 6ª excedente) comprova que o cadastro continua limitado em sua própria cota!
      const s1DepoisReplay = await db('notificacoes')
        .where({ referencia_tipo: 'SOLICITACAO_SVO', referencia_id: criada1.id, tipo: EVENTO_SVO_S1 })
        .count<{ total: string }[]>({ total: '*' })
        .first();
      expect(Number(s1DepoisReplay?.total)).toBe(Number(s1Antes?.total));

      // 5ª requisição do contador de cadastro: JSON malformado (400), e a 6ª já recebe 429 + Retry-After + no-store!
      await request(app)
        .post(FORMULARIO)
        .set('X-Forwarded-For', natIp)
        .set('Content-Type', 'application/json')
        .send('{"malformado"')
        .expect(400)
        .expect('Cache-Control', 'private, no-store');
      await request(app)
        .post(FORMULARIO)
        .set('X-Forwarded-For', natIp)
        .send(payloadValido('nat-excedente'))
        .expect(429)
        .expect('Cache-Control', 'private, no-store')
        .expect(({ headers }) => expect(Number(headers['retry-after'])).toBeGreaterThan(0));

      // 5. Recuperação autenticada (em outro IP limpo) devolve o mesmo comprovante sem duplicar chamado nem S1.
      const resRec = await request(app)
        .post(FORMULARIO + '/recuperar-comprovante')
        .set('X-Forwarded-For', '203.0.113.90')
        .send({ chave_idempotencia: t1.chave, prova_tentativa: t1.prova, payload: corpo1 })
        .expect(200);
      expect(resRec.body.protocolo).toBe(resCriacao.body.protocolo);
      expect(resRec.body.credencial).toBe(resCriacao.body.credencial);
      await limitarPortalSvoAuxiliarEscrita.resetKey(ipKeyGenerator('203.0.113.90'));

      const totalPorProtocolo = await db('solicitacoes_svo')
        .where({ protocolo: resCriacao.body.protocolo })
        .count<{ total: string }[]>({ total: '*' })
        .first();
      expect(Number(totalPorProtocolo?.total)).toBe(1);

      // 6. Rotas internas no mesmo NAT mantêm seu próprio contador (não contaminado pelas auxiliares nem pelo cadastro)
      //    e caminhos não reconhecidos no prefixo público caem na proteção geral!
      for (let i = 0; i < 5; i++) {
        await request(app)
          .get('/api/solicitacoes-svo/' + criada1.id)
          .set('X-Forwarded-For', natIp)
          .set('Authorization', `Bearer ${tokenAdmin}`)
          .expect(200);
      }
      await request(app)
        .get('/api/solicitacoes-svo/' + criada1.id)
        .set('X-Forwarded-For', natIp)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .expect(429);

      for (let i = 0; i < 5; i++) {
        await request(app)
          .post('/api/solicitacoes-svo/externas/caminho-invalido')
          .set('X-Forwarded-For', natIp)
          .send({})
          .expect(401);
      }
      await request(app)
        .post('/api/solicitacoes-svo/externas//')
        .set('X-Forwarded-For', natIp)
        .send({})
        .expect(429);

      // 7. IPv6 (/56) via proxy simulado autenticado (X-Proxy-Secret + X-Vercel-Forwarded-For):
      //    dois endereços no mesmo /56 dividem o limite do cadastro e ignoram proxy sem segredo válido;
      //    além disso, administrador interno (SCRUM-272) recebe 403 USAR_FLUXO_INTERNO_SVO sem consumir cota PG do cadastro.
      await db(tabela).delete();
      await request(app)
        .post(FORMULARIO)
        .set('X-Forwarded-For', proxyIp)
        .set('X-Proxy-Secret', segredoProxy)
        .set('X-Vercel-Forwarded-For', ipv6A)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send(payloadValido('admin-interno'))
        .expect(403)
        .expect(({ body }) => expect(body.codigo).toBe('USAR_FLUXO_INTERNO_SVO'));
      expect(await db(tabela).where('escopo', 'like', 'cadastrar:%')).toEqual([]);

      // Proxy com segredo inválido ignora X-Vercel-Forwarded-For e contabiliza no IP direto (proxyIp).
      await request(app)
        .post(FORMULARIO)
        .set('X-Forwarded-For', proxyIp)
        .set('X-Proxy-Secret', 'segredo-invalido')
        .set('X-Vercel-Forwarded-For', ipv6A)
        .send({})
        .expect(400);
      const chaveProxyDireto = 'cadastrar:' + createHmac('sha256', env.jwtSecret).update('portal-svo:' + proxyIp).digest('hex');
      expect(await db(tabela).where({ escopo: chaveProxyDireto }).first()).toMatchObject({ total: 1 });

      const tIpv6 = novaTentativa();
      const resIpv6 = await request(app)
        .post(FORMULARIO)
        .set('X-Forwarded-For', proxyIp)
        .set('X-Proxy-Secret', segredoProxy)
        .set('X-Vercel-Forwarded-For', ipv6B)
        .set({ 'Idempotency-Key': tIpv6.chave, 'X-Prova-Tentativa': tIpv6.prova })
        .send(payloadValido('ipv6'))
        .expect(201);
      const criadaIpv6 = await db('solicitacoes_svo').where({ protocolo: resIpv6.body.protocolo }).first('id');
      criadasIds.push(criadaIpv6.id);

      const chaveIpv6 = 'cadastrar:' + createHmac('sha256', env.jwtSecret).update('portal-svo:' + ipKeyGenerator(ipv6A)).digest('hex');
      expect(await db(tabela).where({ escopo: chaveIpv6 }).first()).toMatchObject({ total: 1 });
    } finally {
      Object.assign(env, ambienteAnterior);
      configNotificacoes.ativas = notificacoesAnteriores;
      await resetarLimitadores();
      await admin.transaction(async (trx) => {
        if (criadasIds.length > 0) {
          await trx('notificacao_outbox').where({ referencia_tipo: 'SOLICITACAO_SVO' }).whereIn('referencia_id', criadasIds).delete();
          await trx('notificacoes').where({ referencia_tipo: 'SOLICITACAO_SVO' }).whereIn('referencia_id', criadasIds).delete();
          await trx('solicitacoes_svo_recuperacoes_tentativa').whereIn('solicitacao_id', criadasIds).delete();
          await trx('solicitacoes_svo_credenciais_externas').whereIn('solicitacao_id', criadasIds).delete();
          await trx('solicitacoes_svo_dados_externos').whereIn('solicitacao_id', criadasIds).delete();
          await trx('solicitacoes_svo').whereIn('id', criadasIds).delete();
        }
        if (adminSinteticoId !== null) {
          await trx('notificacao_outbox').where({ usuario_id: adminSinteticoId }).delete();
          await trx('notificacoes').where({ usuario_id: adminSinteticoId }).delete();
          await trx('auditorias').where({ usuario_id: adminSinteticoId }).delete();
          const outrosAdmins = await trx('usuarios')
            .where({ perfil: PERFIS.ADMINISTRADOR, ativo: true })
            .whereNull('removido_em')
            .whereNot({ id: adminSinteticoId })
            .count<{ total: string }[]>({ total: '*' })
            .first();
          if (Number(outrosAdmins?.total ?? 0) > 0) {
            await trx('usuarios').where({ id: adminSinteticoId }).delete();
          }
        }
      });
    }
  });

  it('protege o contador de credenciais sob rajadas paralelas e distingue conflito 409 de falha real 401 em correção e cancelamento', async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({
      PORTAL_SVO_ATIVO: 'true',
      ACOMPANHAMENTO_EXTERNO_SVO_ATIVO: 'true',
    });
    const natIp = '203.0.113.95';
    await limitarTentativasAcompanhamentoExterno.resetKey(ipKeyGenerator(natIp));
    const criadasIds: number[] = [];

    try {
      // Cria uma solicitação externa real para testar credencial válida (200/409) vs inválida (401) em Postgres.
      const resCriacao = await request(app)
        .post(FORMULARIO)
        .set('X-Forwarded-For', natIp)
        .set({
          'Idempotency-Key': `tentativa-cred-${randomBytes(8).toString('hex')}`,
          'X-Prova-Tentativa': randomBytes(32).toString('hex'),
        })
        .send({
          tipo_solicitante: 'PESSOA_FISICA',
          nome_solicitante: 'Cidadao Credencial Teste',
          telefone_solicitante: '(79) 99999-1234',
          email_solicitante: 'credencial.teste@example.invalid',
          cpf_solicitante: '529.982.247-25',
          nome_falecido: 'Falecido Credencial Teste',
          local_ocorrencia: 'Rua Credencial Sintetica',
          numero_imovel: '55',
          descricao_ocorrencia: 'Teste de rajada paralela e classificacao de erros.',
          data_hora_ocorrencia: '2026-01-10T10:00:00-03:00',
          ciencia_aviso_privacidade: true,
          versao_aviso_privacidade: '2026-11-v1',
        })
        .expect(201);
      const { protocolo, credencial } = resCriacao.body as { protocolo: string; credencial: string };
      const criada = await db('solicitacoes_svo').where({ protocolo }).first('id');
      criadasIds.push(criada.id);

      // 1. Satura a cota global do portal e dispara 16 requisições PARALELAS estruturalmente válidas em acompanhamento,
      //    correção e cancelamento: todas recebem 429 PORTAL_LIMITE e NENHUMA entra no contador de força bruta!
      await db.raw(`INSERT INTO limites_portal_svo (expira_em, escopo, total)
        SELECT (floor(extract(epoch FROM clock_timestamp()) / 60) + j) * 60, 'acompanhar', 120
        FROM generate_series(1, 2) j`);
      const rajadaParalela = await Promise.all(
        Array.from({ length: 16 }, (_, idx) => {
          if (idx % 3 === 0) {
            return request(app)
              .post(FORMULARIO + '/acompanhamento')
              .set('X-Forwarded-For', natIp)
              .send({ protocolo, credencial });
          }
          if (idx % 3 === 1) {
            return request(app)
              .post(FORMULARIO + '/correcao')
              .set('X-Forwarded-For', natIp)
              .set('Idempotency-Key', `rajada-corr-${idx}-${randomBytes(6).toString('hex')}`)
              .send({ protocolo, credencial, versao: 1, telefone_solicitante: '(79) 98888-7777' });
          }
          return request(app)
            .post(FORMULARIO + '/pedido-cancelamento')
            .set('X-Forwarded-For', natIp)
            .set('Idempotency-Key', `rajada-canc-${idx}-${randomBytes(6).toString('hex')}`)
            .send({ protocolo, credencial, versao: 1, motivo: 'Teste de rajada paralela sob cota' });
        }),
      );
      for (const r of rajadaParalela) {
        expect(r.status).toBe(429);
        expect(r.body.codigo).toBe('PORTAL_LIMITE');
        expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
      }

      // 2. Libera cotas PG e envia conflitos de negócio (409 por versão obsoleta com credencial VÁLIDA)
      //    em /correcao e /pedido-cancelamento: 409 NÃO penaliza o contador de credenciais!
      for (let i = 0; i < 8; i++) {
        if (i % 4 === 0) await db(tabela).delete();
        await request(app)
          .post(FORMULARIO + '/correcao')
          .set('X-Forwarded-For', natIp)
          .set('Idempotency-Key', `corr-409-${i}-${randomBytes(6).toString('hex')}`)
          .send({ protocolo, credencial, versao: 999, telefone_solicitante: '(79) 98888-7777' })
          .expect(409);
        await request(app)
          .post(FORMULARIO + '/pedido-cancelamento')
          .set('X-Forwarded-For', natIp)
          .set('Idempotency-Key', `canc-409-${i}-${randomBytes(6).toString('hex')}`)
          .send({ protocolo, credencial, versao: 999, motivo: 'Teste de conflito de versao valido' })
          .expect(409);
      }

      // Acompanhamento com credencial válida continua respondendo 200 após 16x 429 paralelos + 16x 409!
      await db(tabela).delete();
      await request(app)
        .post(FORMULARIO + '/acompanhamento')
        .set('X-Forwarded-For', natIp)
        .send({ protocolo, credencial })
        .expect(200);

      // 3. 15 falhas reais de credencial (401) em /correcao e /pedido-cancelamento atingem o bloqueio na 16ª tentativa
      //    com resposta neutra (sem vazar protocolo/credencial).
      const credencialInvalida = 'X'.repeat(43);
      for (let i = 0; i < 15; i++) {
        await db(tabela).delete();
        const usarCancelamento = i % 2 === 1;
        await request(app)
          .post(FORMULARIO + (usarCancelamento ? '/pedido-cancelamento' : '/correcao'))
          .set('X-Forwarded-For', natIp)
          .set('Idempotency-Key', `falha-401-${i}-${randomBytes(6).toString('hex')}`)
          .send(
            usarCancelamento
              ? { protocolo, credencial: credencialInvalida, versao: 1, motivo: 'Tentativa com credencial invalida' }
              : { protocolo, credencial: credencialInvalida, versao: 1, telefone_solicitante: '(79) 98888-1111' },
          )
          .expect(401);
      }
      await db(tabela).delete();
      const bloqueada = await request(app)
        .post(FORMULARIO + '/correcao')
        .set('X-Forwarded-For', natIp)
        .set('Idempotency-Key', `bloqueio-429-${randomBytes(6).toString('hex')}`)
        .send({ protocolo, credencial: credencialInvalida, versao: 1, telefone_solicitante: '(79) 98888-1111' })
        .expect(429)
        .expect('Cache-Control', /no-store/);
      expect(bloqueada.body.erro).toContain('credencial inválida');
      expect(JSON.stringify(bloqueada.body)).not.toContain(protocolo);
      expect(JSON.stringify(bloqueada.body)).not.toContain(credencial);
    } finally {
      await limitarTentativasAcompanhamentoExterno.resetKey(ipKeyGenerator(natIp));
      if (criadasIds.length > 0) {
        await admin.transaction(async (trx) => {
          await trx('notificacao_outbox').where({ referencia_tipo: 'SOLICITACAO_SVO' }).whereIn('referencia_id', criadasIds).delete();
          await trx('notificacoes').where({ referencia_tipo: 'SOLICITACAO_SVO' }).whereIn('referencia_id', criadasIds).delete();
          await trx('solicitacoes_svo_recuperacoes_tentativa').whereIn('solicitacao_id', criadasIds).delete();
          await trx('solicitacoes_svo_credenciais_externas').whereIn('solicitacao_id', criadasIds).delete();
          await trx('solicitacoes_svo_dados_externos').whereIn('solicitacao_id', criadasIds).delete();
          await trx('solicitacoes_svo').whereIn('id', criadasIds).delete();
        });
      }
    }
  });
});
