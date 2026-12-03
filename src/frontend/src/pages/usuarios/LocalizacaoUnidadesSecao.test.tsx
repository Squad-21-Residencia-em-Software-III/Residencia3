import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalizacaoUnidadesSecao } from './LocalizacaoUnidadesSecao';
import { unidadesApi } from '../../services/api/unidadesApi';
import { ApiError } from '../../services/api/http';
import type { LocalizacaoUnidade } from '../../types/unidade';

const podeMock = vi.fn();

vi.mock('../../utils/permissoes', () => ({
  usePermissao: () => ({ pode: podeMock }),
}));

vi.mock('../../services/api/unidadesApi', () => ({
  unidadesApi: {
    listarOpcoes: vi.fn(),
    buscarLocalizacao: vi.fn(),
    atualizarLocalizacao: vi.fn(),
  },
}));

// O seletor de mapa tem testes próprios: aqui ele vira um campo de texto e um botão de ponto no mapa.
vi.mock('../../components/mapas/SeletorLocalMapa', () => ({
  SeletorLocalMapa: ({
    id,
    label,
    valor,
    coordenadas,
    onChange,
    erro,
    dica,
  }: {
    id: string;
    label: string;
    valor: string;
    coordenadas: { latitude: number; longitude: number } | null;
    onChange: (v: string, c: { latitude: number; longitude: number } | null) => void;
    erro?: string;
    dica?: string;
  }) => (
    <div>
      <label htmlFor={id}>{label}</label>
      <input id={id} value={valor} onChange={(e) => onChange(e.target.value, null)} />
      <button type="button" onClick={() => onChange(valor, { latitude: -10.9, longitude: -37.07 })}>
        Marcar ponto {label}
      </button>
      <span data-testid={`${id}-coords`}>{coordenadas ? 'com-ponto' : 'sem-ponto'}</span>
      {erro && <span role="alert">{erro}</span>}
      {dica && <span>{dica}</span>}
    </div>
  ),
}));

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

const LACEN_SEM_LOCAL: LocalizacaoUnidade = {
  id: 3,
  nome: 'LACEN',
  tipo: 'ADMINISTRATIVA',
  endereco: null,
  latitude: null,
  longitude: null,
  versao_localizacao: 1,
  versao: 1,
};

function prepararApi(localizacoes: LocalizacaoUnidade[]) {
  vi.mocked(unidadesApi.listarOpcoes).mockResolvedValue(
    localizacoes.map(({ id, nome, tipo }) => ({ id, nome, tipo })),
  );
  vi.mocked(unidadesApi.buscarLocalizacao).mockImplementation(async (id) => {
    const loc = localizacoes.find((l) => l.id === id);
    if (!loc) throw new Error('inexistente');
    return loc;
  });
}

describe('LocalizacaoUnidadesSecao (SCRUM-279)', () => {
  const onFeedback = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    podeMock.mockReturnValue(true);
  });

  it('não renderiza nem consulta a API para perfis sem permissão (acesso negado)', () => {
    podeMock.mockReturnValue(false);
    const { container } = render(<LocalizacaoUnidadesSecao onFeedback={onFeedback} />);

    expect(container).toBeEmptyDOMElement();
    expect(unidadesApi.listarOpcoes).not.toHaveBeenCalled();
    expect(podeMock).toHaveBeenCalledWith('unidades.editarLocalizacao');
  });

  it('mostra a localização ausente sem inventar pin e mantém o salvar desabilitado', async () => {
    prepararApi([LACEN_SEM_LOCAL]);
    render(<LocalizacaoUnidadesSecao onFeedback={onFeedback} />);

    expect(await screen.findByText(/Localização oficial ainda não cadastrada/)).toBeInTheDocument();
    expect(screen.getByTestId('localizacao-unidade-3-coords')).toHaveTextContent('sem-ponto');
    expect(screen.getByRole('button', { name: /^Salvar localização/ })).toBeDisabled();
  });

  it('salva o endereço digitado (fallback manual) com a versão esperada, após confirmação', async () => {
    const user = userEvent.setup();
    prepararApi([HEMOSE]);
    vi.mocked(unidadesApi.atualizarLocalizacao).mockResolvedValue({
      ...HEMOSE,
      endereco: 'Rua Nova, 10, Aracaju',
      latitude: null,
      longitude: null,
      versao_localizacao: 4,
      versao: 4,
    });
    render(<LocalizacaoUnidadesSecao onFeedback={onFeedback} />);

    const campo = await screen.findByLabelText('Endereço da unidade HEMOSE');
    await user.clear(campo);
    await user.type(campo, 'Rua Nova, 10, Aracaju');
    await user.click(screen.getByRole('button', { name: /^Salvar localização/ }));

    // Editar o texto à mão zera as coordenadas: a confirmação avisa antes de remover
    expect(await screen.findByText(/As coordenadas atuais serão removidas/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sim, salvar' }));

    await waitFor(() =>
      expect(unidadesApi.atualizarLocalizacao).toHaveBeenCalledWith(2, {
        endereco: 'Rua Nova, 10, Aracaju',
        latitude: null,
        longitude: null,
        versao_esperada: 3,
      }),
    );
    expect(onFeedback).toHaveBeenCalledWith(expect.stringContaining('atualizada com sucesso'));
    expect(await screen.findByText('Versão 4')).toBeInTheDocument();
  });

  it('envia latitude e longitude juntas quando o ponto é marcado no mapa', async () => {
    const user = userEvent.setup();
    prepararApi([LACEN_SEM_LOCAL]);
    vi.mocked(unidadesApi.atualizarLocalizacao).mockResolvedValue({
      ...LACEN_SEM_LOCAL,
      endereco: 'Av. Tancredo Neves, 100',
      latitude: -10.9,
      longitude: -37.07,
      versao_localizacao: 2,
      versao: 2,
    });
    render(<LocalizacaoUnidadesSecao onFeedback={onFeedback} />);

    const campo = await screen.findByLabelText('Endereço da unidade LACEN');
    await user.type(campo, 'Av. Tancredo Neves, 100');
    await user.click(screen.getByRole('button', { name: /Marcar ponto/ }));
    await user.click(screen.getByRole('button', { name: /^Salvar localização/ }));
    await user.click(await screen.findByRole('button', { name: 'Sim, salvar' }));

    await waitFor(() =>
      expect(unidadesApi.atualizarLocalizacao).toHaveBeenCalledWith(3, {
        endereco: 'Av. Tancredo Neves, 100',
        latitude: -10.9,
        longitude: -37.07,
        versao_esperada: 1,
      }),
    );
  });

  it('bloqueia o salvar com endereço inválido (curto demais)', async () => {
    const user = userEvent.setup();
    prepararApi([HEMOSE]);
    render(<LocalizacaoUnidadesSecao onFeedback={onFeedback} />);

    const campo = await screen.findByLabelText('Endereço da unidade HEMOSE');
    await user.clear(campo);
    await user.type(campo, 'ab');

    expect(screen.getByRole('alert')).toHaveTextContent('O endereço deve ter de 3 a 255 caracteres.');
    expect(screen.getByRole('button', { name: /^Salvar localização/ })).toBeDisabled();
    expect(unidadesApi.atualizarLocalizacao).not.toHaveBeenCalled();
  });

  it('trata o 409 de edição concorrente e permite recarregar a localização atual', async () => {
    const user = userEvent.setup();
    prepararApi([HEMOSE]);
    vi.mocked(unidadesApi.atualizarLocalizacao).mockRejectedValue(
      new ApiError('Conflito de versão ao atualizar localização da unidade', 409, [], 'CONFLITO_VERSAO_LOCALIZACAO'),
    );
    render(<LocalizacaoUnidadesSecao onFeedback={onFeedback} />);

    const campo = await screen.findByLabelText('Endereço da unidade HEMOSE');
    await user.type(campo, ' bloco B');
    await user.click(screen.getByRole('button', { name: /^Salvar localização/ }));
    await user.click(await screen.findByRole('button', { name: 'Sim, salvar' }));

    expect(await screen.findByText('Esta localização foi alterada por outra pessoa')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Salvar localização/ })).toBeDisabled();

    vi.mocked(unidadesApi.buscarLocalizacao).mockResolvedValue({
      ...HEMOSE,
      endereco: 'Endereço da outra pessoa',
      versao_localizacao: 4,
      versao: 4,
    });
    await user.click(screen.getByRole('button', { name: 'Recarregar localização atual' }));

    expect(await screen.findByDisplayValue('Endereço da outra pessoa')).toBeInTheDocument();
    expect(screen.queryByText('Esta localização foi alterada por outra pessoa')).not.toBeInTheDocument();
  });

  it('mostra erro de permissão (403) vindo da API', async () => {
    const user = userEvent.setup();
    prepararApi([HEMOSE]);
    vi.mocked(unidadesApi.atualizarLocalizacao).mockRejectedValue(new ApiError('Proibido', 403));
    render(<LocalizacaoUnidadesSecao onFeedback={onFeedback} />);

    const campo = await screen.findByLabelText('Endereço da unidade HEMOSE');
    await user.type(campo, ' x');
    await user.click(screen.getByRole('button', { name: /^Salvar localização/ }));
    await user.click(await screen.findByRole('button', { name: 'Sim, salvar' }));

    await waitFor(() =>
      expect(onFeedback).toHaveBeenCalledWith(
        'Você não tem permissão para alterar a localização das unidades.',
        true,
      ),
    );
  });

  it('mostra erro de carga e recarrega ao tentar novamente', async () => {
    prepararApi([HEMOSE]);
    vi.mocked(unidadesApi.listarOpcoes).mockRejectedValueOnce(new ApiError('Falha ao listar', 500));
    const user = userEvent.setup();
    render(<LocalizacaoUnidadesSecao onFeedback={onFeedback} />);

    expect(await screen.findByText('Falha ao listar')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }));

    expect(await screen.findByLabelText('Endereço da unidade HEMOSE')).toBeInTheDocument();
  });

  it('mantém as unidades carregadas quando uma consulta falha e permite tentar novamente', async () => {
    prepararApi([HEMOSE, LACEN_SEM_LOCAL]);
    vi.mocked(unidadesApi.buscarLocalizacao).mockRejectedValueOnce(new Error('falha'));
    const user = userEvent.setup();
    render(<LocalizacaoUnidadesSecao onFeedback={onFeedback} />);
    expect(await screen.findByText(/HEMOSE: Não foi possível carregar/)).toBeInTheDocument();
    expect(screen.getByLabelText('Endereço da unidade LACEN')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByLabelText('Endereço da unidade HEMOSE')).toBeInTheDocument();
  });

  it('remove dados carregados quando uma consulta retorna 403', async () => {
    prepararApi([HEMOSE, LACEN_SEM_LOCAL]);
    vi.mocked(unidadesApi.buscarLocalizacao).mockRejectedValueOnce(new ApiError('Proibido', 403));
    render(<LocalizacaoUnidadesSecao onFeedback={onFeedback} />);
    expect(await screen.findByText(/não tem permissão para consultar/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Endereço da unidade LACEN')).not.toBeInTheDocument();
  });
});
