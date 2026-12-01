import { db } from '../config/database';
import { AppError } from '../errors/AppError';

import {
  acompanhamentoExternoSvoService,
  MENSAGEM_CREDENCIAL_EXTERNA_INVALIDA,
} from './acompanhamentoExternoSvoService';

import { solicitacaoSvoModel } from '../models/solicitacaoSvoModel';
import { alteracaoExternaSvoModel } from '../models/alteracaoExternaSvoModel';

import {
  auditoriaModel,
  MODULOS_AUDITORIA,
} from '../models/auditoriaModel';

import {
  calcularDigestsAlteracaoExterna,
  digestsAlteracaoConferem,
} from './idempotenciaAlteracaoExternaSvo';

import {
  CAMPOS_CORRECAO_EXTERNA_SVO,
  VERSAO_POLITICA_CORRECAO_SVO,
  podeCorrigirSolicitacaoExterna,
  alterouLocalizacao,
} from './regrasCorrecaoExternaSvo';

import {
  correcaoExternaSvoSchema,
  type CorrecaoExternaSvoInput,
} from '../validators/solicitacaoSvoExternaSchemas';

import {
  chaveIdempotenciaCriacaoSchema,
} from '../validators/acompanhamentoExternoSvoSchemas';

type CampoCorrecao =
  (typeof CAMPOS_CORRECAO_EXTERNA_SVO)[number];

type ValorCorrecao = string | boolean | null;

type DadosAtuais = Record<CampoCorrecao, ValorCorrecao>;

type Alteracoes = Partial<DadosAtuais>;

export function prepararAlteracoesCorrecao(
  atuais: DadosAtuais,
  dados: CorrecaoExternaSvoInput,
): Alteracoes {
  const propostas: Alteracoes = {};

  for (const campo of CAMPOS_CORRECAO_EXTERNA_SVO) {
    const valor = dados[campo];

    if (valor !== undefined) {
      propostas[campo] = valor;
    }
  }

  // Marcar imóvel sem número remove o número anterior.
  if (dados.sem_numero_imovel === true) {
    propostas.numero_imovel = null;
  }

  // Informar um número remove a marcação anterior.
  if (dados.numero_imovel !== undefined) {
    propostas.sem_numero_imovel = false;
  }

  const alteracoes: Alteracoes = {};

  for (const campo of CAMPOS_CORRECAO_EXTERNA_SVO) {
    const valor = propostas[campo];

    if (valor !== undefined && valor !== atuais[campo]) {
      alteracoes[campo] = valor;
    }
  }

  return alteracoes;
}

function erroCredencialInvalida(): AppError {
  return new AppError(
    MENSAGEM_CREDENCIAL_EXTERNA_INVALIDA,
    401,
    'CREDENCIAL_EXTERNA_INVALIDA',
  );
}

export const correcaoExternaSvoService = {
  async corrigir(
    entrada: CorrecaoExternaSvoInput,
    chaveBruta: string,
  ) {
    const dados = correcaoExternaSvoSchema.parse(entrada);

    const chaveIdempotencia =
      chaveIdempotenciaCriacaoSchema.parse(chaveBruta);

    // Autenticação preliminar, antes de bloquear a solicitação.
    const inicial =
      await acompanhamentoExternoSvoService.autenticarEObterRegistro(
        dados.protocolo,
        dados.credencial,
      );

    const id = inicial.registro.solicitacao_id;

    return db.transaction(async (trx) => {
      // Mesmo bloqueio utilizado pela confirmação interna.
      const solicitacao =
        await solicitacaoSvoModel.buscarParaAtualizar(id, trx);

      if (!solicitacao || solicitacao.canal_origem !== 'EXTERNA') {
        throw erroCredencialInvalida();
      }

      // Bloqueia os dados protegidos antes da credencial.
      const protegidos = await trx('solicitacoes_svo_dados_externos')
        .where({ solicitacao_id: id })
        .forUpdate()
        .first(
          'telefone_solicitante',
          'email_solicitante',
          'numero_imovel',
          'sem_numero_imovel',
          'complemento_ocorrencia',
          'ponto_referencia',
        );

      if (!protegidos) {
        throw erroCredencialInvalida();
      }

      // Revalida a credencial dentro da transação.
      // A proteção permanece ativa até o commit.
      const { registro } =
        await acompanhamentoExternoSvoService.autenticarEObterRegistro(
          dados.protocolo,
          dados.credencial,
          {
            conexao: trx,
            registrarAcesso: false,
          },
        );

      if (registro.solicitacao_id !== id) {
        throw erroCredencialInvalida();
      }

      const digests = calcularDigestsAlteracaoExterna({
        solicitacaoId: id,
        chaveIdempotencia,
        tipo: 'CORRECAO',
        dados,
      });

      // Verifica a repetição antes da versão e do estado.
      const anterior =
        await alteracaoExternaSvoModel.buscarPorChave(
          trx,
          id,
          digests.chaveDigest,
        );

      if (anterior) {
        if (
          anterior.tipo !== 'CORRECAO' ||
          !digestsAlteracaoConferem(
            anterior.payload_digest,
            digests.payloadDigest,
          )
        ) {
          throw new AppError(
            'A chave de idempotência já foi utilizada em outra operação',
            409,
            'CONFLITO_IDEMPOTENCIA',
          );
        }

        // Repetição legítima: não grava nem audita novamente.
        return acompanhamentoExternoSvoService
          .consultarAcompanhamentoPublico(
            dados.protocolo,
            dados.credencial,
            { conexao: trx },
          );
      }

      if (!podeCorrigirSolicitacaoExterna(registro)) {
        throw new AppError(
          'A solicitação não permite correções neste momento',
          409,
          'CORRECAO_NAO_PERMITIDA',
        );
      }

      if (registro.versao_dados !== dados.versao) {
        throw new AppError(
          'A solicitação foi atualizada. Consulte novamente antes de corrigir',
          409,
          'VERSAO_DESATUALIZADA',
        );
      }

      if (registro.versao_dados >= 2147483647) {
        throw new AppError(
          'Não foi possível gerar uma nova versão da solicitação',
          409,
          'LIMITE_VERSAO_DADOS',
        );
      }

      const ordemAtiva =
        await solicitacaoSvoModel.buscarOrdemAtiva(id, trx);

      if (ordemAtiva) {
        throw new AppError(
          'A solicitação já possui uma ordem de coleta ativa',
          409,
          'CORRECAO_NAO_PERMITIDA',
        );
      }

      const atuais: DadosAtuais = {
        local_ocorrencia: solicitacao.local_ocorrencia,
        telefone_solicitante: protegidos.telefone_solicitante,
        email_solicitante: protegidos.email_solicitante,
        numero_imovel: protegidos.numero_imovel,
        sem_numero_imovel: protegidos.sem_numero_imovel,
        complemento_ocorrencia: protegidos.complemento_ocorrencia,
        ponto_referencia: protegidos.ponto_referencia,
      };

      const alteracoes =
        prepararAlteracoesCorrecao(atuais, dados);

      const camposAlterados = Object.keys(alteracoes);

      if (camposAlterados.length === 0) {
        throw new AppError(
          'Nenhum dado da solicitação foi alterado',
          409,
          'CORRECAO_SEM_ALTERACOES',
        );
      }

      const mudouLocalizacao =
        alterouLocalizacao(camposAlterados);

      const {
        local_ocorrencia,
        ...alteracoesProtegidas
      } = alteracoes;

      if (mudouLocalizacao) {
        await trx('solicitacoes_svo')
          .where({ id })
          .update({
            ...(local_ocorrencia !== undefined
              ? { local_ocorrencia }
              : {}),

            // Invalida coordenadas operacionais anteriores.
            local_lat: null,
            local_lng: null,
          });
      }

      const novaVersao = registro.versao_dados + 1;

      const atualizadas = await trx('solicitacoes_svo_dados_externos')
        .where({
          solicitacao_id: id,
          versao_dados: dados.versao,
        })
        .update({
          ...alteracoesProtegidas,

          // A localização anterior não é mais confiável.
          ...(mudouLocalizacao
            ? {
                latitude_ocorrencia: null,
                longitude_ocorrencia: null,
              }
            : {}),

          versao_dados: novaVersao,
          atualizado_em: trx.raw(
            'GREATEST(atualizado_em, clock_timestamp())',
          ),
        });

      if (atualizadas !== 1) {
        throw new AppError(
          'A solicitação foi atualizada por outra operação',
          409,
          'VERSAO_DESATUALIZADA',
        );
      }

      await alteracaoExternaSvoModel.registrar(trx, {
        solicitacao_id: id,
        chave_digest: digests.chaveDigest,
        payload_digest: digests.payloadDigest,
        tipo: 'CORRECAO',
        versao_anterior: registro.versao_dados,
        versao_resultante: novaVersao,
        versao_politica: VERSAO_POLITICA_CORRECAO_SVO,
        campos_alterados: camposAlterados,
      });

      await auditoriaModel.registrar(
        {
          usuario_id: null,
          acao:
            `CORRIGIU_SOLICITACAO_EXTERNA_SVO id=${id}` +
            ` versao=${registro.versao_dados}->${novaVersao}` +
            ` politica=${VERSAO_POLITICA_CORRECAO_SVO}` +
            ` localizacao=${mudouLocalizacao}`,
          modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        },
        trx,
      );

      return acompanhamentoExternoSvoService
        .consultarAcompanhamentoPublico(
          dados.protocolo,
          dados.credencial,
          { conexao: trx },
        );
    });
  },
};