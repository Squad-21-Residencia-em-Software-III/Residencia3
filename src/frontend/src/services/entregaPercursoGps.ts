import { ApiError } from './api/http';
import { percursoGpsApi, type LotePercursoGps } from './api/percursoGpsApi';
import type { AmostraPwa, ContextoCapturaPwa } from './capturaPeriodicaGpsPwa';

const AMOSTRAS_POR_LOTE = 50;
const LOTES_EM_MEMORIA = 4;
const JANELA_OFFLINE_MS = 24 * 60 * 60 * 1000;

type Pendente = { lote: LotePercursoGps; selado: boolean; tentativas: number };

// Transporte volátil da captura em primeiro plano. A SCRUM-290 pode persistir e reusar o mesmo lote.
export function criarEntregaPercursoGps(deps: {
  sessaoValida: () => boolean;
  aoFalhar: (mensagem: string) => void;
  aoPerderAcesso: () => void;
  aoReceber?: (lote: LotePercursoGps, filaVazia: () => boolean) => void;
}) {
  const fila: Pendente[] = [];
  const envio = new AbortController();
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  let enviando = false;
  let limiteInformado = false;

  function podeEnviar() {
    return !envio.signal.aborted && deps.sessaoValida() && navigator.onLine && document.visibilityState === 'visible';
  }

  function agendar(ms: number) {
    if (temporizador !== undefined || !podeEnviar()) return;
    temporizador = setTimeout(() => {
      temporizador = undefined;
      void sincronizar();
    }, ms);
  }

  async function sincronizar() {
    if (enviando || !podeEnviar()) return;
    clearTimeout(temporizador);
    temporizador = undefined;
    enviando = true;
    try {
      while (fila.length > 0 && podeEnviar()) {
        const item = fila[0]!;
        const primeira = item.lote.amostras[0]!;
        const inicio = Date.parse(primeira.tipo === 'PONTO' ? primeira.capturadoEm : primeira.inicioEm);
        if (Date.now() - inicio > JANELA_OFFLINE_MS) {
          fila.shift();
          deps.aoFalhar('Um lote de percurso excedeu a janela de sincronização.');
          continue;
        }
        item.selado = true;
        try {
          const recebido = await percursoGpsApi.enviarLote(item.lote, envio.signal);
          if (envio.signal.aborted || !deps.sessaoValida()) return;
          if (recebido.chaveLote !== item.lote.chaveLote) throw new Error('Confirmação de lote incompatível.');
          fila.shift();
          limiteInformado = false;
          if (fila.length === 0 && podeEnviar()) {
            deps.aoReceber?.(item.lote, () => fila.length === 0 && podeEnviar());
          }
        } catch (erro) {
          if (envio.signal.aborted || !deps.sessaoValida()) return;
          if (erro instanceof ApiError && [400, 401, 403, 404, 409, 413, 422].includes(erro.status)) {
            fila.shift();
            deps.aoFalhar('Um lote de percurso foi recusado pelo servidor.');
            if ([401, 403, 404, 409].includes(erro.status)) deps.aoPerderAcesso();
            continue;
          }
          item.tentativas++;
          const espera = Math.min(60_000, 2000 * 2 ** Math.min(item.tentativas, 5));
          const servidor = erro instanceof ApiError ? (erro.retryAfterSegundos ?? 0) * 1000 : 0;
          agendar(Math.max(espera, servidor));
          return;
        }
      }
    } finally {
      enviando = false;
    }
  }

  return {
    adicionar(contexto: ContextoCapturaPwa, geracao: string, amostra: AmostraPwa) {
      if (envio.signal.aborted || !deps.sessaoValida()) return;
      let item = fila.at(-1);
      if (!item || item.selado || item.lote.geracao !== geracao) {
        if (fila.length >= LOTES_EM_MEMORIA) {
          if (!limiteInformado) deps.aoFalhar('Limite de pendências de percurso atingido.');
          limiteInformado = true;
          return;
        }
        const { operacao, viagemId, sessao } = contexto;
        item = {
          lote: { operacao, viagemId, sessao, chaveLote: crypto.randomUUID(), geracao, amostras: [] },
          selado: false, tentativas: 0,
        };
        fila.push(item);
      }
      item.lote.amostras.push(amostra);
      if (item.lote.amostras.length === AMOSTRAS_POR_LOTE) {
        item.selado = true;
        if (fila[0] === item) void sincronizar();
      }
      agendar(Math.min(60_000, contexto.parametros.intervaloSegundos * 2000));
    },
    sincronizar,
    encerrar() {
      envio.abort();
      clearTimeout(temporizador);
      fila.length = 0;
    },
  };
}
