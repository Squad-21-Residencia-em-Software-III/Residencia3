import { db } from '../config/database';
import { type Perfil } from '../constants/perfis';
import { autorizarOperacaoSvo } from './autorizacaoService';
import { AppError } from '../errors/AppError';
import { acompanhamentoExternoSvoModel } from '../models/acompanhamentoExternoSvoModel';
import { alteracaoExternaSvoModel } from '../models/alteracaoExternaSvoModel';
import { auditoriaModel, MODULOS_AUDITORIA } from '../models/auditoriaModel';
import { solicitacaoSvoModel } from '../models/solicitacaoSvoModel';
import { chaveIdempotenciaCriacaoSchema } from '../validators/acompanhamentoExternoSvoSchemas';
import { pedidoCancelamentoExternoSvoSchema, type PedidoCancelamentoExternoSvoInput } from '../validators/solicitacaoSvoExternaSchemas';
import { decisaoCancelamentoExternoSvoSchema, type DecisaoCancelamentoExternoSvoInput } from '../validators/solicitacaoSvoSchemas';
import { acompanhamentoExternoSvoService, MENSAGEM_CREDENCIAL_EXTERNA_INVALIDA } from './acompanhamentoExternoSvoService';
import { travarAgendaSvo } from './agendaSvoService';
import { calcularDigestsAlteracaoExterna, digestsAlteracaoConferem } from './idempotenciaAlteracaoExternaSvo';
import { podePedirCancelamentoExterno, VERSAO_POLITICA_CORRECAO_SVO } from './regrasCorrecaoExternaSvo';
import { viagemService } from './viagemService';

const DADOS = 'solicitacoes_svo_dados_externos';
type Autor = { id: number; perfil: Perfil };
const credencialInvalida = () => new AppError(MENSAGEM_CREDENCIAL_EXTERNA_INVALIDA, 401, 'CREDENCIAL_EXTERNA_INVALIDA');
const conflito = (mensagem: string, codigo = 'CANCELAMENTO_NAO_PERMITIDO') => new AppError(mensagem, 409, codigo);

export const cancelamentoExternoSvoService = {
  async pedir(entrada: PedidoCancelamentoExternoSvoInput, chaveBruta: string) {
    const dados = pedidoCancelamentoExternoSvoSchema.parse(entrada);
    const chaveIdempotencia = chaveIdempotenciaCriacaoSchema.parse(chaveBruta);
    const inicial = await acompanhamentoExternoSvoService.autenticarEObterRegistro(dados.protocolo, dados.credencial);
    const id = inicial.registro.solicitacao_id;
    return db.transaction(async (trx) => {
      // O gatilho de retenção da SCRUM-295 também usa este lock ao mudar cancelamento_status.
      await travarAgendaSvo(trx);
      const solicitacao = await solicitacaoSvoModel.buscarParaAtualizar(id, trx);
      if (!solicitacao || solicitacao.canal_origem !== 'EXTERNA') throw credencialInvalida();
      const protegidos = await trx(DADOS).where({ solicitacao_id: id }).forUpdate().first('solicitacao_id');
      if (!protegidos) throw credencialInvalida();
      const { registro } = await acompanhamentoExternoSvoService.autenticarEObterRegistro(dados.protocolo, dados.credencial, { conexao: trx, registrarAcesso: false });
      if (registro.solicitacao_id !== id) throw credencialInvalida();
      const digests = calcularDigestsAlteracaoExterna({ solicitacaoId: id, chaveIdempotencia, tipo: 'PEDIDO_CANCELAMENTO', dados });
      const anterior = await alteracaoExternaSvoModel.buscarPorChave(trx, id, digests.chaveDigest);
      if (anterior) {
        if (anterior.tipo !== 'PEDIDO_CANCELAMENTO' || !digestsAlteracaoConferem(anterior.payload_digest, digests.payloadDigest)) {
          throw conflito('A chave de idempotência já foi utilizada em outra operação', 'CONFLITO_IDEMPOTENCIA');
        }
        return acompanhamentoExternoSvoService.consultarAcompanhamentoPublico(dados.protocolo, dados.credencial, { conexao: trx });
      }
      if (!podePedirCancelamentoExterno(registro)) throw conflito('A solicitação não permite um novo pedido de cancelamento');
      if (registro.versao_dados !== dados.versao) throw conflito('Consulte novamente antes de pedir cancelamento', 'VERSAO_DESATUALIZADA');
      if (registro.versao_dados >= 2147483647) throw conflito('Limite de versões atingido', 'LIMITE_VERSAO_DADOS');
      const novaVersao = registro.versao_dados + 1;
      const alteradas = await trx(DADOS).where({ solicitacao_id: id, versao_dados: dados.versao }).whereNull('cancelamento_status').update({
        cancelamento_status: 'PENDENTE', cancelamento_motivo: dados.motivo,
        cancelamento_solicitado_em: trx.fn.now(), versao_dados: novaVersao,
        atualizado_em: trx.raw('GREATEST(atualizado_em, clock_timestamp())'),
      });
      if (alteradas !== 1) throw conflito('A solicitação foi atualizada', 'VERSAO_DESATUALIZADA');
      await alteracaoExternaSvoModel.registrar(trx, {
        solicitacao_id: id, chave_digest: digests.chaveDigest, payload_digest: digests.payloadDigest,
        tipo: 'PEDIDO_CANCELAMENTO', versao_anterior: registro.versao_dados, versao_resultante: novaVersao,
        versao_politica: VERSAO_POLITICA_CORRECAO_SVO, campos_alterados: [],
      });
      await auditoriaModel.registrar({ usuario_id: null, modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        acao: `PEDIU_CANCELAMENTO_EXTERNO_SVO id=${id} versao=${novaVersao}` }, trx);
      // A solicitação e a ordem continuam no mesmo estado operacional.
      return acompanhamentoExternoSvoService.consultarAcompanhamentoPublico(dados.protocolo, dados.credencial, { conexao: trx });
    });
  },

  async decidir(id: number, entrada: DecisaoCancelamentoExternoSvoInput, autor: Autor, aoAutorizar?: () => void) {
    const dados = decisaoCancelamentoExternoSvoSchema.parse(entrada);
    return db.transaction(async (trx) => {
      // O lock da agenda precede os locks das linhas, como nas transições operacionais SVO.
      await travarAgendaSvo(trx);
      await autorizarOperacaoSvo(trx, autor.id, 'solicitacoes_svo.decidir_cancelamento', 'Acesso não permitido');
      aoAutorizar?.();
      const solicitacao = await solicitacaoSvoModel.buscarParaAtualizar(id, trx);
      if (!solicitacao) throw new AppError('Solicitação SVO não encontrada', 404);
      if (solicitacao.canal_origem !== 'EXTERNA') throw conflito('Solicitação sem pedido externo');
      const protegido = await trx(DADOS).where({ solicitacao_id: id }).forUpdate().first('cancelamento_status', 'versao_dados');
      if (!protegido || protegido.cancelamento_status !== 'PENDENTE') throw conflito('Não há pedido de cancelamento pendente');
      if (protegido.versao_dados >= 2147483647) throw conflito('Limite de versões atingido', 'LIMITE_VERSAO_DADOS');
      if (dados.decisao === 'ACEITO') {
        const ordem = await solicitacaoSvoModel.buscarOrdemAtiva(id, trx);
        if (solicitacao.status === 'EM_TRIAGEM' && !ordem) {
          await trx('solicitacoes_svo').where({ id }).update({ status: 'CANCELADA' });
          await acompanhamentoExternoSvoModel.registrarEncerramentoOperacional(id, new Date(), trx);
        } else if (ordem && ['AGUARDANDO_ALOCACAO', 'ALOCADA'].includes(ordem.status) && ['CONFIRMADA', 'EM_ANDAMENTO'].includes(solicitacao.status)) {
          await viagemService.cancelarViagem('SVO', ordem.id, autor, true, trx);
        } else {
          throw conflito('A etapa operacional atual não admite cancelamento. Avalie a negativa do pedido.');
        }
      }
      // Uma negativa resolve o pedido, inclusive se a operação já tiver terminado.
      const novaVersao = protegido.versao_dados + 1;
      const alteradas = await trx(DADOS).where({ solicitacao_id: id, cancelamento_status: 'PENDENTE' }).update({
        cancelamento_status: dados.decisao, cancelamento_decidido_por: autor.id,
        cancelamento_decidido_em: trx.raw('GREATEST(cancelamento_solicitado_em, clock_timestamp())'),
        cancelamento_justificativa_decisao: dados.justificativa_interna,
        cancelamento_mensagem_publica: dados.mensagem_publica ?? null,
        versao_dados: novaVersao, atualizado_em: trx.raw('GREATEST(atualizado_em, clock_timestamp())'),
      });
      if (alteradas !== 1) throw conflito('O pedido já foi decidido');
      await auditoriaModel.registrar({ usuario_id: autor.id, modulo: MODULOS_AUDITORIA.SOLICITACOES_SVO,
        acao: `DECIDIU_CANCELAMENTO_EXTERNO_SVO id=${id} decisao=${dados.decisao} versao=${novaVersao}` }, trx);
      return { solicitacao_id: id, cancelamento_status: dados.decisao, versao_dados: novaVersao };
    });
  },
};
