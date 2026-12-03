import { describe, expect, it, vi } from 'vitest';
import { criarEntregaPercursoGps } from './entregaPercursoGps';
import { percursoGpsApi, type RecebimentoLoteGps } from './api/percursoGpsApi';

vi.mock('./api/percursoGpsApi', () => ({ percursoGpsApi: { enviarLote: vi.fn() } }));

describe('entrega periódica de percurso', () => {
  it('não libera avaliação no recibo antigo com uma lacuna posterior na fila', async () => {
    const enviar = vi.mocked(percursoGpsApi.enviarLote);
    enviar.mockClear();
    const responder: ((recibo: RecebimentoLoteGps) => void)[] = [];
    enviar.mockImplementation(() => new Promise(resolve => { responder.push(resolve); }));
    const aoReceber = vi.fn();
    const entrega = criarEntregaPercursoGps({ sessaoValida: () => true, aoFalhar: vi.fn(), aoPerderAcesso: vi.fn(), aoReceber });
    const agora = new Date().toISOString();
    const contexto = { operacao: 'ADMINISTRATIVA' as const, viagemId: 4, sessao: 'sessao-sintetica',
      iniciadaEm: agora, sessaoExpiraEm: agora, parametros: { intervaloSegundos: 10, deslocamentoMetros: 1, continuidadeSegundos: 20 } };
    const ponto = { tipo: 'PONTO' as const, coordenadas: { latitude: -10.9, longitude: -37 }, precisaoMetros: 5, capturadoEm: agora };
    entrega.adicionar(contexto, 'geracao', { ...ponto, sequencia: 1 });
    const sincronizacao = entrega.sincronizar();
    entrega.adicionar(contexto, 'geracao', { tipo: 'LACUNA', inicioEm: agora, fimEm: agora, sequencia: 2, motivo: 'PWA_SUSPENSO' });
    entrega.adicionar(contexto, 'geracao', { ...ponto, sequencia: 3 });
    const confirmar = (indice: number) => responder[indice]!({ duplicado: false,
      chaveLote: enviar.mock.calls[indice]![0].chaveLote, recebidoEm: agora, pontosAceitos: 1, lacunasAceitas: indice });
    confirmar(0);
    await Promise.resolve();
    expect(aoReceber).not.toHaveBeenCalled();
    confirmar(1);
    await sincronizacao;
    expect(aoReceber).toHaveBeenCalledExactlyOnceWith(enviar.mock.calls[1]![0], expect.any(Function));
    entrega.encerrar();
  });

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
    vi.mocked(percursoGpsApi.enviarLote).mockReset();
  });
});
