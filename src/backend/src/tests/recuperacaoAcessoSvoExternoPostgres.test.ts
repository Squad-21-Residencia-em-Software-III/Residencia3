import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { ipKeyGenerator } from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import knex, { type Knex } from 'knex';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { app } from '../app';
import { db } from '../config/database';
import { env } from '../config/env';
import { carregarRecursosOperacionais } from '../config/recursosOperacionais';
import { PERFIS, type Perfil } from '../constants/perfis';
import {
  limitarTentativasAcompanhamentoExterno,
  limitarTentativasRecuperacaoAcesso,
} from '../routes/acompanhamentoExternoSvoRoutes';
import { usarBancoComExclusividade } from './exclusividadeNoBanco';

const habilitado = process.env.RECUPERACAO_ACESSO_SVO_POSTGRES_TESTS === '1';
const nonce = () => randomBytes(4).toString('hex');

const assinar = (id: number, perfil: Perfil, versaoSessao = 1) => {
  const agora = Math.floor(Date.now() / 1000);
  return jwt.sign({ typ: 'access', perfil, sv: versaoSessao, sessao_exp: agora + 3600 }, env.jwtSecret, {
    algorithm: 'HS256',
    issuer: 'fsph-frotas-api',
    audience: 'fsph-frotas-web',
    subject: String(id),
    expiresIn: 1800,
  });
};

describe.skipIf(!habilitado)('SCRUM-322 — Recuperação assistida de acesso SVO em PostgreSQL 18 (HTTP + DB)', () => {
  usarBancoComExclusividade();

  let adminDb: Knex;
  let gestorSvoId: number;
  let tokenGestorSvo: string;
  const idsUsuarios: number[] = [];
  const idsSolicitacoes: number[] = [];

  beforeAll(async () => {
    if (!['127.0.0.1', 'localhost', '::1'].includes(process.env.POSTGRES_HOST ?? '')) {
      throw new Error('Execute exclusivamente em PostgreSQL descartável em loopback.');
    }
    adminDb = knex({
      client: 'pg',
      connection: {
        host: process.env.POSTGRES_HOST,
        port: Number(process.env.POSTGRES_PORT || 5432),
        database: process.env.POSTGRES_DB,
        user: process.env.POSTGRES_MIGRATION_USER || process.env.POSTGRES_USER,
        password: process.env.POSTGRES_MIGRATION_PASSWORD || process.env.POSTGRES_PASSWORD,
        ssl: false,
      },
      pool: { min: 0, max: 2 },
    });

    if (process.env.POSTGRES_APP_USER) {
      const { rows: [ident] } = await db.raw('SELECT current_user AS role');
      expect(ident.role).toBe(process.env.POSTGRES_APP_USER);
    }

    const [u] = await adminDb('usuarios')
      .insert({
        nome: `Gestor SVO Sintético ${nonce()}`,
        email: `scrum322-${nonce()}@exemplo.invalid`,
        senha: 'hash-sintetico-teste',
        perfil: PERFIS.GESTOR_SVO,
        tipo_usuario: PERFIS.GESTOR_SVO,
        ativo: true,
      })
      .returning(['id', 'versao_sessao']);
    gestorSvoId = u.id;
    idsUsuarios.push(gestorSvoId);
    tokenGestorSvo = assinar(gestorSvoId, PERFIS.GESTOR_SVO, u.versao_sessao);

    let unidadeSvo = await adminDb('unidades').where({ nome: 'SVO' }).first('id');
    if (!unidadeSvo) {
      [unidadeSvo] = await adminDb('unidades').insert({ nome: 'SVO' }).returning('id');
    }
    await adminDb('gestores_unidades')
      .insert({ usuario_id: gestorSvoId, unidade_id: unidadeSvo.id })
      .onConflict(['usuario_id', 'unidade_id'])
      .ignore();
  });

  beforeEach(async () => {
    env.recursosOperacionais = carregarRecursosOperacionais({
      PORTAL_SVO_ATIVO: 'true',
      ACOMPANHAMENTO_EXTERNO_SVO_ATIVO: 'true',
      GPS_OBRIGATORIO_ATIVO: 'false',
    });
    await db('limites_portal_svo').delete();
    for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      await limitarTentativasAcompanhamentoExterno.resetKey(ipKeyGenerator(ip));
      await limitarTentativasRecuperacaoAcesso.resetKey(ipKeyGenerator(ip));
    }
  });

  afterAll(async () => {
    if (adminDb) {
      await adminDb.transaction(async (trx) => {
        if (idsSolicitacoes.length) {
          await trx('notificacao_outbox')
            .where({ referencia_tipo: 'SOLICITACAO_SVO' })
            .whereIn('referencia_id', idsSolicitacoes)
            .del();
          await trx('notificacoes')
            .where({ referencia_tipo: 'SOLICITACAO_SVO' })
            .whereIn('referencia_id', idsSolicitacoes)
            .del();
          await trx('solicitacoes_svo_alteracoes_externas').whereIn('solicitacao_id', idsSolicitacoes).del();
          await trx('solicitacoes_svo_recuperacoes_tentativa').whereIn('solicitacao_id', idsSolicitacoes).del();
          await trx('solicitacoes_svo_credenciais_externas').whereIn('solicitacao_id', idsSolicitacoes).del();
          await trx('solicitacoes_svo_dados_externos').whereIn('solicitacao_id', idsSolicitacoes).del();
          await trx('solicitacoes_svo').whereIn('id', idsSolicitacoes).del();
        }
        if (idsUsuarios.length) {
          await trx('auditorias').whereIn('usuario_id', idsUsuarios).del();
          await trx('notificacoes').whereIn('usuario_id', idsUsuarios).del();
          await trx('gestores_unidades').whereIn('usuario_id', idsUsuarios).del();
          await trx('usuarios').whereIn('id', idsUsuarios).del();
        }
      });
      await adminDb.destroy();
    }
    await db.destroy();
  });

  async function criarExterna(email: string, telefone: string) {
    const chave = `rec322-${nonce()}${nonce()}`;
    const prova = `${nonce()}${nonce()}`.repeat(4);
    const res = await request(app)
      .post('/api/solicitacoes-svo/externas')
      .set({ 'Idempotency-Key': chave, 'X-Prova-Tentativa': prova })
      .send({
        tipo_solicitante: 'PESSOA_FISICA',
        nome_solicitante: 'Titular Sintético SCRUM-322',
        telefone_solicitante: telefone,
        email_solicitante: email,
        cpf_solicitante: '529.982.247-25',
        nome_falecido: 'Falecido Sintético SCRUM-322',
        local_ocorrencia: 'Rua Sintética 322, Aracaju',
        numero_imovel: '322',
        descricao_ocorrencia: 'Descrição sintética para teste de recuperação segura.',
        data_hora_ocorrencia: '2026-12-06T10:00:00-03:00',
        ciencia_aviso_privacidade: true,
        versao_aviso_privacidade: '2026-11-v1',
      });
    expect(res.status).toBe(201);
    const linha = await adminDb('solicitacoes_svo').where({ protocolo: res.body.protocolo }).first('id');
    idsSolicitacoes.push(linha.id);
    return {
      id: linha.id as number,
      protocolo: res.body.protocolo as string,
      credencialInicial: res.body.credencial as string,
    };
  }

  it('fluxo completo: perda de segredo, tentativas inválidas, concorrência, rotação, revogação do antigo, menor privilégio, retenção e rollback bloqueado', async () => {
    const emailTitular = `titular-${nonce()}@exemplo.invalid`;
    const telTitular = '(79) 99123-4567';
    const criada = await criarExterna(emailTitular, telTitular);

    // 1. Credencial inicial autoriza acompanhamento antes da recuperação
    const antes = await request(app)
      .post('/api/solicitacoes-svo/externas/acompanhamento')
      .send({ protocolo: criada.protocolo, credencial: criada.credencialInicial });
    expect(antes.status).toBe(200);

    // 2. Emissão assistida do primeiro código de recuperação
    const emissao1 = await request(app)
      .post(`/api/solicitacoes-svo/${criada.id}/recuperacao-acesso/emitir`)
      .set('Authorization', `Bearer ${tokenGestorSvo}`)
      .send({
        canal_verificacao: 'TELEFONE_CADASTRADO',
        identidade_verificada: true,
        motivo: 'Titular validado por contato institucional após perda do comprovante.',
      });
    expect(emissao1.status).toBe(201);
    const codigo1 = emissao1.body.codigo_recuperacao as string;

    // 3. 5 tentativas com contato errado (de outra pessoa / inexistente) cancelam o código1
    for (let i = 0; i < 5; i += 1) {
      const falha = await request(app)
        .post('/api/solicitacoes-svo/externas/recuperar-acesso')
        .send({ codigo_recuperacao: codigo1, contato_confirmacao: `terceiro-${i}@exemplo.invalid` });
      expect(falha.status).toBe(401);
    }
    const aposLimite = await request(app)
      .post('/api/solicitacoes-svo/externas/recuperar-acesso')
      .send({ codigo_recuperacao: codigo1, contato_confirmacao: emailTitular });
    expect(aposLimite.status).toBe(401);

    // Reseta a janela de rajada (8 req/10s) no banco descartável para testar concorrência e reuso no mesmo teste
    await db('limites_portal_svo').delete();
    for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      await limitarTentativasRecuperacaoAcesso.resetKey(ipKeyGenerator(ip));
    }

    // 4. Nova emissão gera codigo2 e permite disputa concorrente -> apenas 1 vence!
    const emissao2 = await request(app)
      .post(`/api/solicitacoes-svo/${criada.id}/recuperacao-acesso/emitir`)
      .set('Authorization', `Bearer ${tokenGestorSvo}`)
      .send({
        canal_verificacao: 'PRESENCIAL_DOCUMENTAL',
        identidade_verificada: true,
        motivo: 'Reemissão após conferência documental presencial.',
      });
    expect(emissao2.status).toBe(201);
    const codigo2 = emissao2.body.codigo_recuperacao as string;

    const [rA, rB] = await Promise.all([
      request(app)
        .post('/api/solicitacoes-svo/externas/recuperar-acesso')
        .send({ codigo_recuperacao: codigo2, contato_confirmacao: emailTitular }),
      request(app)
        .post('/api/solicitacoes-svo/externas/recuperar-acesso')
        .send({ codigo_recuperacao: codigo2, contato_confirmacao: telTitular }),
    ]);
    const sucessos = [rA, rB].filter((r) => r.status === 200);
    const recusas = [rA, rB].filter((r) => r.status === 401);
    expect(sucessos).toHaveLength(1);
    expect(recusas).toHaveLength(1);

    const credencialNova = sucessos[0]!.body.credencial as string;
    expect(sucessos[0]!.body.protocolo).toBe(criada.protocolo);
    expect(credencialNova).not.toBe(criada.credencialInicial);

    // 5. Reuso do código usado -> 401 uniforme
    const reuso = await request(app)
      .post('/api/solicitacoes-svo/externas/recuperar-acesso')
      .send({ codigo_recuperacao: codigo2, contato_confirmacao: emailTitular });
    expect(reuso.status).toBe(401);

    // 6. Segredo anterior foi revogado e deixa de autorizar imediatamente (401)
    const comAntigo = await request(app)
      .post('/api/solicitacoes-svo/externas/acompanhamento')
      .send({ protocolo: criada.protocolo, credencial: criada.credencialInicial });
    expect(comAntigo.status).toBe(401);

    // 7. Nova credencial autoriza acompanhamento (POST e GET) e pedido de cancelamento
    const comNovoPost = await request(app)
      .post('/api/solicitacoes-svo/externas/acompanhamento')
      .send({ protocolo: criada.protocolo, credencial: credencialNova });
    expect(comNovoPost.status).toBe(200);
    expect(comNovoPost.body.protocolo).toBe(criada.protocolo);

    const comNovoGet = await request(app)
      .get(`/api/solicitacoes-svo/externas/acompanhamento/${criada.protocolo}`)
      .set('X-Credencial-Acompanhamento', credencialNova);
    expect(comNovoGet.status).toBe(200);

    // 8. Menor privilégio: role da aplicação não altera digest nem deleta linhas das novas tabelas (42501)
    await expect(
      db('solicitacoes_svo_recuperacoes_acesso').where({ solicitacao_id: criada.id }).update({ codigo_digest: '0'.repeat(64) }),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      db('solicitacoes_svo_credenciais_rotacionadas').where({ solicitacao_id: criada.id }).update({ segredo_digest: '0'.repeat(64) }),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      db('solicitacoes_svo_recuperacoes_acesso').where({ solicitacao_id: criada.id }).del(),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      db('solicitacoes_svo_credenciais_rotacionadas').where({ solicitacao_id: criada.id }).del(),
    ).rejects.toMatchObject({ code: '42501' });

    // 9. Auditoria registrada sem código, sem segredo e sem e-mail/telefone
    const auditorias = await adminDb('auditorias')
      .where('modulo', 'SOLICITACOES_SVO')
      .where('acao', 'like', `%solicitacao_id=${criada.id}%`);
    const textoAudit = JSON.stringify(auditorias);
    expect(textoAudit).toContain('EMITIU_CODIGO_RECUPERACAO_SVO_EXTERNO');
    expect(textoAudit).toContain('CONCLUIU_RECUPERACAO_ACESSO_SVO_EXTERNO');
    expect(textoAudit).not.toContain(codigo1);
    expect(textoAudit).not.toContain(codigo2);
    expect(textoAudit).not.toContain(credencialNova);
    expect(textoAudit).not.toContain(criada.credencialInicial);
    expect(textoAudit).not.toContain(emailTitular);
    expect(textoAudit).not.toContain('99123');

    // 10. Revogação explícita revoga também a credencial rotacionada ativa
    const revogar = await request(app)
      .post(`/api/solicitacoes-svo/${criada.id}/credencial-externa/revogar`)
      .set('Authorization', `Bearer ${tokenGestorSvo}`)
      .send({ motivo: 'Revogação preventiva pós-teste' });
    expect(revogar.status).toBe(200);

    const aposRevogar = await request(app)
      .post('/api/solicitacoes-svo/externas/acompanhamento')
      .send({ protocolo: criada.protocolo, credencial: credencialNova });
    expect(aposRevogar.status).toBe(401);

    // 11. Rollback da migration 322 bloqueado enquanto houver registros persistidos
    await expect(
      adminDb.migrate.down({
        directory: path.resolve(process.cwd(), 'database/migrations'),
        name: '20261206140000_scrum_322_recuperacao_acesso_svo_externo.js',
      }),
    ).rejects.toThrow(/SCRUM-322: rollback bloqueado/);

    // 12. Retenção Fase 3: apagar solicitacoes_svo_credenciais_externas em cascata elimina recuperações e rotacionadas
    await adminDb.transaction(async (trx) => {
      await trx('solicitacoes_svo_recuperacoes_tentativa').where({ solicitacao_id: criada.id }).del();
      await trx('solicitacoes_svo_credenciais_externas').where({ solicitacao_id: criada.id }).del();
      const passado = new Date(Date.now() - 400 * 86400_000);
      const retencaoAte = new Date(Date.now() - 86400_000);
      await trx('solicitacoes_svo')
        .where({ id: criada.id })
        .update({
          criado_em: passado,
          status: 'CANCELADA',
          local_ocorrencia: 'Endereço removido',
          dados_solicitante: 'Solicitação externa',
        });
      await trx('solicitacoes_svo_dados_externos')
        .where({ solicitacao_id: criada.id })
        .update({
          criado_em: passado,
          nome_solicitante: null,
          telefone_solicitante: null,
          email_solicitante: null,
          cpf_solicitante: null,
          cnpj_solicitante: null,
          nome_instituicao: null,
          nome_falecido: null,
          documento_falecido: null,
          numero_imovel: null,
          complemento_ocorrencia: null,
          ponto_referencia: null,
          latitude_ocorrencia: null,
          longitude_ocorrencia: null,
          descricao_ocorrencia: null,
          informacoes_medicas: null,
          data_hora_ocorrencia: null,
          motivo_recusa_publico: null,
          analise_iniciada_em: null,
          analise_iniciada_por: null,
          cancelamento_status: null,
          cancelamento_solicitado_em: null,
          cancelamento_motivo: null,
          cancelamento_decidido_em: null,
          cancelamento_decidido_por: null,
          cancelamento_justificativa_decisao: null,
          cancelamento_mensagem_publica: null,
          encerrado_operacional_em: passado,
          retencao_ate: retencaoAte,
          expurgado_em: trx.fn.now(),
          expurgado_por: gestorSvoId,
          expurgo_motivo: 'RETENCAO_TESTE_322',
        });
    });

    const recRestantes = await adminDb('solicitacoes_svo_recuperacoes_acesso').where({ solicitacao_id: criada.id });
    const rotRestantes = await adminDb('solicitacoes_svo_credenciais_rotacionadas').where({ solicitacao_id: criada.id });
    expect(recRestantes).toHaveLength(0);
    expect(rotRestantes).toHaveLength(0);

    // Solicitação retida não pode mais emitir recuperação (404)
    const emitirRetida = await request(app)
      .post(`/api/solicitacoes-svo/${criada.id}/recuperacao-acesso/emitir`)
      .set('Authorization', `Bearer ${tokenGestorSvo}`)
      .send({
        canal_verificacao: 'TELEFONE_CADASTRADO',
        identidade_verificada: true,
        motivo: 'Tentativa após retenção de dados',
      });
    expect(emitirRetida.status).toBe(404);
  });
});
