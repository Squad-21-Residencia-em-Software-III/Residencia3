import { identificarVinculoPush } from './vinculoNotificacaoPush';
import type { Knex } from 'knex';
import { db } from '../config/database';
import { env } from '../config/env';
import {
  categoriaPermitida,
  categoriaPermitidaNaAutorizacao,
  categoriasDaAutorizacao,
  categoriasDoPerfil,
} from '../constants/categoriasNotificacao';
import type { AutorizacaoAtual } from './autorizacaoService';
import { AppError } from '../errors/AppError';
import { pushAssinaturaModel } from '../models/pushAssinaturaModel';

type AutorPush = { id: number; perfil: string; autorizacao?: AutorizacaoAtual };

// Alertas no aparelho (SCRUM-237, contrato em docs/scrum-238-contrato-push.md). Sempre o usuário da sessão:
// nenhuma rota aceita id de usuário do cliente. Nada aqui altera os avisos dentro do sistema.

const VIOLACAO_REGRA_POSTGRES = '23514';
const LIMITE_USER_AGENT = 255;

export interface DadosAssinatura {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  vinculoEsperado?: string | null;
}

export interface CategoriaPreferencia {
  codigo: string;
  titulo: string;
  descricao: string;
  push: boolean;
}

function configuracao() {
  if (!env.webPush) throw new AppError('Os alertas no aparelho não estão disponíveis no momento.', 503, 'PUSH_DESLIGADO');
  return env.webPush;
}

// Sem caracteres de controle e no tamanho da coluna; ajuda a pessoa a reconhecer o aparelho
function userAgentSeguro(valor: string | undefined): string | null {
  const limpo = [...(valor ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim()].slice(0, LIMITE_USER_AGENT).join('');
  return limpo || null;
}

// Sem dizer de quem é o endpoint nem o id de ninguém
function erroDaAssinatura(erro: unknown): never {
  if (typeof erro === 'object' && erro !== null && 'code' in erro && erro.code === VIOLACAO_REGRA_POSTGRES) {
    const mensagem = 'message' in erro ? String(erro.message) : '';
    const limite = /Limite maximo de (\d+) dispositivos/.exec(mensagem)?.[1];
    if (limite) {
      throw new AppError(
        `Você já tem ${limite} aparelhos com alertas. Desligue os alertas em um deles para ligar neste.`,
        409,
        'PUSH_LIMITE_DISPOSITIVOS'
      );
    }
    throw new AppError('Este aparelho já está com alertas de outra conta. Saia dela no aparelho e tente de novo.', 409, 'PUSH_ENDPOINT_EM_USO');
  }
  throw erro;
}

export const pushService = {
  chavePublica(): { publicKey: string } {
    return { publicKey: configuracao().publicKey };
  },

  /** `criada: false` é renovação do mesmo aparelho (idempotente). */
  async assinar(usuario: AutorPush, dados: DadosAssinatura, userAgent: string | undefined, conexao: Knex): Promise<{ criada: boolean }> {
    configuracao();
    if (dados.vinculoEsperado !== undefined) {
      // O controller já serializa as inscrições da conta pela linha do usuário.
      const atual = await pushAssinaturaModel.chavesDaAssinaturaAtiva(usuario.id, dados.endpoint, conexao);
      const vinculoAtual = atual ? identificarVinculoPush({ endpoint: dados.endpoint, ...atual }) : null;
      if (vinculoAtual !== dados.vinculoEsperado) {
        throw new AppError('A assinatura mudou durante a confirmação.', 409, 'PUSH_VINCULO_ALTERADO');
      }
    }
    try {
      return await pushAssinaturaModel.assinar(
        {
          usuario_id: usuario.id,
          endpoint: dados.endpoint,
          p256dh: dados.keys.p256dh,
          auth: dados.keys.auth,
          user_agent: userAgentSeguro(userAgent),
        },
        conexao,
      );
    } catch (erro) {
      erroDaAssinatura(erro);
    }
  },

  /** `true` só se a assinatura existe, está ativa e é do usuário da sessão. */
  async situacao(usuario: AutorPush, endpoint: string, conexao: Knex, keys?: DadosAssinatura['keys']) {
    const chaves = await pushAssinaturaModel.chavesDaAssinaturaAtiva(usuario.id, endpoint, conexao);
    if (!chaves) return { ativa: false };
    return {
      ativa: true,
      vinculo: identificarVinculoPush({ endpoint, ...chaves }),
      ...(keys && { chavesCorrespondem: keys.p256dh === chaves.p256dh && keys.auth === chaves.auth }),
    };
  },

  /** Também funciona com o push desligado: a pessoa sempre consegue encerrar a assinatura. */
  async cancelar(usuario: AutorPush, endpoint: string, conexao: Knex, vinculo?: string): Promise<void> {
    if (!vinculo) return pushAssinaturaModel.cancelar(usuario.id, endpoint, conexao);
    const inscricao = await pushAssinaturaModel.chavesDaAssinaturaAtiva(usuario.id, endpoint, conexao);
    if (inscricao && identificarVinculoPush({ endpoint, ...inscricao }) === vinculo) {
      await pushAssinaturaModel.cancelar(usuario.id, endpoint, conexao, inscricao);
    }
  },

  /** Só as categorias autorizadas pela classe atual. Sem escolha registrada, desligada (padrão da SCRUM-236). */
  async preferencias(usuario: AutorPush, conexao: Knex = db): Promise<{ categorias: CategoriaPreferencia[] }> {
    const salvas = await pushAssinaturaModel.preferencias(usuario.id, conexao);
    const permitidas = usuario.autorizacao ? categoriasDaAutorizacao(usuario.autorizacao) : categoriasDoPerfil(usuario.perfil);
    return {
      categorias: permitidas.map(({ codigo, titulo, descricao }) => ({
        codigo, titulo, descricao, push: salvas.get(codigo) ?? false,
      })),
    };
  },

  async salvarPreferencia(usuario: AutorPush, codigo: string, push: boolean, conexao: Knex): Promise<CategoriaPreferencia> {
    const permitida = usuario.autorizacao
      ? categoriaPermitidaNaAutorizacao(usuario.autorizacao, codigo)
      : categoriaPermitida(usuario.perfil, codigo);
    if (!permitida) throw new AppError('Categoria de alerta não encontrada', 404);
    await pushAssinaturaModel.salvarPreferencia(usuario.id, codigo, push, conexao);
    const permitidas = usuario.autorizacao ? categoriasDaAutorizacao(usuario.autorizacao) : categoriasDoPerfil(usuario.perfil);
    const { titulo, descricao } = permitidas.find((c) => c.codigo === codigo)!;
    return { codigo, titulo, descricao, push };
  },
};
