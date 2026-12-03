import { describe, expect, it, vi } from 'vitest';
import { criarEntregaPercursoGps } from './entregaPercursoGps';
import { percursoGpsApi, type RecebimentoLoteGps } from './api/percursoGpsApi';

vi.mock('./api/percursoGpsApi', () => ({ percursoGpsApi: { enviarLote: vi.fn() } }));

describe('entrega periódica de percurso', () => {
  it('descarta recibo tardio após mudança de sessão sem disparar avaliação', async () => {
    let valida = true;
    let resolver: (recibo: RecebimentoLoteGps) => void = () => {};
    vi.mocked(percursoGpsApi.enviarLote).mockImplementationOnce(() => new Promise(resolve => { resolver = resolve; }));
    const aoReceber = vi.fn();
    const entrega = criarEntregaPercursoGps({ sessaoValida: () => valida, aoFalhar: vi.fn(), aoPerderAcesso: vi.fn(), aoReceber });
    entrega.adicionar({ operacao: 'ADMINISTRATIVA', viagemId: 4, sessao: 'sessao-sintetica', iniciadaEm: new Date().toISOString(),
      sessaoExpiraEm: new Date(Date.now() + 60_000).toISOString(), parametros: { intervaloSegundos: 10, deslocamentoMetros: 1, continuidadeSegundos: 20 } },
      'geracao-sintetica', { tipo: 'PONTO', sequencia: 1, coordenadas: { latitude: -10.9, longitude: -37 }, precisaoMetros: 5, capturadoEm: new Date().toISOString() });
    const sincronizacao = entrega.sincronizar();
    const lote = vi.mocked(percursoGpsApi.enviarLote).mock.calls[0]![0];
    valida = false;
    resolver({ duplicado: false, chaveLote: lote.chaveLote, recebidoEm: new Date().toISOString(), pontosAceitos: 1, lacunasAceitas: 0 });
    await sincronizacao;
    expect(aoReceber).not.toHaveBeenCalled();
    entrega.encerrar();
  });
});
