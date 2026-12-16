import { describe, expect, it, vi } from 'vitest';
import {
  BADGE_NOTIFICACAO_PADRAO, ICONE_NOTIFICACAO_PADRAO, atrasoRetryAfter, clienteEmPrimeiroPlano,
  consultarDisponibilidadeComRetentativa, extrairPayloadPush, interpretarDisponibilidadePush, lerReferenciaPush,
  processarPushComDisponibilidade,
  tratarCliqueNotificacao, tratarEventoPush, tratarMensagemSw,
} from './logicaPushSw';

const origem = 'https://frota.fsph.local';
const referencia = { notificacao_id: 42, vinculo: 'A'.repeat(43) };
const dados = { ...referencia, titulo: 'Coleta', corpo: 'Confira a coleta.', url: '/viagens', tag: 'ordem-svo-42' };
const cliente = (url: string, focused = false, visibilityState = 'visible') => ({
  url, focused, visibilityState, focus: vi.fn().mockResolvedValue(undefined), postMessage: vi.fn(),
});

describe('validação de Push', () => {
  it('distingue API explicitamente desligada de falha ou resposta inválida', () => {
    expect(interpretarDisponibilidadePush(false)).toBe('desativado');
    expect(interpretarDisponibilidadePush(true, { ok: true, corpo: { ativo: true } })).toBe('ativo');
    expect(interpretarDisponibilidadePush(true, { ok: true, corpo: { ativo: false } })).toBe('desativado');
    expect(interpretarDisponibilidadePush(true, { ok: false, corpo: { ativo: false } })).toBe('desconhecido');
    expect(interpretarDisponibilidadePush(true, { ok: true, corpo: {} })).toBe('desconhecido');
    expect(interpretarDisponibilidadePush(true)).toBe('desconhecido');
  });

  it('aceita um contrato válido e descarta o destino fornecido pelo Push', () => {
    expect(extrairPayloadPush(JSON.stringify(dados))).toEqual({
      ...referencia, titulo: dados.titulo, corpo: dados.corpo, tag: dados.tag,
    });
    expect(lerReferenciaPush(dados)).toEqual(referencia);
  });

  it.each([
    { notificacao_id: '42' }, { notificacao_id: -1 }, { notificacao_id: 2.5 },
    { notificacao_id: 2147483648 }, { titulo: 'a'.repeat(46) }, { corpo: 'a'.repeat(111) },
    { corpo: 'dados\nreservados' }, { tag: 'com espaço' }, { segredo: 'não exibir' },
    ...['https://externo.invalid', '//externo.invalid', 'javascript:abc', '/a\\b', '/a com espaço', '/%2fexterno'].map((url) => ({ url })),
  ])('usa texto genérico com campos inválidos %j', (invalido) => {
    expect(extrairPayloadPush(JSON.stringify({ ...dados, ...invalido }))).toEqual({
      notificacao_id: null, vinculo: referencia.vinculo, titulo: 'Frota FSPH', corpo: 'Você recebeu uma nova notificação.',
    });
  });

  it.each([null, '', 'texto privado', '[]', '{}', 'x'.repeat(2049)])('nunca exibe o texto bruto %s', (valor) => {
    expect(extrairPayloadPush(valor)).toEqual({
      notificacao_id: null, vinculo: null, titulo: 'Frota FSPH', corpo: 'Você recebeu uma nova notificação.',
    });
  });
});

describe('apresentação e clique no Service Worker', () => {
  it('só considera janelas focadas, visíveis, da origem e fora do login', () => {
    expect(clienteEmPrimeiroPlano(cliente(origem + '/login', true), origem)).toBe(false);
    expect(clienteEmPrimeiroPlano(cliente('https://externo.invalid', true), origem)).toBe(false);
    expect(clienteEmPrimeiroPlano(cliente(origem, true, 'hidden'), origem)).toBe(false);
    expect(clienteEmPrimeiroPlano(cliente(origem), origem)).toBe(false);
    expect(clienteEmPrimeiroPlano(cliente(origem, true), origem)).toBe(true);
  });

  it('envia somente a referência à aba focalizada, sem alerta duplicado', async () => {
    const ativa = cliente(origem + '/viagens', true);
    const outra = cliente(origem);
    const exibirNotificacao = vi.fn();
    const definirBadgeGenerico = vi.fn();
    await tratarEventoPush(extrairPayloadPush(JSON.stringify(dados)), {
      origem, listarJanelas: async () => [outra, ativa], exibirNotificacao, definirBadgeGenerico,
    });
    expect(ativa.postMessage).toHaveBeenCalledWith({ tipo: 'PUSH_EM_PRIMEIRO_PLANO', ...referencia });
    expect(outra.postMessage).not.toHaveBeenCalled();
    expect(exibirNotificacao).not.toHaveBeenCalled();
    expect(definirBadgeGenerico).not.toHaveBeenCalled();
  });

  it('exibe alerta de SO com ícones e tag quando a janela está em segundo plano', async () => {
    const exibirNotificacao = vi.fn();
    const definirBadgeGenerico = vi.fn().mockRejectedValue(new Error('sem suporte'));
    await tratarEventoPush(extrairPayloadPush(JSON.stringify(dados)), {
      origem, listarJanelas: async () => [cliente(origem, false, 'hidden')], exibirNotificacao, definirBadgeGenerico,
    });
    expect(exibirNotificacao).toHaveBeenCalledWith(dados.titulo, {
      body: dados.corpo, icon: ICONE_NOTIFICACAO_PADRAO, badge: BADGE_NOTIFICACAO_PADRAO, tag: dados.tag, data: referencia,
    });
    expect(definirBadgeGenerico).toHaveBeenCalledOnce();
  });

  it('apresenta no SO quando a aba em primeiro plano não confirma o Toast', async () => {
    const ativa = cliente(origem + '/viagens', true);
    const exibirNotificacao = vi.fn();
    const confirmarToast = vi.fn().mockResolvedValue(false);
    await tratarEventoPush(extrairPayloadPush(JSON.stringify(dados)), {
      origem, listarJanelas: async () => [ativa], exibirNotificacao, confirmarToast,
    });
    expect(confirmarToast).toHaveBeenCalledWith(ativa, { tipo: 'PUSH_EM_PRIMEIRO_PLANO', ...referencia });
    expect(exibirNotificacao).toHaveBeenCalledOnce();
  });

  it('envia o clique só à aba escolhida e abre a raiz com apenas o ID quando fechada', async () => {
    const ativa = cliente(origem + '/login', true);
    const outra = cliente(origem);
    const fecharNotificacao = vi.fn();
    const abrirJanela = vi.fn();
    await tratarCliqueNotificacao(referencia, { origem, listarJanelas: async () => [outra, ativa], fecharNotificacao, abrirJanela });
    expect(fecharNotificacao).toHaveBeenCalledOnce();
    expect(ativa.focus).toHaveBeenCalledOnce();
    expect(ativa.postMessage).toHaveBeenCalledWith({ tipo: 'NAVEGAR_NOTIFICACAO', ...referencia });
    expect(outra.postMessage).not.toHaveBeenCalled();
    expect(abrirJanela).not.toHaveBeenCalled();
    await tratarCliqueNotificacao(referencia, { origem, listarJanelas: async () => [], fecharNotificacao, abrirJanela });
    expect(abrirJanela).toHaveBeenCalledWith('/?aviso=42');
    await tratarCliqueNotificacao(null, { origem, listarJanelas: async () => [], fecharNotificacao, abrirJanela });
    expect(abrirJanela).toHaveBeenLastCalledWith('/');
  });

  it('só aceita o comando exato de atualização Workbox', () => {
    const skipWaiting = vi.fn();
    for (const dado of [null, {}, { type: 'OTHER' }, { type: 'SKIP_WAITING', extra: true }]) {
      expect(tratarMensagemSw(dado, skipWaiting)).toBe(false);
    }
    expect(tratarMensagemSw({ type: 'SKIP_WAITING' }, skipWaiting)).toBe(true);
    expect(skipWaiting).toHaveBeenCalledOnce();
  });
});

describe('orquestração de disponibilidade do evento Push', () => {
  it('apresenta quando a API confirma a disponibilidade na primeira tentativa', async () => {
    const consultar = vi.fn(async () => ({ status: 'ativo' as const }));
    const apresentar = vi.fn(async () => undefined);
    const limpar = vi.fn(async () => undefined);
    await expect(processarPushComDisponibilidade(consultar, apresentar, limpar)).resolves.toBe('ativo');
    expect(consultar).toHaveBeenCalledOnce();
    expect(apresentar).toHaveBeenCalledOnce();
    expect(limpar).not.toHaveBeenCalled();
  });

  it('aguarda uma resposta lenta que chega dentro do limite total', async () => {
    vi.useFakeTimers();
    const consultar = vi.fn(() => new Promise<{ status: 'ativo' }>((resolve) => {
      setTimeout(() => resolve({ status: 'ativo' }), 900);
    }));
    const feito = consultarDisponibilidadeComRetentativa(consultar, { limiteTotalMs: 1_000, timeoutTentativaMs: 950 });
    await vi.advanceTimersByTimeAsync(900);
    await expect(feito).resolves.toBe('ativo');
    expect(consultar).toHaveBeenCalledOnce();
  });

  it('repete após timeout e aceita sucesso na segunda tentativa', async () => {
    vi.useFakeTimers();
    const consultar = vi.fn()
      .mockImplementationOnce(() => new Promise<never>(() => undefined))
      .mockResolvedValueOnce({ status: 'ativo' as const });
    const feito = consultarDisponibilidadeComRetentativa(consultar, {
      limiteTotalMs: 500, timeoutTentativaMs: 100, esperaPadraoMs: 10,
    });
    await vi.advanceTimersByTimeAsync(110);
    await expect(feito).resolves.toBe('ativo');
    expect(consultar).toHaveBeenCalledTimes(2);
    expect(consultar.mock.calls[0][0]).toBe(100);
    expect(consultar.mock.calls[1][0]).toBeLessThanOrEqual(100);
  });

  it('tenta novamente após falha de rede ou HTTP 503, mas limita a duas consultas', async () => {
    const consultar = vi.fn()
      .mockRejectedValueOnce(new TypeError('network error'))
      .mockResolvedValueOnce({ status: 'ativo' as const });
    const esperar = vi.fn(async () => undefined);
    await expect(consultarDisponibilidadeComRetentativa(consultar, { aguardar: esperar })).resolves.toBe('ativo');
    expect(consultar).toHaveBeenCalledTimes(2);
    expect(esperar).toHaveBeenCalledOnce();

    const servico = vi.fn()
      .mockResolvedValueOnce({ status: 'desconhecido' as const })
      .mockResolvedValueOnce({ status: 'ativo' as const });
    await expect(consultarDisponibilidadeComRetentativa(servico, { aguardar: esperar })).resolves.toBe('ativo');
    expect(servico).toHaveBeenCalledTimes(2);
  });

  it('respeita Retry-After de 429 sem insistir além do limite', async () => {
    const consultar = vi.fn()
      .mockResolvedValueOnce({ status: 'desconhecido' as const, tentarNovamenteEmMs: 700 })
      .mockResolvedValueOnce({ status: 'desconhecido' as const, tentarNovamenteEmMs: 700 });
    const esperar = vi.fn(async () => undefined);
    await expect(consultarDisponibilidadeComRetentativa(consultar, { aguardar: esperar })).resolves.toBe('desconhecido');
    expect(consultar).toHaveBeenCalledTimes(2);
    expect(esperar).toHaveBeenCalledOnce();
    expect(esperar).toHaveBeenCalledWith(700);
    expect(atrasoRetryAfter('3')).toBe(3_000);
    expect(atrasoRetryAfter('Wed, 21 Oct 2015 07:28:00 GMT', Date.parse('Wed, 21 Oct 2015 07:27:59 GMT'))).toBe(1_000);
  });

  it('encerra na desativação explícita e não apresenta quando a disponibilidade continua desconhecida', async () => {
    const inativa = vi.fn(async () => ({ status: 'desativado' as const }));
    const apresentar = vi.fn(async () => undefined);
    const limpar = vi.fn(async () => undefined);
    await expect(processarPushComDisponibilidade(inativa, apresentar, limpar)).resolves.toBe('desativado');
    expect(inativa).toHaveBeenCalledOnce();
    expect(limpar).toHaveBeenCalledOnce();
    expect(apresentar).not.toHaveBeenCalled();

    const falha = vi.fn(async () => ({ status: 'desconhecido' as const }));
    await expect(processarPushComDisponibilidade(falha, apresentar, limpar, { aguardar: async () => undefined })).resolves.toBe('desconhecido');
    expect(falha).toHaveBeenCalledTimes(2);
    expect(limpar).toHaveBeenCalledOnce();
    expect(apresentar).not.toHaveBeenCalled();
  });

  it('revalida a autorização depois da espera e descarta logout ou troca de vínculo', async () => {
    let autoriza = true;
    const apresentar = vi.fn(async () => { if (autoriza) await Promise.resolve(); });
    let concluir!: (resultado: { status: 'ativo' }) => void;
    const consulta = new Promise<{ status: 'ativo' }>((resolve) => { concluir = resolve; });
    const feito = processarPushComDisponibilidade(() => consulta, async () => {
      if (autoriza) await apresentar();
    }, async () => undefined);
    autoriza = false;
    concluir({ status: 'ativo' });
    await feito;
    expect(apresentar).not.toHaveBeenCalled();
  });

  it('não duplica a mesma notificação quando eventos Push se repetem', async () => {
    const recentes = new Set<number>();
    const apresentar = vi.fn(async () => undefined);
    const quandoAtivo = async () => {
      if (recentes.has(42)) return;
      await apresentar();
      recentes.add(42);
    };
    const consultar = async () => ({ status: 'ativo' as const });
    await processarPushComDisponibilidade(consultar, quandoAtivo, async () => undefined);
    await processarPushComDisponibilidade(consultar, quandoAtivo, async () => undefined);
    expect(apresentar).toHaveBeenCalledOnce();
  });
});

