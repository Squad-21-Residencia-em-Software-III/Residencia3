import { ApiError, CODIGO_CANCELADO } from '../../services/api/http'

export const ESPERA_PADRAO_SEGUNDOS = 30

export function esperaAposLimite(erro: ApiError): number {
  const segundos = erro.retryAfterSegundos
  return segundos && Number.isFinite(segundos) && segundos > 0 ? segundos : ESPERA_PADRAO_SEGUNDOS
}

export async function comPrazoAcompanhamento<T>(
  controle: AbortController,
  executar: () => Promise<T>,
): Promise<T> {
  let expirou = false
  let cancelar: () => void
  const cancelada = new Promise<never>((_, reject) => {
    cancelar = () => reject(expirou
      ? new ApiError('Tempo de espera excedido.', 0, [], 'PRAZO_ACOMPANHAMENTO')
      : new ApiError('Consulta cancelada.', 0, [], CODIGO_CANCELADO))
    controle.signal.addEventListener('abort', cancelar, { once: true })
  })
  const prazo = setTimeout(() => {
    expirou = true
    controle.abort()
  }, 20_000)
  try {
    return await Promise.race([cancelada, executar()])
  } finally {
    clearTimeout(prazo)
    controle.signal.removeEventListener('abort', cancelar!)
  }
}
