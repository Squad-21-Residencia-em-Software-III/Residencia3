import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import * as recursos from '../../config/recursosBackend';
import { LocalizacaoUnidadesSecao } from './LocalizacaoUnidadesSecao';
import { mapasApi } from '../../services/api/mapasApi';
import { unidadesApi } from '../../services/api/unidadesApi';
import { ApiError } from '../../services/api/http';
import type { EnderecoMapa, RespostaBuscaMapa } from '../../types/mapa';
import type { LocalizacaoUnidade } from '../../types/unidade';

/**
 * Integração do cartão de localização com o SeletorLocalMapa REAL (SCRUM-279, parecer do QA).
 * Só a fronteira externa é simulada: API de mapas, API de unidades e o canvas do mapa.
 */

vi.mock('../../utils/permissoes', () => ({
  usePermissao: () => ({ pode: () => true }),
}));

vi.mock('../../services/api/unidadesApi', () => ({
  unidadesApi: {
    listarOpcoes: vi.fn(),
    buscarLocalizacao: vi.fn(),
    atualizarLocalizacao: vi.fn(),
  },
}));

vi.mock('../../services/api/mapasApi', () => ({
  mapasApi: { buscar: vi.fn(), reverso: vi.fn(), calcularRota: vi.fn() },
}));

// Ponto devolvido pelo "clique no mapa"; cada teste pode trocá-lo
let pontoClique = { latitude: -10.95, longitude: -37.05 };

vi.mock('../../components/mapas/MapaBase', () => ({
  MapaBase: ({ onClickMapa }: { onClickMapa?: (p: { latitude: number; longitude: number }) => void }) => (
    <button type="button" onClick={() => onClickMapa?.(pontoClique)}>
      Clicar no mapa
    </button>
  ),
}));

const ENDERECO_ARACAJU: EnderecoMapa = {
  fonte: 'photon',
  logradouro: 'Av. Augusto Franco',
  numero: '1200',
  bairro: 'Siqueira Campos',
  municipio: 'Aracaju',
  estado: 'SE',
  cep: '49075100',
  coordenadas: { latitude: -10.95, longitude: -37.05 },
  foraDeSergipe: false,
};

const HEMOSE: LocalizacaoUnidade = {
  id: 2,
  nome: 'HEMOSE',
  tipo: 'ADMINISTRATIVA',
  endereco: 'Av. Augusto Franco, 1200, Aracaju',
  latitude: -10.9167,
  longitude: -37.0772,
  versao_localizacao: 3,
  versao: 3,
};

const SEM_ENDERECO_COM_PONTO: LocalizacaoUnidade = {
  ...HEMOSE,
  id: 4,
  nome: 'SVO',
  tipo: 'SVO',
  endereco: null,
  versao_localizacao: 2,
  versao: 2,
};

const SEM_NADA: LocalizacaoUnidade = {
  ...HEMOSE,
  id: 3,
  nome: 'LACEN',
  endereco: null,
  latitude: null,
  longitude: null,
  versao_localizacao: 1,
  versao: 1,
};

const onFeedback = vi.fn();

function prepararApi(localizacao: LocalizacaoUnidade) {
  vi.mocked(unidadesApi.listarOpcoes).mockResolvedValue([
    { id: localizacao.id, nome: localizacao.nome, tipo: localizacao.tipo },
  ]);
  vi.mocked(unidadesApi.buscarLocalizacao).mockResolvedValue(localizacao);
}

function respostaReversoPendente() {
  let resolver!: (r: RespostaBuscaMapa) => void;
  let rejeitar!: (e: unknown) => void;
  vi.mocked(mapasApi.reverso).mockReturnValueOnce(
    new Promise<RespostaBuscaMapa>((resolve, reject) => {
      resolver = resolve;
      rejeitar = reject;
    }),
  );
  return { resolver: (r: RespostaBuscaMapa) => resolver(r), rejeitar: (e: unknown) => rejeitar(e) };
}

const botaoSalvar = () => screen.getByRole('button', { name: /^Salvar localização/ });
const botaoDescartar = () => screen.getByRole('button', { name: /^Descartar alterações/ });
const campoEndereco = (nome: string) => screen.getByLabelText(`Endereço da unidade ${nome}`);

async function abrirSecao(localizacao: LocalizacaoUnidade) {
  prepararApi(localizacao);
  render(<LocalizacaoUnidadesSecao onFeedback={onFeedback} />);
  await screen.findByLabelText(`Endereço da unidade ${localizacao.nome}`);
}

beforeEach(() => {
  vi.clearAllMocks();
  pontoClique = { latitude: -10.95, longitude: -37.05 };
  vi.spyOn(recursos, 'recursoAtivo').mockReturnValue(true);
  vi.mocked(mapasApi.buscar).mockResolvedValue({ resultados: [], degradado: false });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('LocalizacaoUnidadesSecao com o SeletorLocalMapa real', () => {
  it('seleciona endereço sem coordenadas preservando o par e envia apenas o endereço', async () => {
    const user = userEvent.setup();
    const unidade = { ...HEMOSE, latitude: 0, longitude: 0 };
    vi.mocked(mapasApi.buscar).mockResolvedValue({
      resultados: [{ ...ENDERECO_ARACAJU, fonte: 'viaCEP', logradouro: 'Rua Sintética', numero: null, bairro: null, municipio: null, estado: null, cep: null, coordenadas: null, foraDeSergipe: false }],
      degradado: false,
    });
    await abrirSecao(unidade);
    await user.click(campoEndereco('HEMOSE'));
    fireEvent.change(campoEndereco('HEMOSE'), { target: { value: 'Rua Sintética' } });
    await user.click(await screen.findByRole('option', { name: /Rua Sintética/ }));
    expect(screen.getByText('fora de Sergipe')).toBeInTheDocument();
    expect(screen.getByText(/Coordenadas: 0\.000000, 0\.000000/)).toBeInTheDocument();
    vi.mocked(unidadesApi.atualizarLocalizacao).mockResolvedValue({ ...unidade, endereco: 'Rua Sintética', versao_localizacao: 4, versao: 4 });
    await user.click(botaoSalvar());
    await user.click(await screen.findByRole('button', { name: 'Sim, salvar' }));
    await waitFor(() => expect(unidadesApi.atualizarLocalizacao).toHaveBeenCalledWith(2, {
      endereco: 'Rua Sintética', versao_esperada: 3,
    }));
  });
  it('editar somente o endereço preserva as coordenadas oficiais', async () => {
    const user = userEvent.setup();
    await abrirSecao(HEMOSE);
    fireEvent.change(campoEndereco('HEMOSE'), { target: { value: 'Rua Sintética, Aracaju' } });
    vi.mocked(unidadesApi.atualizarLocalizacao).mockResolvedValue({ ...HEMOSE, endereco: 'Rua Sintética, Aracaju', versao_localizacao: 4, versao: 4 });
    await user.click(botaoSalvar());
    await user.click(await screen.findByRole('button', { name: 'Sim, salvar' }));
    await waitFor(() => expect(unidadesApi.atualizarLocalizacao).toHaveBeenCalledWith(2, {
      endereco: 'Rua Sintética, Aracaju', versao_esperada: 3,
    }));
  });
  it('não permite salvar enquanto a consulta reversa está pendente e envia o ponto concluído', async () => {
    const user = userEvent.setup();
    const reverso = respostaReversoPendente();
    await abrirSecao(HEMOSE);

    await user.click(screen.getByRole('button', { name: 'Clicar no mapa' }));

    expect(await screen.findByText(/Consultando o ponto no mapa/)).toBeInTheDocument();
    expect(botaoSalvar()).toBeDisabled();
    expect(unidadesApi.atualizarLocalizacao).not.toHaveBeenCalled();

    await act(async () => {
      reverso.resolver({ resultados: [ENDERECO_ARACAJU], degradado: false });
    });
    await waitFor(() => expect(botaoSalvar()).toBeEnabled());

    vi.mocked(unidadesApi.atualizarLocalizacao).mockResolvedValue({ ...HEMOSE, versao_localizacao: 4, versao: 4 });
    await user.click(botaoSalvar());
    await user.click(await screen.findByRole('button', { name: 'Sim, salvar' }));

    await waitFor(() => expect(unidadesApi.atualizarLocalizacao).toHaveBeenCalledTimes(1));
    expect(unidadesApi.atualizarLocalizacao).toHaveBeenCalledWith(2, {
      latitude: -10.95,
      longitude: -37.05,
      versao_esperada: 3,
    });
  });

  it('descartar invalida a consulta reversa antiga: a resposta tardia não ressuscita a alteração', async () => {
    const user = userEvent.setup();
    const reverso = respostaReversoPendente();
    await abrirSecao(HEMOSE);

    await user.click(screen.getByRole('button', { name: 'Clicar no mapa' }));
    await screen.findByText(/Consultando o ponto no mapa/);
    await user.click(botaoDescartar());

    expect(vi.mocked(mapasApi.reverso).mock.lastCall?.[0].signal?.aborted).toBe(true);
    await act(async () => {
      reverso.resolver({ resultados: [ENDERECO_ARACAJU], degradado: false });
    });

    expect(campoEndereco('HEMOSE')).toHaveValue(HEMOSE.endereco as string);
    expect(botaoSalvar()).toBeDisabled();
    expect(screen.queryByText(/Consultando o ponto no mapa/)).not.toBeInTheDocument();
  });

  it.each([
    ['falha', 'rejeitar'],
    ['zero resultados', 'vazio'],
  ] as const)(
    'reverso com %s preserva o endereço manual e salva endereço + ponto confirmado',
    async (_nome, modo) => {
      const user = userEvent.setup();
      const reverso = respostaReversoPendente();
      await abrirSecao(HEMOSE);

      fireEvent.change(campoEndereco('HEMOSE'), { target: { value: 'Rua Manual, 10, Aracaju' } });
      await user.click(screen.getByRole('button', { name: 'Clicar no mapa' }));
      await act(async () => {
        if (modo === 'rejeitar') reverso.rejeitar(new ApiError('Offline', 0));
        else reverso.resolver({ resultados: [], degradado: false });
      });

      await waitFor(() => expect(botaoSalvar()).toBeEnabled());
      // Nunca "latitude, longitude" como endereço oficial
      expect(campoEndereco('HEMOSE')).toHaveValue('Rua Manual, 10, Aracaju');

      vi.mocked(unidadesApi.atualizarLocalizacao).mockResolvedValue({ ...HEMOSE, versao_localizacao: 4, versao: 4 });
      await user.click(botaoSalvar());
      await user.click(await screen.findByRole('button', { name: 'Sim, salvar' }));

      await waitFor(() =>
        expect(unidadesApi.atualizarLocalizacao).toHaveBeenCalledWith(2, {
          endereco: 'Rua Manual, 10, Aracaju',
          latitude: -10.95,
          longitude: -37.05,
          versao_esperada: 3,
        }),
      );
    },
  );

  it('endereço nulo com ponto válido: remove só o par, sem inventar endereço', async () => {
    const user = userEvent.setup();
    await abrirSecao(SEM_ENDERECO_COM_PONTO);
    vi.mocked(unidadesApi.atualizarLocalizacao).mockResolvedValue({
      ...SEM_ENDERECO_COM_PONTO,
      latitude: null,
      longitude: null,
      versao_localizacao: 3,
      versao: 3,
    });

    await user.click(screen.getByRole('button', { name: /^Remover coordenadas/ }));
    await user.click(botaoSalvar());

    expect(await screen.findByText(/As coordenadas atuais serão removidas/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sim, salvar' }));

    await waitFor(() =>
      expect(unidadesApi.atualizarLocalizacao).toHaveBeenCalledWith(4, {
        latitude: null,
        longitude: null,
        versao_esperada: 2,
      }),
    );
  });

  it('limpar o endereço envia endereco:null explícito, com aviso na confirmação', async () => {
    const user = userEvent.setup();
    await abrirSecao(HEMOSE);
    vi.mocked(unidadesApi.atualizarLocalizacao).mockResolvedValue({
      ...HEMOSE,
      endereco: null,
      latitude: null,
      longitude: null,
      versao_localizacao: 4,
      versao: 4,
    });

    fireEvent.change(campoEndereco('HEMOSE'), { target: { value: '' } });
    await user.click(botaoSalvar());

    expect(await screen.findByText(/O endereço atual será removido/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sim, salvar' }));

    await waitFor(() =>
      expect(unidadesApi.atualizarLocalizacao).toHaveBeenCalledWith(2, {
        endereco: null,
        versao_esperada: 3,
      }),
    );
  });

  it('unidade sem endereço: cadastra somente coordenadas válidas (0/0 é um par válido)', async () => {
    const user = userEvent.setup();
    pontoClique = { latitude: 0, longitude: 0 };
    const reverso = respostaReversoPendente();
    await abrirSecao(SEM_NADA);
    vi.mocked(unidadesApi.atualizarLocalizacao).mockResolvedValue({
      ...SEM_NADA,
      latitude: 0,
      longitude: 0,
      versao_localizacao: 2,
      versao: 2,
    });

    await user.click(screen.getByRole('button', { name: 'Clicar no mapa' }));
    await act(async () => {
      reverso.resolver({ resultados: [], degradado: false });
    });
    await waitFor(() => expect(botaoSalvar()).toBeEnabled());
    await user.click(botaoSalvar());
    await user.click(await screen.findByRole('button', { name: 'Sim, salvar' }));

    await waitFor(() =>
      expect(unidadesApi.atualizarLocalizacao).toHaveBeenCalledWith(3, {
        latitude: 0,
        longitude: 0,
        versao_esperada: 1,
      }),
    );
  });

  it('endereço acima de 255 caracteres vindo do seletor bloqueia o salvamento', async () => {
    await abrirSecao(HEMOSE);
    fireEvent.change(campoEndereco('HEMOSE'), { target: { value: 'A'.repeat(300) } });

    expect(await screen.findByText(/de 3 a 255 caracteres/)).toBeInTheDocument();
    expect(botaoSalvar()).toBeDisabled();
  });

  it('par digitado e não confirmado bloqueia o salvar e pode ser descartado', async () => {
    const user = userEvent.setup();
    await abrirSecao(HEMOSE);

    fireEvent.change(screen.getByRole('textbox', { name: 'Latitude' }), { target: { value: '-10.5' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Longitude' }), { target: { value: '-37.5' } });

    expect(await screen.findByText(/coordenadas digitadas que ainda não foram aplicadas/)).toBeInTheDocument();
    expect(botaoSalvar()).toBeDisabled();
    expect(unidadesApi.atualizarLocalizacao).not.toHaveBeenCalled();

    await user.click(botaoDescartar());

    expect(screen.queryByText(/coordenadas digitadas que ainda não foram aplicadas/)).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Latitude' })).toHaveValue('-10.9167');
    expect(botaoSalvar()).toBeDisabled();
  });

  it('cancelar a confirmação não salva e libera o seletor', async () => {
    const user = userEvent.setup();
    await abrirSecao(HEMOSE);

    fireEvent.change(campoEndereco('HEMOSE'), { target: { value: 'Rua Nova, 10' } });
    await user.click(botaoSalvar());
    await screen.findByRole('button', { name: 'Sim, salvar' });
    expect(campoEndereco('HEMOSE')).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Cancelar' }));

    expect(unidadesApi.atualizarLocalizacao).not.toHaveBeenCalled();
    await waitFor(() => expect(campoEndereco('HEMOSE')).toBeEnabled());
  });

  it('dois acionamentos rápidos da confirmação geram um único PATCH', async () => {
    const user = userEvent.setup();
    await abrirSecao(HEMOSE);
    let concluir!: (loc: LocalizacaoUnidade) => void;
    vi.mocked(unidadesApi.atualizarLocalizacao).mockReturnValue(
      new Promise<LocalizacaoUnidade>((resolve) => {
        concluir = resolve;
      }),
    );

    fireEvent.change(campoEndereco('HEMOSE'), { target: { value: 'Rua Nova, 10' } });
    await user.click(botaoSalvar());
    const confirmar = await screen.findByRole('button', { name: 'Sim, salvar' });
    fireEvent.click(confirmar);
    fireEvent.click(confirmar);

    expect(unidadesApi.atualizarLocalizacao).toHaveBeenCalledTimes(1);
    await act(async () => {
      concluir({ ...HEMOSE, endereco: 'Rua Nova, 10', versao_localizacao: 4, versao: 4 });
    });
    expect(unidadesApi.atualizarLocalizacao).toHaveBeenCalledTimes(1);
  });

  it('PATCH com valores canônicos diferentes da entrada: a tela exibe o que o servidor devolveu', async () => {
    const user = userEvent.setup();
    await abrirSecao(HEMOSE);
    vi.mocked(unidadesApi.atualizarLocalizacao).mockResolvedValue({
      ...HEMOSE,
      endereco: 'Rua Nova, 10, Aracaju - SE',
      versao_localizacao: 4,
      versao: 4,
    });

    fireEvent.change(campoEndereco('HEMOSE'), { target: { value: 'rua nova 10' } });
    await user.click(botaoSalvar());
    await user.click(await screen.findByRole('button', { name: 'Sim, salvar' }));

    expect(await screen.findByDisplayValue('Rua Nova, 10, Aracaju - SE')).toBeInTheDocument();
    expect(screen.getByText('Versão 4')).toBeInTheDocument();
    expect(botaoSalvar()).toBeDisabled();
  });

  describe('conflito de versão (409)', () => {
    async function provocarConflito() {
      const user = userEvent.setup();
      await abrirSecao(HEMOSE);
      vi.mocked(unidadesApi.atualizarLocalizacao).mockRejectedValue(
        new ApiError('Conflito de versão', 409, [], 'CONFLITO_VERSAO_LOCALIZACAO'),
      );
      fireEvent.change(campoEndereco('HEMOSE'), { target: { value: 'Minha edição, 1' } });
      await user.click(botaoSalvar());
      await user.click(await screen.findByRole('button', { name: 'Sim, salvar' }));
      await screen.findByText('Esta localização foi alterada por outra pessoa');
      return user;
    }

    it('a recarga é exclusiva: botão desabilitado, edição bloqueada e uma única consulta', async () => {
      const user = await provocarConflito();
      const consultasAntes = vi.mocked(unidadesApi.buscarLocalizacao).mock.calls.length;
      let concluir!: (loc: LocalizacaoUnidade) => void;
      vi.mocked(unidadesApi.buscarLocalizacao).mockReturnValueOnce(
        new Promise<LocalizacaoUnidade>((resolve) => {
          concluir = resolve;
        }),
      );

      const recarregar = screen.getByRole('button', { name: 'Recarregar localização atual' });
      await user.click(recarregar);
      const emAndamento = await screen.findByRole('button', { name: 'Recarregando...' });
      expect(emAndamento).toBeDisabled();
      fireEvent.click(emAndamento);
      expect(campoEndereco('HEMOSE')).toBeDisabled();
      expect(vi.mocked(unidadesApi.buscarLocalizacao).mock.calls.length).toBe(consultasAntes + 1);

      await act(async () => {
        concluir({ ...HEMOSE, endereco: 'Endereço da outra pessoa', versao_localizacao: 4, versao: 4 });
      });
      expect(await screen.findByDisplayValue('Endereço da outra pessoa')).toBeInTheDocument();
      expect(screen.queryByText('Esta localização foi alterada por outra pessoa')).not.toBeInTheDocument();
    });

    it('se a recarga falhar, mantém o conflito e o rascunho e permite tentar de novo', async () => {
      const user = await provocarConflito();
      vi.mocked(unidadesApi.buscarLocalizacao).mockRejectedValueOnce(new ApiError('Falha ao recarregar', 500));

      await user.click(screen.getByRole('button', { name: 'Recarregar localização atual' }));

      expect(await screen.findByText('Falha ao recarregar')).toBeInTheDocument();
      expect(screen.getByText('Esta localização foi alterada por outra pessoa')).toBeInTheDocument();
      expect(campoEndereco('HEMOSE')).toHaveValue('Minha edição, 1');

      vi.mocked(unidadesApi.buscarLocalizacao).mockResolvedValueOnce({
        ...HEMOSE,
        endereco: 'Endereço da outra pessoa',
        versao_localizacao: 4,
        versao: 4,
      });
      await user.click(screen.getByRole('button', { name: 'Recarregar localização atual' }));
      expect(await screen.findByDisplayValue('Endereço da outra pessoa')).toBeInTheDocument();
    });

    it('resposta de recarga mais antiga que a versão conhecida não sobrescreve a atual', async () => {
      const user = await provocarConflito();
      vi.mocked(unidadesApi.buscarLocalizacao).mockResolvedValueOnce({ ...HEMOSE, versao_localizacao: 2, versao: 2 });

      await user.click(screen.getByRole('button', { name: 'Recarregar localização atual' }));

      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Recarregar localização atual' })).toBeEnabled(),
      );
      expect(screen.getByText('Versão 3')).toBeInTheDocument();
      expect(campoEndereco('HEMOSE')).toHaveValue('Minha edição, 1');
    });
  });
});

describe('GPS e mensagens de cadastro no cartão com o seletor real', () => {
  it('bloqueia o salvamento com o GPS pendente e ignora o retorno tardio depois de descartar', async () => {
    const user = userEvent.setup();
    let gps!: PositionCallback;
    const anterior = Object.getOwnPropertyDescriptor(navigator, 'geolocation');
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition: (callback: PositionCallback) => { gps = callback; } },
    });
    try {
      await abrirSecao(HEMOSE);
      await user.type(campoEndereco('HEMOSE'), ' X');
      await waitFor(() => expect(botaoSalvar()).toBeEnabled());

      await user.click(screen.getByRole('button', { name: /usar minha localização/i }));
      expect(botaoSalvar()).toBeDisabled();

      await user.click(botaoDescartar());
      await act(async () => { gps({ coords: { latitude: -10.9, longitude: -37.1 } } as GeolocationPosition); });

      expect(mapasApi.reverso).not.toHaveBeenCalled();
      expect(campoEndereco('HEMOSE')).toHaveValue(HEMOSE.endereco as string);
      expect(botaoSalvar()).toBeDisabled();
      expect(unidadesApi.atualizarLocalizacao).not.toHaveBeenCalled();
    } finally {
      if (anterior) Object.defineProperty(navigator, 'geolocation', anterior);
      else Reflect.deleteProperty(navigator, 'geolocation');
    }
  });

  it('distingue endereço cadastrado sem coordenadas, coordenadas sem endereço e ausência total', async () => {
    prepararApi({ ...HEMOSE, latitude: null, longitude: null });
    const primeira = render(<LocalizacaoUnidadesSecao onFeedback={onFeedback} />);
    expect(await screen.findByText(/Endereço oficial cadastrado, sem coordenadas/)).toBeInTheDocument();
    expect(screen.queryByText(/Localização oficial ainda não cadastrada/)).not.toBeInTheDocument();
    primeira.unmount();

    prepararApi(SEM_ENDERECO_COM_PONTO);
    const segunda = render(<LocalizacaoUnidadesSecao onFeedback={onFeedback} />);
    expect(await screen.findByText(/Coordenadas oficiais cadastradas, sem endereço/)).toBeInTheDocument();
    segunda.unmount();

    prepararApi(SEM_NADA);
    render(<LocalizacaoUnidadesSecao onFeedback={onFeedback} />);
    expect(await screen.findByText(/Localização oficial ainda não cadastrada/)).toBeInTheDocument();
  });
});
