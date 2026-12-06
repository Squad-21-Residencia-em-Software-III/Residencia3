import { request } from './http';

// SCRUM-404: históricos de abastecimento e manutenção vêm de uma consulta consolidada e paginada.
// Percorre as páginas em sequência (sem disparar uma requisição por veículo) e, se alguma falhar,
// a falha sobe para a tela em vez de virar lista vazia.
export const LIMITE_PAGINA_HISTORICO = 500;
export const MAXIMO_PAGINAS_HISTORICO = 50;

interface PaginaHistorico<T> {
  dados: T[];
  paginacao: { pagina: number; limite: number; total: number; totalPaginas: number };
}

export async function listarHistoricoCompleto<T>(caminho: string, veiculoId?: number): Promise<T[]> {
  const itens: T[] = [];
  for (let pagina = 1; pagina <= MAXIMO_PAGINAS_HISTORICO; pagina++) {
    const resposta = await request<PaginaHistorico<T>>('GET', caminho, {
      query: { pagina, limite: LIMITE_PAGINA_HISTORICO, veiculo_id: veiculoId },
    });
    itens.push(...resposta.dados);
    if (pagina >= resposta.paginacao.totalPaginas) return itens;
  }
  throw new Error('Há registros demais para listar de uma vez. Filtre por veículo ou use os relatórios.');
}

/** Um veículo por vez, para o motorista (que só consulta os veículos vinculados). */
export async function listarHistoricoDosVeiculos<T>(caminho: string, veiculosIds: number[]): Promise<T[]> {
  const itens: T[] = [];
  for (const id of veiculosIds) itens.push(...(await listarHistoricoCompleto<T>(caminho, id)));
  return itens;
}
